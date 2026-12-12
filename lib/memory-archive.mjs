// Compacting older chats (memory layer 2).
//
// Memory has three layers, all on this Mac and all the person's to see, edit
// and delete:
//   1. Recent chats, kept word for word (task:<id>), so replies, recall and
//      tuning have real exchanges to work from.
//   2. Older chats. With "Compact older chats" on (off by default), a chat
//      with no activity for keepChatsDays (30 by default) is compacted: its
//      good exchanges (replies rated Good, edited, the reply that put right
//      one marked Needs work, and pinned replies; the same rules as
//      lib/model-improvement.mjs collectExamples) are kept as tuning
//      examples, a short summary of the chat is kept, and then the chat
//      itself is deleted through the ordinary chat deletion. Both live in
//      `memoryArchive`, one record per account, changed only through
//      Project.archiveChange, so every model the person uses keeps learning
//      from them (learningChatIds, collectExamples).
//   3. About you (lib/memory.mjs): short facts and preferences read in
//      every chat.
//
// What is never compacted: private chats and chats with memory off (nothing
// of them is copied into memory), personal-profile chats, chats with an
// attached file, image and analytics chats, chats with a job waiting or
// running, the newest chat of each model and the chat a model was made from
// (a model is never left without the chat its weights are checked against).
// A summary is written by this Mac from what is already in the chat (its
// rolling summaries and the person's own requests); no model runs and
// nothing leaves the Mac.
import { createHash } from 'node:crypto';
import { allowsChatMemory, chatHasAttachmentHistory, chatModelIds, supportsMemory } from './chat-settings.mjs';
import { memoryKey } from './chat-memory-scope.mjs';
import { collectExamples, OPEN_POLICY } from './model-improvement.mjs';
import { deriveModels } from './model-records.mjs';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_KEEP_DAYS = 30;
export const MIN_KEEP_DAYS = 7;
export const MAX_KEEP_DAYS = 365;
// At most every 6 hours on its own; Compact now runs at once.
export const PASS_INTERVAL_MS = 6 * 60 * 60 * 1000;
// Bounds (src/actor.ts archiveChange checks the same numbers).
export const MAX_ARCHIVED_EXAMPLES = 2000;
export const MAX_ARCHIVED_CHATS = 2000;
export const MAX_ASKED = 12;
export const ASKED_CHARS = 160;
export const SUMMARY_CHARS = 600;
export const MAX_SUMMARIES = 6;
export const TITLE_CHARS = 120;
const SKIPPED_ACTIONS = ['fresh', 'save-style', 'tune', 'restore-base'];
const list = value => Array.isArray(value) ? value : [];
const stamp = value => Number.isFinite(value) ? value : 0;
const clip = (value, size) => String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, size);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (message, status = 400) => Object.assign(Error(message), { status });

/** The account's archive, with defaults. */
export function archiveOf(records) {
  const saved = records?.memoryArchive;
  return { examples: list(saved?.examples), chats: list(saved?.chats), lastPassAt: stamp(saved?.lastPassAt) };
}
/** Compaction settings from memory.settings, with defaults. */
export function compactionSettings(records) {
  const settings = records?.memory?.settings ?? {};
  const days = Number.isInteger(settings.keepChatsDays) && settings.keepChatsDays >= MIN_KEEP_DAYS && settings.keepChatsDays <= MAX_KEEP_DAYS
    ? settings.keepChatsDays : DEFAULT_KEEP_DAYS;
  return { compactOlderChats: settings.compactOlderChats === true, keepChatsDays: days };
}

export const lastActivity = task => Math.max(stamp(task?.createdAt), ...list(task?.turns).map(turn => stamp(turn?.at)));
const chatTitle = task => clip(task?.title || task?.request || task?.turns?.[0]?.request || 'Chat', TITLE_CHARS) || 'Chat';

/**
 * What a chat looked like when it was planned, so a chat that changed in the
 * meantime (a new reply, a rating, an edit, a pin) is never compacted from an
 * older reading. src/actor.ts chatSignature computes the same string.
 */
export function chatSignature(task) {
  return JSON.stringify([list(task?.turns).map(turn => [turn?.id ?? null, turn?.replyRevision ?? 0, turn?.feedback?.rating ?? null,
    turn?.feedback?.edited?.at ?? null, turn?.privateTurn === true]), list(task?.pins).length, list(task?.summaries).length]);
}

/**
 * The summary kept for a compacted chat: its title, dates and size, the
 * rolling summaries this Mac already wrote for it, and the person's own
 * requests (private turns left out). Pure.
 */
export function chatDigest(task, { modelId = null, now = Date.now() } = {}) {
  const turns = list(task.turns);
  const asked = turns.filter(turn => !turn?.privateTurn && typeof turn?.request === 'string' && turn.request.trim() && !SKIPPED_ACTIONS.includes(turn.action))
    .slice(0, MAX_ASKED).map(turn => clip(turn.request, ASKED_CHARS)).filter(Boolean);
  const summaries = list(task.summaries).filter(item => typeof item?.text === 'string' && item.text.trim())
    .sort((a, b) => stamp(a.from) - stamp(b.from)).slice(0, MAX_SUMMARIES).map(item => clip(item.text, SUMMARY_CHARS));
  const times = turns.map(turn => stamp(turn?.at)).filter(Boolean);
  return {
    chatId: task.id, title: chatTitle(task), recipeKind: task.recipeKind, modelId: uuid.test(String(modelId)) ? modelId : null,
    model: { id: clip(task.model?.id, 200) || null, runtime: clip(task.model?.runtime, 20) || null },
    firstAt: times.length ? Math.min(...times) : stamp(task.createdAt), lastAt: lastActivity(task),
    turnCount: turns.length, asked, summaries, archivedAt: now,
  };
}

/** Chats that must stay whole: each model's newest chat and the chat it was made from. */
function protectedChats(records) {
  const keep = new Set();
  for (const model of deriveModels(records, { artifactsOf: () => [] }).models) {
    if (model.chatIds?.[0]) keep.add(model.chatIds[0]);
    if (typeof model.createdFromChat === 'string') keep.add(model.createdFromChat);
  }
  return keep;
}

/**
 * The chats due for compaction now, oldest first, each with what would be
 * kept. Pure. policy is the account memory policy ({personal, allowed}).
 * @returns {{chatId, signature, digest, examples}[]}
 */
export function compactionPlan(records, { now = Date.now(), days = compactionSettings(records).keepChatsDays, policy = OPEN_POLICY } = {}) {
  if (policy.allowed === false) return [];
  const cutoff = now - days * DAY_MS;
  const busy = new Set(Object.entries(records).filter(([key, job]) => key.startsWith('job:') && ['queued', 'running'].includes(job?.status))
    .map(([, job]) => job.taskId).filter(Boolean));
  const keep = protectedChats(records), ids = chatModelIds(records);
  const archived = new Set(archiveOf(records).chats.map(chat => chat?.chatId));
  return Object.entries(records)
    .filter(([key, task]) => key.startsWith('task:') && task?.kind === 'conversation' && !records['forgottenChat:' + task.id] &&
      supportsMemory(task) && task.useModelMemory !== false && !chatHasAttachmentHistory(task) && !busy.has(task.id) && !keep.has(task.id) &&
      lastActivity(task) > 0 && lastActivity(task) < cutoff && allowsChatMemory(records, task, policy, ids))
    .map(([, task]) => task)
    .sort((a, b) => lastActivity(a) - lastActivity(b) || String(a.id).localeCompare(String(b.id)))
    .map(task => ({
      chatId: task.id, signature: chatSignature(task), retry: archived.has(task.id),
      digest: chatDigest(task, { modelId: ids.get(task.id) ?? task.modelId ?? null, now }),
      examples: collectExamples(records, [task.id], policy).map(example => keptExample(example, task, memoryKey(task, ids.get(task.id) ?? task.modelId ?? task.formerModel?.id))),
    }));
}
// An example as it is kept: the same id and fields collectExamples gives,
// plus the edit permission it was saved under (an edit counts only while
// that permission stands) and whether its turn was made under the chat's own
// memory scope (only those can teach another model, with consent).
function keptExample(example, task, scope) {
  const turn = task.turns?.find(item => item?.id === example.turnId);
  const consent = example.source === 'edited' ? turn?.feedback?.edited?.consent : undefined;
  return { id: example.id, request: example.request, response: example.response, source: example.source, chatId: example.chatId,
    turnId: example.turnId, at: example.at, scoped: Boolean(turn?.memoryScope) && turn.memoryScope === scope, ...(typeof consent === 'string' ? { consent } : {}) };
}

/** Archive summary for the Memory page: counts and what the next pass would do. */
export function archiveView(records, { now = Date.now(), policy = OPEN_POLICY } = {}) {
  const archive = archiveOf(records), settings = compactionSettings(records);
  const due = compactionPlan(records, { now, days: settings.keepChatsDays, policy });
  return {
    settings,
    preview: { chats: due.length, examples: due.reduce((total, item) => total + item.examples.length, 0) },
    lastPassAt: archive.lastPassAt || null,
    chats: archive.chats.slice().sort((a, b) => stamp(b.lastAt) - stamp(a.lastAt)).map(chat => ({
      ...chat, keptExamples: archive.examples.filter(example => example.chatId === chat.chatId).length })),
    examples: archive.examples.slice().sort((a, b) => stamp(b.at) - stamp(a.at)),
  };
}

// ── Running it (actors) ─────────────────────────────────────────────────────
const actors = () => import('./actors.mjs');
const change = async input => JSON.parse(await (await actors()).project.archiveChange(JSON.stringify(input)));
const policyNow = async () => (await import('./personal-accounts.mjs')).accountMemoryPolicy();

export async function listArchive() {
  return archiveView(await (await actors()).state(), { policy: await policyNow() });
}

/**
 * Compact what is due: keep, then delete each chat. The keep step checks
 * that the chat has not changed since it was read; the delete is the same
 * as deleting a chat by hand, except that what was just kept stays.
 * deps (tests): read, change, forgetChat, now, policy.
 */
export async function compactChats({ manual = false } = {}, deps = {}) {
  const read = deps.read ?? (async () => (await actors()).state());
  const write = deps.change ?? change;
  const now = deps.now ?? Date.now;
  const forgetChat = deps.forgetChat ?? (async (id, input) => (await import('./account-workspace.mjs')).forgetChat(id, input));
  const policy = deps.policy ?? await policyNow();
  const records = await read(), settings = compactionSettings(records);
  if (!settings.compactOlderChats) return { compacted: 0, skipped: 0, reason: 'off' };
  if (!manual && now() - archiveOf(records).lastPassAt < PASS_INTERVAL_MS) return { compacted: 0, skipped: 0, reason: 'interval' };
  // A background improvement run is reading chats: wait for it to finish.
  if (Object.values(records).some(job => job?.kind === 'model-improve' && ['queued', 'running'].includes(job.status)))
    return { compacted: 0, skipped: 0, reason: 'busy' };
  let compacted = 0, skipped = 0;
  for (const item of compactionPlan(records, { now: now(), days: settings.keepChatsDays, policy })) {
    try {
      const kept = await write({ action: 'archive-chat', chat: item.digest, examples: item.examples, signature: item.signature });
      if (!kept?.archived) { skipped++; continue; }
      await forgetChat(item.chatId, { confirm: true, compacted: true });
      compacted++;
    } catch (error) {
      skipped++;
      console.error('Compacting a chat:', error.message);
    }
  }
  await write({ action: 'pass', at: now() });
  return { compacted, skipped };
}

/** The scheduled pass (lib/jobs.mjs), inside the workspace lock. */
export async function compactionPass() {
  const { workspaceChange } = await import('./account-workspace.mjs');
  return workspaceChange(() => compactChats());
}

export async function deleteArchivedExample(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw fail('Kept exchange not found.', 404);
  const result = await change({ action: 'delete-example', id });
  await stopRunsUsingArchive();
  return result;
}
export async function deleteArchivedChat(chatId) {
  if (!uuid.test(String(chatId))) throw fail('Older chat not found.', 404);
  const result = await change({ action: 'delete-chat', chatId });
  await stopRunsUsingArchive();
  return result;
}
// A run learning from a kept exchange that was deleted stops (it also checks
// its examples again before keeping anything).
async function stopRunsUsingArchive() {
  const { stopBackgroundJobs } = await import('./jobs.mjs');
  void stopBackgroundJobs(job => job.kind === 'model-improve', 'An exchange it was learning from was deleted.').catch(() => {});
}

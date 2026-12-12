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
import { allowsChatMemory, chatHasAttachmentHistory, chatModelIds, memoryKey, supportsMemory } from './chat-settings.mjs';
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
  return { examples: list(saved?.examples), chats: list(saved?.chats), lastPassAt: stamp(saved?.lastPassAt), cleanupChatIds: list(saved?.cleanupChatIds) };
}
/** Compaction settings from memory.settings, with defaults. */
export function compactionSettings(records) {
  const settings = records?.memory?.settings ?? {};
  const days = Number.isInteger(settings.keepChatsDays) && settings.keepChatsDays >= MIN_KEEP_DAYS && settings.keepChatsDays <= MAX_KEEP_DAYS
    ? settings.keepChatsDays : DEFAULT_KEEP_DAYS;
  return { compactOlderChats: settings.compactOlderChats === true && uuid.test(String(settings.compactConsent)), keepChatsDays: days };
}

export const lastActivity = task => Math.max(stamp(task?.createdAt), ...list(task?.turns).map(turn => stamp(turn?.at)));
// The Project compares the same snapshot immediately before its atomic update.
export function chatSignature(task, records = {}) {
  const relevant = Object.entries(records).filter(([key]) => key.startsWith('model:') || key.startsWith('modelMemory:'));
  return JSON.stringify([task, records.memory?.settings, records.improvementSettings, relevant]);
}

function archiveTurnAllowed(task, records, modelId) {
  const scope = memoryKey(task, modelId);
  // An unstamped legacy turn is attributable only for a never-tuned,
  // unnamed chat with one provable base and no signs of changing scope.
  const turns = list(task.turns);
  const legacy = !modelId && !task.formerModel && !task.prepared?.binding?.adapter &&
    (task.model.runtime === 'mlx' ? Boolean(task.model.revision) : Boolean(task.model.digest)) &&
    !turns.some(turn => turn.action === 'tune' || (turn.memoryScope && turn.memoryScope !== scope));
  return turn => !turn?.privateTurn && !turn?.sharedMemory && records[scope]?.enabled !== false &&
    (turn.memoryScope === scope || (turn.memoryScope == null && legacy));
}
/** Build a digest only from requests attributed to the chat’s permitted scope. */
export function chatDigest(task, { modelId = null, now = Date.now(), records = {}, turnAllowed = archiveTurnAllowed(task, records, modelId) } = {}) {
  const turns = list(task.turns);
  const asked = turns.filter(turn => turnAllowed(turn) && typeof turn?.request === 'string' && turn.request.trim() && !SKIPPED_ACTIONS.includes(turn.action))
    .slice(0, MAX_ASKED).map(turn => clip(turn.request, ASKED_CHARS)).filter(Boolean);
  // Older rolling summaries don't reliably track which private turns they contain.
  const summaries = [];
  const times = turns.map(turn => stamp(turn?.at)).filter(Boolean);
  return {
    chatId: task.id, schemaVersion: 3, title: clip(asked[0] || 'Chat', TITLE_CHARS), recipeKind: task.recipeKind, modelId: uuid.test(String(modelId)) ? modelId : null,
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
  if (policy.allowed === false || records.accountDeletion) return [];
  const cutoff = now - days * DAY_MS;
  const busy = new Set(Object.entries(records).filter(([key, job]) => key.startsWith('job:') && ['queued', 'running'].includes(job?.status))
    .map(([, job]) => job.taskId).filter(Boolean));
  const keep = protectedChats(records), ids = chatModelIds(records);
  return Object.entries(records)
    .filter(([key, task]) => key.startsWith('task:') && task?.kind === 'conversation' && !records['forgottenChat:' + task.id] &&
      supportsMemory(task) && task.useModelMemory !== false && !chatHasAttachmentHistory(task) && !busy.has(task.id) && !keep.has(task.id) &&
      lastActivity(task) > 0 && lastActivity(task) < cutoff && allowsChatMemory(records, task, policy, ids))
    .map(([, task]) => task)
    .sort((a, b) => lastActivity(a) - lastActivity(b) || String(a.id).localeCompare(String(b.id)))
    .map(task => {
      const modelId = ids.get(task.id) ?? task.modelId ?? task.formerModel?.id ?? null;
      const memoryScope = memoryKey(task, modelId);
      const turnAllowed = archiveTurnAllowed(task, records, modelId);
      return {
        chatId: task.id, signature: chatSignature(task, records),
        digest: { ...chatDigest(task, { modelId, now, turnAllowed }), memoryScope },
        examples: collectExamples(records, [task.id], policy, { turnAllowed }).map(example => keptExample(example, task, memoryScope)),
      };
    })
    .filter(item => item.digest.asked.length > 0);
}
// An example as it is kept: the same id and fields collectExamples gives,
// plus the edit permission it was saved under (an edit counts only while
// that permission stands).
function keptExample({ id, request, response, source, chatId, turnId, at, editConsent, correctedRequestTurnId }, task, scope) {
  const turnScope = id => task.turns?.find(turn => turn.id === id)?.memoryScope;
  const scopeVerified = turnScope(turnId) === scope && (source !== 'corrected' || turnScope(correctedRequestTurnId) === scope);
  return { id, request, response, source, chatId, turnId, at, scopeVerified, ...(editConsent ? { editDerived: true, consent: editConsent } : {}) };
}

function protectionStamp(records) {
  return JSON.stringify(Object.entries(records).filter(([key]) => key.startsWith('task:')).map(([key, task]) =>
    [key, task.modelId, task.formerModel?.id, task.createdAt, task.turns?.map(turn => turn.at)]));
}
function previewIdentity(plan, days, policy) {
  return createHash('sha256').update(JSON.stringify([days, policy.owner, policy.revision,
    plan.map(({ chatId, signature, examples }) => [chatId, signature, examples])])).digest('hex');
}
export function verifyCompactionPreview(records, token, { days = compactionSettings(records).keepChatsDays, policy = OPEN_POLICY, now = Date.now() } = {}) {
  const plan = compactionPlan(records, { days, policy, now });
  if (typeof token !== 'string' || token !== previewIdentity(plan, days, policy))
    throw fail('The compaction preview changed. Review the updated preview and confirm again.', 409);
  return plan;
}

/** Archive summary for the Memory page: counts and what the next pass would do. */
export function archiveView(records, { now = Date.now(), policy = OPEN_POLICY, days = compactionSettings(records).keepChatsDays } = {}) {
  const archive = archiveOf(records), settings = compactionSettings(records);
  if (!Number.isInteger(days) || days < MIN_KEEP_DAYS || days > MAX_KEEP_DAYS) throw fail('Keep chats from 7 to 365 days.');
  const due = compactionPlan(records, { now, days, policy });
  const visible = archive.chats.filter(chat => chat.schemaVersion === 3 && !records['task:' + chat.chatId]);
  const known = new Set(visible.map(chat => chat.chatId));
  return {
    settings,
    preview: { days, token: previewIdentity(due, days, policy), chats: due.length, examples: due.reduce((total, item) => total + item.examples.length, 0) },
    lastPassAt: archive.lastPassAt || null,
    chats: visible.sort((a, b) => stamp(b.lastAt) - stamp(a.lastAt)).map(chat => ({
      ...chat, keptExamples: archive.examples.filter(example => example.chatId === chat.chatId).length })),
    examples: archive.examples.filter(example => known.has(example.chatId)).map(({ consent, ...publicExample }) => publicExample).sort((a, b) => stamp(b.at) - stamp(a.at)),
  };
}

// ── Running it (actors) ─────────────────────────────────────────────────────
const actors = () => import('./actors.mjs');
const change = async input => JSON.parse(await (await actors()).project.archiveChange(JSON.stringify(input)));
export async function archivePolicy() {
  const { accountId, accountMemoryPolicy } = await import('./personal-accounts.mjs');
  return { ...accountMemoryPolicy(), owner: accountId() };
}

export async function listArchive(days) {
  return archiveView(await (await actors()).state(), { policy: await archivePolicy(), ...(days !== undefined ? { days } : {}) });
}

// Project commits the archive and chat tombstone together. Device history and
// embedding cleanup can follow after interruption without deleting another chat.
async function cleanupCompactedChat(id) {
  const { accountId } = await import('./personal-accounts.mjs');
  await (await actors()).device.forgetConversation(accountId(), id);
  await (await import('./embeddings.mjs')).deleteChatVectors(id);
}

export async function compactChats({ manual = false, previewToken } = {}, deps = {}) {
  const read = deps.read ?? (async () => (await actors()).state());
  const write = deps.change ?? change;
  const now = deps.now ?? Date.now;
  const readPolicy = deps.readPolicy ?? (deps.policy ? async () => deps.policy : archivePolicy);
  const retain = deps.retain ?? (async (records, keys) => (await import('./account-workspace.mjs')).keepStorageReferences(records, keys));
  const cleanup = deps.cleanup ?? cleanupCompactedChat;
  const records = await read(), settings = compactionSettings(records), policy = await readPolicy();
  const finishCleanup = async id => {
    try { await cleanup(id); await write({ action: 'cleaned-chat', chatId: id }); }
    catch (error) { console.error('Compacted chat cleanup will retry:', error.message); }
  };
  for (const id of archiveOf(records).cleanupChatIds) await finishCleanup(id);
  if (!settings.compactOlderChats) return { compacted: 0, skipped: 0, reason: 'off' };
  const options = { now: now(), days: settings.keepChatsDays, policy };
  const plan = manual ? verifyCompactionPreview(records, previewToken, options) : compactionPlan(records, options);
  if (!manual && now() - archiveOf(records).lastPassAt < PASS_INTERVAL_MS) return { compacted: 0, skipped: 0, reason: 'interval' };
  if (Object.values(records).some(job => job?.kind === 'model-improve' && ['queued', 'running'].includes(job.status)))
    return { compacted: 0, skipped: 0, reason: 'busy' };
  let compacted = 0, skipped = 0;
  for (const item of plan) {
    try {
      const latest = await read(), currentPolicy = await readPolicy();
      const current = compactionPlan(latest, { ...options, policy: currentPolicy }).find(entry => entry.chatId === item.chatId);
      if (!compactionSettings(latest).compactOlderChats || currentPolicy.owner !== policy.owner || currentPolicy.revision !== policy.revision ||
          !current || current.signature !== item.signature) { skipped++; continue; }
      await retain(latest, ['task:' + item.chatId, ...Object.entries(latest)
        .filter(([key, job]) => key.startsWith('job:') && job?.taskId === item.chatId).map(([key]) => key)]);
      const commitPolicy = await readPolicy();
      if (commitPolicy.allowed === false || commitPolicy.owner !== currentPolicy.owner ||
          commitPolicy.revision !== currentPolicy.revision || commitPolicy.personal !== currentPolicy.personal) { skipped++; continue; }
      const saved = await write({ action: 'archive-chat', chat: current.digest, examples: current.examples, signature: current.signature,
        cutoff: options.now - settings.keepChatsDays * DAY_MS, protection: protectionStamp(latest) });
      if (!saved?.archived) { skipped++; continue; }
      compacted++;
      await finishCleanup(item.chatId);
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

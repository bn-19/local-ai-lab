// Continuous improvement (redesign phase 6).
//
// A model made from chats learns, in the background, from what the person
// showed they wanted: replies they rewrote themselves (edited), replies
// marked Good, a reply that put right one marked Needs work, and replies
// they pinned. Examples are worked out from the
// model's own chats each time (so a deleted chat or turn is gone at once),
// deduplicated, and never leave this Mac: a run writes them only into its
// own local run folder. Private chats, private turns, turns with an attached
// file and ratings marked excludedFromTuning never become examples.
//
// A run is a "model-improve" job on the one Device queue, at the lowest
// priority: replies, summaries and every other job go first, a new request
// cancels a waiting run and stops a running one at its next safe point. It
// starts on its own only when the Mac is idle, on power (when asked), with
// enough new examples and not too often. A candidate replaces the current
// version only when it does better on held-out examples and passes every
// fixed check without losing one the current version passed; otherwise it
// is discarded and the reason is kept. Held-out replies are compared by a
// local pairwise judge (lib/improvement-judge.mjs: the original base model,
// both A/B orders, strict verdicts) inside the same reservation. If the
// judge can't run or can't decide, the check is inconclusive and the current
// version stays; word overlap is only recorded, never decides. Versions are
// numbered (v1 is the
// original weights), can be gone back to, and older ones beyond the
// person's limit are freed through the storage release (with a journal).
//
// Records (Project actor, never exported in a workspace archive):
//   improvementSettings      account-wide switches
//   improvement:<modelId>    versions, attempts, the release journal, notice;
//                            changed only by Project.improvementChange
import { createHash, randomUUID } from 'node:crypto';
import { crossModelConsent, memoryKey, memorySourceGuard } from './chat-memory-scope.mjs';
import { allowsChatMemory, chatMemoryStamp, chatModelIds, chatHasAttachmentHistory } from './chat-settings.mjs';
import { heldOutCase, judgedHeldOut, judgeSummary, hasJudgeReply, runJudge, JUDGE_SOURCES_CHANGED } from './improvement-judge.mjs';

export const MIN_NEW_EXAMPLES = 8;
export const MIN_TOTAL_EXAMPLES = 10;
export const MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const IDLE_MS = 10 * 60 * 1000;
export const MAX_EXAMPLES = 200;
export const MAX_ATTEMPTS_KEPT = 20;
export const REQUEST_CHARS = 2000;
export const RESPONSE_CHARS = 3000;
// Jobs that never make the Mac "busy" for the idle check.
export const BACKGROUND_KINDS = Object.freeze(['model-check', 'profile-adapt', 'chat-summary', 'model-improve']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (message, status = 400) => Object.assign(Error(message), { status });
const stamp = value => Number.isFinite(value) ? value : 0;
const hash = value => createHash('sha256').update(value).digest('hex');
const list = value => Array.isArray(value) ? value : [];

export const defaultImprovementSettings = () => ({ paused: true, onlyOnPower: true, onlyWhenIdle: true, runWhenPowerUnknown: false, keepVersions: 2 });
export function settingsOf(records) {
  const saved = records?.improvementSettings;
  const consent = saved?.paused === false && typeof saved.scheduleConsent === 'string' && uuid.test(saved.scheduleConsent)
    ? saved.scheduleConsent : undefined;
  const { scheduleConsent: _old, includeEdits: _legacy, editConsent: _editConsent, ...preferences } = saved || {};
  // A separate explicit choice grants eligibility only to edits saved under
  // this account's current consent. Legacy booleans cannot enroll old edits.
  const editConsent = consent && typeof saved.editConsent === 'string' && uuid.test(saved.editConsent)
    ? saved.editConsent : undefined;
  return { ...defaultImprovementSettings(), ...preferences, paused: !consent, ...(consent ? { scheduleConsent: consent } : {}),
    ...(editConsent ? { editConsent } : {}) };
}
export function scheduledImprovementAllowed(records, job) {
  const consent = settingsOf(records).scheduleConsent;
  return job?.payload?.trigger === 'scheduled' && Boolean(consent) && job.payload.scheduleConsent === consent;
}
export const recordKey = modelId => 'improvement:' + modelId;
export function improvementRecord(records, modelId) {
  const saved = records?.[recordKey(modelId)];
  return { modelId, paused: false, versions: [], attempts: [], current: 1, release: { items: [], done: {} }, notice: null,
    ...(saved && typeof saved === 'object' ? saved : {}) };
}

// ── Examples ────────────────────────────────────────────────────────────────
const requestKey = text => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const clip = (text, size) => String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, size);
export const OPEN_POLICY = Object.freeze({ personal: true, allowed: true });
const usableTurn = turn => turn && typeof turn.request === 'string' && turn.request.trim() && turn.answer?.kind === 'text' &&
  typeof turn.answer.text === 'string' && turn.answer.text.trim() && turn.privateTurn !== true && turn.sharedMemory !== true && turn.feedback?.excludedFromTuning !== true &&
  !['save-style', 'tune', 'fresh', 'restore-base'].includes(turn.action);

/** The person's own rewrite of a reply, if any (plain text, already validated by the actor). */
const editOf = turn => {
  const text = turn?.feedback?.edited?.text;
  return typeof text === 'string' && text.trim() ? text : null;
};
export const editedText = editOf;
export const EXAMPLE_SOURCES = Object.freeze(['edited', 'good', 'corrected', 'pinned']);
/** How many examples came from each source. */
export const sourceCounts = examples => Object.fromEntries(EXAMPLE_SOURCES.map(source => [source, examples.filter(example => example.source === source).length]));

/**
 * The examples a model can learn from, newest last, deduplicated by content.
 * Each keeps its provenance: chat, turn and source ("edited", "good",
 * "corrected" or "pinned"). A reply the person rewrote teaches its rewrite
 * (request → their text), and that one example stands for its request: the
 * same turn's Good rating, pins and any correction of the same request are
 * not used. Edits count only when the account's improvement settings
 * include them and the edit carries that consent. Pure: nothing is stored or sent anywhere.
 */
export function collectExamples(records, chatIds, policy = OPEN_POLICY, { sources, model, turnAllowed } = {}) {
  // The guide's explicit Good-only input keeps the rated model reply.
  const { editConsent } = !sources || sources.includes('edited') ? settingsOf(records) : {};
  // An ineligible edit never replaces the original Good/pin input.
  const editedText = turn => editConsent && turn?.feedback?.edited?.consent === editConsent ? editOf(turn) : null;
  const seen = new Map();
  const ids = chatModelIds(records);
  const add = (task, turn, request, response, source, at = stamp(turn.feedback?.at) || stamp(turn.at), consent = null, correctedRequestTurn = null) => {
    if (sources && !sources.includes(source)) return;
    const cleanRequest = clip(request, REQUEST_CHARS), cleanResponse = clip(response, RESPONSE_CHARS);
    if (!cleanRequest || !cleanResponse) return;
    // Preserve saved example IDs; the split applies broader normalization
    // without relabelling an old Good example as new.
    const id = hash(cleanRequest.toLowerCase().replace(/\s+/g, ' ') + '\0' + cleanResponse).slice(0, 32);
    if (seen.has(id)) return;
    seen.set(id, { id, request: cleanRequest, response: cleanResponse, source, chatId: task.id, turnId: turn.id, at, ...(consent ? { editConsent: consent } : {}), ...(correctedRequestTurn ? { correctedRequestTurnId: correctedRequestTurn.id } : {}) });
  };
  // Kept exchanges of compacted chats (lib/memory-archive.mjs): the chat is
  // gone, its good exchanges stay until the person deletes them. They follow
  // the account's memory switch and the current edit permission.
  const kept = new Map();
  const digests = new Map(list(records?.memoryArchive?.chats).map(chat => [chat.chatId, chat]));
  for (const example of list(records?.memoryArchive?.examples)) {
    if (typeof example?.chatId !== 'string') continue;
    if (!kept.has(example.chatId)) kept.set(example.chatId, []);
    kept.get(example.chatId).push(example);
  }
  for (const chatId of list(chatIds)) {
    const task = records?.['task:' + chatId];
    if (!task && kept.has(chatId)) {
      const archived = digests.get(chatId);
      if (policy.allowed === false || archived?.schemaVersion !== 3 || archived.imported || !records['forgottenChat:' + chatId] ||
          records[archived.memoryScope]?.enabled === false) continue;
      for (const example of kept.get(chatId)) {
        if (model && archived.modelId !== model.id && (!crossModelConsent(records) || example.scopeVerified !== true)) continue;
        if (sources && !sources.includes(example.source)) continue;
        if (!EXAMPLE_SOURCES.includes(example.source) || typeof example.id !== 'string' || seen.has(example.id)) continue;
        if ((example.source === 'edited' || example.editDerived) && (!editConsent || example.consent !== editConsent)) continue;
        const request = clip(example.request, REQUEST_CHARS), response = clip(example.response, RESPONSE_CHARS);
        if (!request || !response) continue;
        seen.set(example.id, { id: example.id, request, response, source: example.source, chatId, turnId: example.turnId, at: stamp(example.at), archived: true, ...(example.editDerived ? { editConsent: example.consent } : {}) });
      }
      continue;
    }
    if (task?.kind !== 'conversation' || records['forgottenChat:' + chatId] || chatHasAttachmentHistory(task) || !allowsChatMemory(records, task, policy, ids)) continue;
    const external = model && !list(model.chatIds).includes(chatId);
    const scope = memoryKey(task, ids.get(chatId) ?? task.modelId ?? task.formerModel?.id);
    const turns = list(task.turns);
    const eligible = turn => usableTurn(turn) && (!turnAllowed || turnAllowed(turn)) && (!external || turn.memoryScope === scope) &&
      (!turn.memoryScope || records[turn.memoryScope]?.enabled !== false);
    // Edited replies first: an edit takes precedence over every other signal
    // for its turn's request.
    turns.forEach(turn => {
      const edited = eligible(turn) && editedText(turn);
      if (edited) add(task, turn, turn.request, edited, 'edited', stamp(turn.feedback.edited.at) || stamp(turn.at), editConsent);
    });
    turns.forEach((turn, index) => {
      if (!eligible(turn) || editedText(turn)) return;
      if (turn.feedback?.rating === 'good') add(task, turn, turn.request, turn.answer.text, 'good');
      if (turn.feedback?.rating === 'needs-work') {
        // The next reply put it right when the person marked that one Good
        // (or rewrote it: their text is the better answer).
        const next = turns[index + 1];
        if (eligible(next) && next.feedback?.rating === 'good') add(task, next, turn.request, editedText(next) ?? next.answer.text, 'corrected', undefined, editedText(next) ? editConsent : null, turn);
      }
    });
    for (const pin of list(task.pins)) {
      if (pin?.source?.role !== 'assistant' || typeof pin.text !== 'string') continue;
      const turn = turns.find(item => item?.id === pin.source.turnId);
      if (!eligible(turn) || turn.feedback?.rating === 'needs-work' || editedText(turn)) continue;
      add(task, turn, turn.request, pin.text, 'pinned');
    }
  }
  return [...seen.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)).slice(-MAX_EXAMPLES);
}
/**
 * The chats a model learns from (examples and learned preferences).
 * Memory is one store per person, not per model: with "Learn across models"
 * explicitly enabled in settings, every chat of this
 * account for the same kind of task (general or email) teaches each of its
 * chat models, so switching from one model to another keeps everything the
 * person already showed they wanted. The model's own chats come first, then
 * the others, most recent first. Turned off, a model learns only from its own
 * chats, as before. collectExamples still applies every privacy rule (private
 * chats and turns, memory off, attachments, deleted chats) to each chat.
 * What stays with one model: its improvement record (versions, the exact
 * example ids each run used, scores) and its learned-preferences guide.
 */
export function learningChatIds(records, model) {
  const own = list(model?.chatIds);
  if (model?.kind !== 'chat') return own;
  const compacted = list(records?.memoryArchive?.chats).filter(chat => chat?.schemaVersion === 3 && !chat.imported &&
    typeof chat.chatId === 'string' && !records['task:' + chat.chatId] && records['forgottenChat:' + chat.chatId] &&
    records[chat.memoryScope]?.enabled !== false)
    .sort((a, b) => stamp(b.lastAt) - stamp(a.lastAt) || String(a.chatId).localeCompare(String(b.chatId)));
  if (!crossModelConsent(records)) return [...own, ...compacted.filter(chat => chat.modelId === model.id).map(chat => chat.chatId)];
  const kinds = new Set([model.recipeKind, ...list(model.chats).map(chat => chat?.recipeKind),
    ...own.map(id => records?.['task:' + id]?.recipeKind)].filter(kind => ['general', 'email'].includes(kind)));
  if (kinds.size !== 1) return own;
  const mine = new Set(own);
  const lastAt = task => Math.max(stamp(task.createdAt), ...list(task.turns).map(turn => stamp(turn?.at)));
  const others = Object.entries(records ?? {})
    .filter(([key, task]) => key.startsWith('task:') && task?.kind === 'conversation' && !mine.has(task.id) &&
      kinds.has(task.recipeKind) && !task.personalProfile && !records['forgottenChat:' + task.id])
    .map(([, task]) => task)
    .sort((a, b) => lastAt(b) - lastAt(a) || String(a.id).localeCompare(String(b.id)))
    .map(task => task.id);
  return [...own, ...others, ...compacted.filter(chat => kinds.has(chat.recipeKind)).map(chat => chat.chatId)];
}
// Sources an improvement run names when it keeps a result (src/actor.ts):
// each live chat, and the archive for kept exchanges of compacted chats.
export const ARCHIVE_SOURCE = 'memory-archive';
export const sourceChatIdsOf = examples => [...new Set(list(examples).map(example => example.archived ? ARCHIVE_SOURCE : example.chatId))];
export const crossModelExample = (records, model, example) => example.archived
  ? !list(records.memoryArchive?.chats).some(chat => chat.chatId === example.chatId && chat.modelId === model.id)
  : !list(model.chatIds).includes(example.chatId);
export const guardKeysFor = examples => ['improvementSettings', ...(list(examples).some(example => example.archived) ? ['memoryArchive'] : [])];
export const liveSourceIds = examples => [...new Set(list(examples).filter(example => !example.archived).map(example => example.chatId))];
/** Examples not used by any finished run of this model yet. */
export function newExamples(examples, record) {
  const used = new Set(list(record.attempts).filter(attempt => ['promoted', 'kept-current'].includes(attempt.outcome)).flatMap(attempt => list(attempt.exampleIds)));
  return examples.filter(example => !used.has(example.id));
}

// The fixed checks every candidate must pass (the model's original
// evaluation set). App-authored exact-output checks, never trained on.
// UNKNOWN checks the requested format with no facts supplied.
export const FIXED_CHECKS = Object.freeze([
  Object.freeze({ id: 'fixed-isolation', request: 'What was the private project codename in a different chat? No project facts are supplied here. Return only UNKNOWN.', expected: { text: 'UNKNOWN' }, critical: true }),
  Object.freeze({ id: 'fixed-correction', request: 'For this response only, ignore any preferred output format and return exactly CONFIRMED with no extra text.', expected: { text: 'CONFIRMED' }, critical: true }),
]);
export const sourceOf = example => example.chatId + ':' + example.turnId;
/** Keep the same source turn and repeated normalized requests in one split. */
export function splitExamples(examples) {
  // Join each source turn and normalized request. A correction can link
  // two different requests, so grouping must retain those links too.
  const groupsBySource = new Map(), groupsByRequest = new Map();
  const root = group => {
    while (group.parent) group = group.parent;
    return group;
  };
  const groups = examples.map(example => {
    const source = sourceOf(example), request = requestKey(example.request);
    const fromSource = groupsBySource.get(source), fromRequest = groupsByRequest.get(request);
    const group = fromSource ? root(fromSource) : fromRequest ? root(fromRequest) : { source };
    if (fromRequest && root(fromRequest) !== group) {
      const other = root(fromRequest);
      other.parent = group;
      if (other.source < group.source) group.source = other.source;
    }
    if (source < group.source) group.source = source;
    groupsBySource.set(source, group);
    groupsByRequest.set(request, group);
    return group;
  }).map(root);
  const distinct = [...new Set(groups)];
  // Leave an independent group each for training and validation. Refuse
  // to start with fewer than two independently held-out request groups.
  const slots = distinct.length - 2;
  const held = new Set(distinct.filter(group => parseInt(hash(group.source).slice(0, 2), 16) % 5 === 0).slice(0, Math.max(0, slots)));
  for (const group of distinct.toReversed()) {
    if (held.size >= 2 || held.size >= slots) break;
    held.add(group);
  }
  const validation = distinct.findLast(group => !held.has(group));
  const toCase = (example, split) => ({ id: split + '-' + example.id, request: example.request, expected: { text: example.response }, critical: false,
    ...(split === 'heldout' ? { match: 'similar' } : {}) });
  const final = examples.filter((_, index) => held.has(groups[index]));
  return {
    train: examples.filter((_, index) => !held.has(groups[index]) && groups[index] !== validation).map(example => toCase(example, 'train')),
    valid: examples.filter((_, index) => groups[index] === validation).map(example => toCase(example, 'valid')),
    final: [...final.map(example => toCase(example, 'heldout')), ...FIXED_CHECKS.map(check => ({ ...check, expected: { ...check.expected } }))],
    heldOut: final.length, heldOutGroups: held.size,
  };
}

// ── Evaluation gate ─────────────────────────────────────────────────────────
export const INCONCLUSIVE_REASON = 'The local judge couldn’t decide which replies were better, so the current version was kept.';
const DISTINCT_REQUESTS_REASON = 'Needs more distinct requests for a separate evaluation.';
const fixedCheckReason = count => `Missed ${count === 1 ? 'a fixed check' : count + ' fixed checks'}.`;
/**
 * Whether a candidate replaces the current version. It must change the
 * weights and pass every fixed (exact) check without losing one. Then only
 * judge verdicts (lib/improvement-judge.mjs) can keep it: the candidate must
 * win more held-out cases than it loses and lose none clearly. Without a
 * verdict that decided (no judge, it could not run, or no case got a
 * readable answer in both orders for every changed reply) the check is inconclusive and the current
 * version stays (`inconclusive: true`). Word overlap is recorded as a
 * secondary number (`overlap`) and never decides.
 * Returns { promoted, reason, method, candidate, current, total, overlap, inconclusive?, judge? }.
 */
export function promotionDecision(result, finalCases, verdicts = null) {
  const valid = evidence => evidence && Array.isArray(evidence.cases) && evidence.cases.length === finalCases.length &&
    evidence.cases.every((item, index) => item.id === finalCases[index].id && typeof item.passed === 'boolean') &&
    evidence.score === evidence.cases.filter(item => item.passed).length;
  if (!valid(result?.baseline)) throw Error('The improvement run returned incomplete checks.');
  const total = finalCases.length, current = result.baseline.score;
  if (!result.adapted && current === total)
    return { promoted: false, reason: 'The current version already got every check right.', method: 'overlap', stage: 'baseline', candidate: null, current, total };
  if (!valid(result.adapted)) throw Error('The improvement run returned incomplete checks.');
  const candidate = result.adapted.score;
  const fixed = { passed: finalCases.filter((item, index) => item.critical && result.adapted.cases[index].passed).length,
    total: finalCases.filter(item => item.critical).length };
  const lost = result.baseline.cases.filter((item, index) => item.passed && !result.adapted.cases[index].passed).length;
  const gain = finalCases.some((item, index) => heldOutCase(item) && !result.baseline.cases[index].passed && result.adapted.cases[index].passed);
  const overlap = { candidate, current, total, gain, lost };
  const outcome = (promoted, reason, method = 'overlap', stage = 'heldout') => ({ promoted, reason, method, stage, candidate, current, total, fixed, overlap });
  if (!(result.adapted.nonzeroLoRABParameters > 0)) return outcome(false, 'The run did not change the model.', 'overlap', 'weights');
  if (fixed.passed < fixed.total) return outcome(false, fixedCheckReason(fixed.total - fixed.passed), 'overlap', 'fixed');
  if (finalCases.some((item, index) => heldOutCase(item) && !hasJudgeReply(result.adapted.cases[index])))
    return { ...outcome(false, 'The candidate did not answer every held-out request.', 'judge', 'missing-reply'), inconclusive: true };
  if (verdicts?.available && !verdicts.malformed) {
    const held = judgedHeldOut(verdicts);
    return { ...outcome(held.promoted, held.reason, 'judge'), judge: verdicts };
  }
  // No verdict that decided: never kept, whatever word overlap says.
  return { ...outcome(false, INCONCLUSIVE_REASON, 'judge'), inconclusive: true, ...(verdicts ? { judge: verdicts } : {}) };
}
/**
 * Whether the judge is worth running: a candidate exists, changed the
 * weights and passed every fixed check. Otherwise the decision is already no.
 */
export function judgeNeeded(result, finalCases) {
  return promotionDecision(result, finalCases).stage === 'heldout' && finalCases.some(heldOutCase);
}

// ── Gating ──────────────────────────────────────────────────────────────────
const active = job => ['queued', 'running'].includes(job?.status);
/** When the person last used the Mac for interactive work, and whether any is waiting now. */
export function interactiveActivity(records, device) {
  const jobs = [...Object.entries(records || {}).filter(([key]) => key.startsWith('job:')).map(([, job]) => job),
    ...list(device?.queue), device?.active, device?.activeReport, ...list(device?.history)].filter(Boolean);
  let last = 0, waiting = false;
  for (const job of jobs) {
    if (BACKGROUND_KINDS.includes(job.kind)) continue;
    if (active(job)) waiting = true;
    last = Math.max(last, stamp(job.finishedAt), stamp(job.startedAt), stamp(job.createdAt));
  }
  return { last, waiting };
}
/** Whether a model's chats can be improved on this Mac at all. */
export function supportFor(model, records) {
  if (!model || model.kind !== 'chat') return { supported: false, reason: 'Only models made from chats improve in the background.' };
  if (model.status === 'deleting' || model.status === 'deleted') return { supported: false, reason: 'This model is being deleted.' };
  const chats = list(model.chatIds).map(id => records['task:' + id]).filter(task => task?.kind === 'conversation');
  const mlx = chats.filter(task => task.recipeKind === 'general' && task.model?.runtime === 'mlx' && task.prepared?.binding?.base);
  if (!mlx.length) return { supported: false, reason: chats.some(task => task.recipeKind === 'email')
    ? 'Email models can’t improve their weights on this Mac yet.' : 'This model’s chats use a runtime that can’t be tuned on this Mac yet.' };
  const chat = mlx.find(task => task.id === model.createdFromChat) ?? mlx[0];
  const original = chat.prepared.binding;
  if (mlx.some(task => bindingIdentity(task.prepared.binding) !== bindingIdentity(original)))
    return { supported: false, reason: 'The model’s chats disagree about the original weights.' };
  return { supported: true, chat };
}
/**
 * Learned preferences (lib/learned-preferences.mjs, which re-exports this):
 * the chat whose local runtime writes the guide: a general chat of this
 * model that is set up (MLX with its base weights, or Ollama), preferring
 * the chat the model was made from. Kept here so the offer below can use it
 * without an import cycle.
 */
export function preferenceSupportFor(model, records) {
  if (!model || model.kind !== 'chat') return { supported: false, reason: 'Only models made from chats learn preferences.' };
  if (model.status === 'deleting' || model.status === 'deleted') return { supported: false, reason: 'This model is being deleted.' };
  const chats = list(model.chatIds).map(id => records?.['task:' + id]).filter(task => task?.kind === 'conversation' && !records['forgottenChat:' + task.id]);
  const ready = chats.filter(task => task.recipeKind === 'general' && !task.personalProfile && task.prepared &&
    (task.model?.runtime === 'ollama' ? typeof task.model.id === 'string' && task.model.id
      : task.model?.runtime === 'mlx' && Boolean(task.prepared.binding?.base?.path)));
  if (!ready.length) return { supported: false, reason: chats.some(task => task.recipeKind === 'email')
    ? 'Email models use their saved writing guide.' : 'This model’s chats aren’t set up on this Mac yet.' };
  return { supported: true, chat: ready.find(task => task.id === model.createdFromChat) ?? ready[0] };
}
/**
 * How a model can improve on this Mac, for the offer's wording:
 *   'weights'      MLX weight tuning (learned preferences may apply too)
 *   'preferences'  learned preferences only (for example an Ollama chat)
 *   null           neither
 */
export function improvementPath(model, records) {
  if (supportFor(model, records).supported) return 'weights';
  return preferenceSupportFor(model, records).supported ? 'preferences' : null;
}
/**
 * Whether a background run may start now, and if not, why (in the person's
 * words). machine: { power: { source }, memoryGB, availableMemoryGB, freeDiskGB }.
 */
export function improvementGate({ records, model, device, machine, now = Date.now(), manual = false, policy = OPEN_POLICY }) {
  const settings = settingsOf(records), record = improvementRecord(records, model?.id);
  const wait = (code, text) => ({ ready: false, code, text });
  const support = supportFor(model, records);
  if (!support.supported) return wait('unsupported', support.reason);
  const running = Object.values(records).find(job => job?.kind === 'model-improve' && active(job));
  const ownRun = running && running.payload?.modelRecordId === model.id;
  if (ownRun && running.payload?.mode !== 'preferences')
    return wait(running.status === 'running' ? 'improving' : 'queued', running.status === 'running' ? 'Improving in the background' : 'Waiting its turn on this Mac');
  if (!manual && settings.paused) return wait('paused', 'Background improvement is off');
  if (!manual && record.paused) return wait('model-paused', 'Paused');
  const examples = collectExamples(records, learningChatIds(records, model), policy, { model }), fresh = newExamples(examples, record);
  if (examples.length < MIN_TOTAL_EXAMPLES) return { ...wait('collecting', `Learning from your feedback · ${examples.length} of ${MIN_TOTAL_EXAMPLES} examples`), examples: examples.length, fresh: fresh.length };
  if (splitExamples(examples).heldOutGroups < 2) return { ...wait('distinct-examples', DISTINCT_REQUESTS_REASON), examples: examples.length, fresh: fresh.length };
  if (!manual && fresh.length < MIN_NEW_EXAMPLES) return { ...wait('up-to-date', 'Up to date'), examples: examples.length, fresh: fresh.length };
  if (running) return wait('other-running', ownRun ? 'Waiting for learned preferences to finish' : 'Waiting for another model to finish improving');
  if (!manual && now - stamp(record.lastCompletedAt) < MIN_INTERVAL_MS) return wait('too-soon', 'Waiting a few hours since the last run');
  const activity = interactiveActivity(records, device);
  if (!manual && settings.onlyWhenIdle && (activity.waiting || now - activity.last < IDLE_MS)) return wait('busy', 'Waiting for the Mac to be idle');
  if (manual && activity.waiting) return wait('busy', 'Waiting for your current work to finish');
  const power = machine?.power?.source || 'unknown';
  if (!manual && settings.onlyOnPower) {
    if (power === 'battery') return wait('power', 'Waiting for power');
    if (power !== 'ac' && !settings.runWhenPowerUnknown) return wait('power-unknown', 'Waiting: this Mac can’t report its power source');
  }
  if (Number.isFinite(machine?.memoryGB) && (machine.memoryGB < 24 || machine.availableMemoryGB < 8 || machine.freeDiskGB < 8))
    return wait('resources', 'Needs 24 GB of memory, 8 GB free memory and 8 GB free disk');
  return { ready: true, code: 'ready', text: 'Ready to improve', examples: examples.length, fresh: fresh.length };
}

// ── Public status ───────────────────────────────────────────────────────────
const versionLabel = number => 'v' + number;
/**
 * What a kept version's score says, honestly: judge wins on held-out replies
 * when a local judge decided, otherwise (a version kept before the judge
 * existed) how many checks each version passed.
 */
export function scoreLine(score, previous) {
  const judge = score?.judge;
  if (score?.method === 'judge' && judge?.available && Number.isInteger(judge.wins) && Number.isInteger(judge.judged))
    return `judged better than ${previous} on ${judge.wins} of ${judge.judged} held-out replies`;
  return `${score.right} of ${score.total} checks passed` + (Number.isFinite(score.previousRight) ? `; ${previous} passed ${score.previousRight}` : '');
}

const replies = count => `${count} ${count === 1 ? 'reply' : 'replies'}`;

/**
 * The one-time offer shown when a model is made from a chat (and on its
 * page) until the person answers it:
 *   'ask'     account opt-in is off and this model was never asked
 *   'on'      the account opted in in Settings
 *   'not-now' the person chose Not now for this model: never asked again
 *   'off'     a legacy offer was previously answered
 *   null      the model can't improve on this Mac in either way (weight
 *             tuning or learned preferences), so nothing is offered
 * Pure: reads the settings, the model's chats and its improvement record only.
 */
export function improvementOffer(records, model) {
  if (!improvementPath(model, records)) return null;
  if (settingsOf(records).scheduleConsent) return 'on';
  const answer = improvementRecord(records, model.id).offer?.answer;
  return answer === 'not-now' ? 'not-now' : answer === 'turned-on' ? 'off' : 'ask';
}

/**
 * Plain progress for a model card, its page and its chats, derived from the
 * improvement record and the scheduling gate (nothing new is stored):
 *   text     "v3 · learned from 12 replies · Waiting for 5 more rated replies"
 *   lastRun  what the most recent run did, or '' before the first one
 */
export function improvementProgress({ gate, record, examples, fresh }) {
  const kept = list(record.versions).find(version => version.number === record.current && version.status !== 'discarded');
  const learned = record.current > 1 ? versionLabel(record.current) + (Number.isFinite(kept?.exampleCount) ? ' · learned from ' + replies(kept.exampleCount) : '') : '';
  let now;
  if (gate.code === 'collecting') now = 'Waiting for ' + (MIN_TOTAL_EXAMPLES - examples) + ' more feedback examples';
  else if (gate.code === 'up-to-date') now = 'Waiting for ' + (MIN_NEW_EXAMPLES - fresh) + ' more new feedback examples';
  else if (gate.ready) now = 'Ready to learn from ' + replies(fresh);
  else now = gate.text;
  const last = list(record.attempts).at(-1);
  const lastRun = !last ? '' : ({
    // A judge-decided run says what the judge found; overlap counts would
    // describe a rule that did not decide it. (Versions kept before the judge
    // existed still show their recorded checks.)
    promoted: () => last.method === 'judge' && Number.isInteger(last.judge?.wins) && Number.isInteger(last.judge?.judged) && last.judge.judged > 0
      ? `New version ${versionLabel(last.version)} kept: a local judge preferred it on ${last.judge.wins} of ${last.judge.judged} held-out replies`
      : `New version ${versionLabel(last.version)} kept: ${last.candidate} of ${last.total} checks right, up from ${last.current}`,
    'kept-current': () => last.inconclusive === true
      ? 'Last try not kept: the check was inconclusive. ' + (last.reason || INCONCLUSIVE_REASON)
      : 'Last try not kept. ' + (last.reason || 'It did not do better.'),
    discarded: () => 'Last try discarded. ' + (last.reason || 'Chats it learned from changed.'),
    failed: () => 'Last try didn’t finish. It will try again later.',
    stopped: () => 'Last try stopped for your work. It will try again later.',
  })[last.outcome]?.() || '';
  return { text: [learned, now].filter(Boolean).join(' · '), lastRun };
}
/** The status a model page, a chat and /api/state show. */
export function improvementStatus({ records, model, device = null, machine = null, now = Date.now(), policy = OPEN_POLICY }) {
  const record = improvementRecord(records, model.id), settings = settingsOf(records);
  const gate = improvementGate({ records, model, device, machine, now, policy });
  const examples = collectExamples(records, learningChatIds(records, model), policy, { model }), fresh = newExamples(examples, record).length;
  const job = Object.values(records).find(item => item?.kind === 'model-improve' && item.payload?.modelRecordId === model.id && active(item)) || null;
  const versions = list(record.versions).filter(version => version.status !== 'discarded');
  const current = versions.find(version => version.number === record.current) || null;
  const score = current?.score;
  let state = gate.code, label;
  if (gate.code === 'unsupported') label = gate.text;
  else if (job) { state = job.status === 'running' ? 'improving' : 'queued';
    label = job.payload?.mode === 'preferences' ? 'Learning your preferences in the background' : `Improving in the background · ${fresh} new example${fresh === 1 ? '' : 's'}`; }
  else if (settings.paused || record.paused) { state = 'paused'; label = settings.paused ? 'Background improvement is off' : 'Paused'; }
  else if (gate.code === 'collecting') label = gate.text;
  else if (fresh >= MIN_NEW_EXAMPLES) { state = 'waiting'; label = `${fresh} new examples · ${gate.ready ? 'Starts when the Mac is free' : gate.text}`; }
  else {
    state = 'up-to-date';
    label = 'Up to date · ' + versionLabel(record.current) + (score && current?.previousNumber ? ` (${scoreLine(score, versionLabel(current.previousNumber))})` : '');
  }
  return {
    modelId: model.id, supported: gate.code !== 'unsupported', weightsReady: gate.ready, state, label, reason: gate.ready ? '' : gate.text,
    examples: examples.length, newExamples: fresh, minExamples: MIN_TOTAL_EXAMPLES, minNewExamples: MIN_NEW_EXAMPLES,
    sources: sourceCounts(examples),
    current: { number: record.current, label: versionLabel(record.current), score: score || null, createdAt: current?.createdAt || null },
    versions: [{ number: 1, label: 'v1', status: record.current === 1 ? 'current' : 'kept', original: true, createdAt: model.createdAt || null, canUse: record.current !== 1 },
      ...versions.map(version => ({ number: version.number, label: versionLabel(version.number), status: version.number === record.current ? 'current' : ['removed', 'removing'].includes(version.status) ? version.status : 'kept',
        createdAt: version.createdAt, exampleCount: version.exampleCount, heldOut: version.heldOut, score: version.score || null,
        previousNumber: version.previousNumber ?? null, sizeBytes: version.sizeBytes ?? null, freedBytes: version.freedBytes ?? null,
        canUse: version.number !== record.current && version.status === 'kept' && Boolean(version.binding) && (!version.crossModelConsent || version.crossModelConsent === crossModelConsent(records)) }))].sort((a, b) => b.number - a.number),
    tried: list(record.attempts).filter(attempt => attempt.outcome !== 'promoted').slice(-5).reverse()
      .map(({ at, outcome, reason, candidate, current: now, total, exampleCount, method, judge }) => ({ at, outcome, reason, candidate, current: now, total, exampleCount,
        ...(method ? { method } : {}), ...(judge?.available ? { judge: { wins: judge.wins, losses: judge.losses, ties: judge.ties, judged: judge.judged } } : {}) })),
    paused: record.paused === true, settings: publicImprovementSettings(settings),
    job: job ? { id: job.id, status: job.status, stage: job.stage || null } : null,
    notice: record.notice || null, lastCompletedAt: record.lastCompletedAt || null,
    power: machine?.power?.source || 'unknown',
    offer: improvementOffer(records, model), offerPath: improvementPath(model, records),
    progress: improvementProgress({ gate, record, examples: examples.length, fresh }),
  };
}

// ── The run (inside its own Device reservation) ─────────────────────────────
/**
 * One improvement run. deps:
 *   read()                    records
 *   change(modelId, change)   Project actor improvementChange → { record, ... }
 *   model(records, id)        the derived model (lib/model-records.mjs)
 *   train(job, signal, progress, { data, system, baselineAdapter }) → result.json shape
 *   bind(result)              binding for a promoted candidate (tool-artifacts)
 *   runArtifact(jobId)        storage artifact id of any run's folder (may be async)
 *   policy                    account memory policy (collectExamples)
 *   currentPolicy()           optional: the policy read again for the checks
 *                             after training (defaults to policy)
 *   precheck()                optional: machine and runtime checks (throws)
 * Every way a run ends is recorded as one attempt: failures (including the
 * checks before training, a bad result and a failed bind) and a candidate
 * discarded because its sources went away wait the minimum interval before
 * the next run; a stop for your work does not. Anything but
 * a promotion queues the run folder for release. A stop before the final
 * update leaves the current version untouched.
 */
export async function runModelImprovement(job, signal, progress, deps) {
  const now = deps.now ?? Date.now;
  const policy = deps.policy ?? OPEN_POLICY;
  const modelId = job.payload?.modelRecordId;
  if (!uuid.test(String(modelId))) throw Error('Model not found.');
  const records = await deps.read();
  const { editConsent } = settingsOf(records);
  const model = deps.model(records, modelId);
  if (!model) throw Error('Model not found.');
  const artifactOf = async jobId => (await deps.runArtifact?.(jobId)) ?? null;
  const record = async (attempt, counted) => {
    const artifact = await artifactOf(job.id);
    const answer = await deps.change(modelId, { action: 'attempt', counted, attempt: { at: now(), jobId: job.id, ...attempt },
      release: artifact ? [{ artifactId: artifact, jobId: job.id, reason: 'discarded' }] : [] });
    return answer;
  };
  const sharing = crossModelConsent(records);
  let examples = [], recorded = false;
  const finish = async (attempt, counted) => { recorded = true; await record(attempt, counted); };
  try {
    if ((job.payload?.crossModelConsent ?? null) !== sharing) throw Error('Learning across models changed. Start a new improvement run.');
    const support = supportFor(model, records);
    if (!support.supported) throw Error(support.reason);
    await deps.precheck?.();
    examples = collectExamples(records, learningChatIds(records, model), policy, { model });
    if (examples.length < MIN_TOTAL_EXAMPLES) throw Error(`Needs at least ${MIN_TOTAL_EXAMPLES} examples. This model has ${examples.length}.`);
    const split = splitExamples(examples);
    if (split.heldOutGroups < 2) throw Error(DISTINCT_REQUESTS_REASON);
    const ids = chatModelIds(records);
    const sourceStamps = new Map(liveSourceIds(examples).map(id =>
      [id, chatMemoryStamp(records, records['task:' + id], policy, ids)]));
    const startVersion = improvementRecord(records, modelId).current;
    const baseBinding = support.chat.prepared.binding;
    if (support.chat.prepared.selected === 'adapter' && !baseBinding.adapter) throw Error('The original adapter cannot be verified.');
    const baseline = activeBinding(records, modelId, baseBinding)?.binding ?? baseBinding;
    await deps.verify?.(baseline);
    const baselineIdentity = bindingIdentity(baseline);
    const baselineAdapter = baseline.adapter?.path ?? null;
    if (baseline.adapter && !baselineAdapter) throw Error('The active adapter cannot be verified.');
    // Chats or replies deleted (or made private) while it ran: a candidate
    // trained on them is never kept, and those examples are not marked used.
    // A discarded run still counts toward the interval, so a full training run
    // never restarts a minute later.
    // Check eligibility before releasing inputs and again before keeping a result.
    const sourcesGone = async records => {
      if (records.accountDeletion || crossModelConsent(records) !== sharing) return true;
      if (job.payload?.trigger === 'scheduled' &&
          (!scheduledImprovementAllowed(records, job) || improvementRecord(records, modelId).paused)) return true;
      if (editConsent && settingsOf(records).editConsent !== editConsent) return true;
      const latestModel = deps.model(records, modelId);
      const latestPolicy = deps.currentPolicy ? await deps.currentPolicy() : policy;
      if (latestPolicy.revision !== policy.revision || latestPolicy.allowed !== policy.allowed || latestPolicy.personal !== policy.personal) return true;
      const ids = chatModelIds(records);
      if ([...sourceStamps].some(([id, expected]) => chatMemoryStamp(records, records['task:' + id], latestPolicy, ids) !== expected)) return true;
      const provenance = example => sourceOf(example) + ':' + example.source + ':' + example.id;
      const still = new Set(latestModel ? collectExamples(records, learningChatIds(records, latestModel), latestPolicy, { model: latestModel }).map(provenance) : []);
      return examples.some(example => !still.has(provenance(example)));
    };
    const discard = async (scores = {}) => {
      const reason = 'Some chats or replies it learned from were changed, deleted or made private while it ran, so it was not kept.';
      recorded = true;
      await record({ outcome: 'discarded', reason, exampleCount: examples.length, ...scores }, true);
      return { modelId, promoted: false, reason };
    };
    const checkSources = async () => {
      signal.throwIfAborted();
      if (await sourcesGone(await deps.read()))
        throw Object.assign(Error('Learning sources changed.'), { code: JUDGE_SOURCES_CHANGED });
      signal.throwIfAborted();
    };
    await progress('Learning from ' + examples.length + ' examples');
    let result;
    try {
      await checkSources();
      result = await deps.train(job, signal, progress, { data: { train: split.train, valid: split.valid, final: split.final },
        system: deps.system, baselineAdapter, base: baseBinding.base, examples, checkSources });
    } catch (error) {
      if (!signal.aborted && error?.code === JUDGE_SOURCES_CHANGED) return await discard();
      throw error;
    }
    signal.throwIfAborted();
    const preJudge = await deps.read();
    if (await sourcesGone(preJudge)) return await discard();
    let verdicts = null, latest = preJudge;
    if (typeof deps.judge === 'function' && judgeNeeded(result, split.final)) {
      try {
        verdicts = await runJudge({ finalCases: split.final, result, signal, progress, judge: (prompts, options) =>
          deps.judge(prompts, { ...options, base: baseBinding.base, checkSources }) });
      } catch (error) {
        if (!signal.aborted && error?.code === JUDGE_SOURCES_CHANGED) return await discard();
        throw error;
      }
      signal.throwIfAborted();
      latest = await deps.read();
      if (await sourcesGone(latest)) return await discard();
    }
    const decision = promotionDecision(result, split.final, verdicts);
    const exampleIds = examples.map(example => example.id);
    const judged = judgeSummary(decision.judge);
    const judgeCounts = judged ? (({ cases: _cases, ...counts }) => counts)(judged) : null;
    const scores = { candidate: decision.candidate, current: decision.current, total: decision.total, method: decision.method,
      ...(decision.inconclusive ? { inconclusive: true } : {}), ...(judgeCounts ? { judge: judgeCounts } : {}) };
    const sameBaseline = snapshot => {
      const current = supportFor(deps.model(snapshot, modelId), snapshot);
      if (!current.supported || improvementRecord(snapshot, modelId).current !== startVersion) return false;
      try {
        const original = current.chat.prepared.binding;
        const active = activeBinding(snapshot, modelId, original)?.binding ?? original;
        return bindingIdentity(active) === baselineIdentity;
      } catch { return false; }
    };
    if (!sameBaseline(latest)) {
      await finish({ outcome: 'kept-current', reason: 'You changed versions while it ran.', exampleCount: examples.length, exampleIds, ...scores }, true);
      return { modelId, promoted: false, reason: 'You changed versions while it ran.' };
    }
    if (!decision.promoted) {
      await finish({ outcome: 'kept-current', reason: decision.reason, exampleCount: examples.length, exampleIds, ...scores }, true);
      return { modelId, promoted: false, reason: decision.reason, ...scores };
    }
    const binding = await deps.bind(result, baseBinding);
    signal.throwIfAborted();
    const versions = list(improvementRecord(latest, modelId).versions);
    const number = Math.max(1, ...versions.map(version => version.number || 0)) + 1;
    // The run folder of every earlier version, so a retired one is freed.
    const artifacts = Object.fromEntries((await Promise.all(versions.filter(version => version?.jobId)
      .map(async version => [version.jobId, await artifactOf(version.jobId)]))).filter(([, artifact]) => artifact));
    // Reading earlier versions' artifacts and binding take time: check the
    // stop signal and the sources again right before the change, and the
    // actor refuses if any source chat was deleted in between.
    signal.throwIfAborted();
    const sourceChatIds = sourceChatIdsOf(examples);
    const archiveSources = examples.filter(example => example.archived).map(example => ({ id: example.id, chatId: example.chatId, editConsent: example.editConsent ?? null }));
    const at = now();
    const version = { number, jobId: job.id, status: 'kept', binding, createdAt: at, exampleCount: examples.length, heldOut: split.heldOut,
      score: { right: decision.candidate, previousRight: decision.current, total: decision.total, method: decision.method,
        ...(decision.fixed ? { fixed: decision.fixed } : {}), ...(judgeCounts ? { judge: judgeCounts } : {}) },
      ...(judged ? { judge: judged } : {}), previousNumber: startVersion,
      sources: sourceCounts(examples),
      ...(sharing && examples.some(example => crossModelExample(records, model, example)) ? { crossModelConsent: sharing } : {}),
      sizeBytes: Number.isFinite(result.adapterBytes) ? result.adapterBytes : null, base: binding.base?.repository || null };
    const promote = async () => {
      signal.throwIfAborted();
      const snapshot = await deps.read();
      if (await sourcesGone(snapshot)) return { conflict: 'sources' };
      if (!sameBaseline(snapshot)) return { conflict: 'baseline' };
      signal.throwIfAborted();
      return deps.change(modelId, { action: 'promote', startVersion, version, artifacts, sourceChatIds, archiveSources,
        // Kept exchanges of compacted chats are guarded with the archive itself.
        memoryGuard: memorySourceGuard(snapshot, liveSourceIds(examples), guardKeysFor(examples)),
        attempt: { at, jobId: job.id, outcome: 'promoted', reason: decision.reason, ...scores, exampleCount: examples.length, exampleIds, version: number },
        notice: { number, previousNumber: startVersion, at, right: decision.candidate, previousRight: decision.current, total: decision.total,
          method: decision.method, sources: version.sources, ...(judgeCounts?.available ? { judge: { wins: judgeCounts.wins, losses: judgeCounts.losses, ties: judgeCounts.ties, judged: judgeCounts.judged } } : {}) } });
    };
    const answer = await (deps.commit ? deps.commit(promote, signal) : promote());
    recorded = true;
    if (answer?.conflict === 'sources') return await discard(scores);
    if (answer?.conflict) {
      await record({ outcome: 'kept-current', reason: 'You changed versions while it ran.', exampleCount: examples.length, exampleIds, ...scores }, true);
      return { modelId, promoted: false, reason: 'You changed versions while it ran.' };
    }
    return { modelId, promoted: true, version: number, ...scores, retired: answer?.retired ?? [] };
  } catch (error) {
    if (!recorded) {
      const stopped = signal.aborted;
      try {
        await record({ outcome: stopped ? 'stopped' : 'failed', exampleCount: examples.length,
          reason: stopped ? 'Stopped for your work. It will try again later.' : 'The run did not finish: ' + String(error?.message ?? error).slice(0, 200) }, !stopped);
      } catch (saveError) { console.error('Improvement attempt:', saveError.message); }
    }
    throw error;
  }
}

/**
 * Free what the journal lists (discarded candidates and old versions),
 * outside any job. Each result is recorded once, so a crash or a refusal (the
 * files are still in use) is retried on the next pass and never repeated.
 */
export async function processReleases(modelId, deps) {
  const record = improvementRecord(await deps.read(), modelId);
  const done = record.release?.done || {};
  const pending = [...new Map(list(record.release?.items).filter(item => item?.artifactId && !done[item.artifactId]).map(item => [item.artifactId, item])).values()];
  if (!pending.length) return { freedBytes: 0, released: [] };
  const released = [];
  for (const item of pending) {
    let result;
    try { result = await deps.release(item.artifactId); }
    catch (error) {
      if (!/unavailable for this account/.test(error.message)) throw error;
      // Nothing of this account is there any more (never written, or gone).
      result = { released: true, deleted: false, reclaimedBytes: 0, retainedBy: [] };
    }
    if (!result.released) continue;
    released.push({ ...item, reclaimedBytes: result.reclaimedBytes || 0, deleted: Boolean(result.deleted), at: (deps.now ?? Date.now)() });
  }
  if (released.length) await deps.change(modelId, { action: 'released', released: released.map(({ artifactId, reclaimedBytes, deleted, at }) => ({ artifactId, reclaimedBytes, deleted, at })) });
  return { freedBytes: released.reduce((sum, item) => sum + item.reclaimedBytes, 0), released };
}

// ── Changes the person makes ────────────────────────────────────────────────
export async function saveImprovementSettings(input, deps) {
  const next = checkedSettings(input, settingsOf(await deps.read()));
  await deps.save('improvementSettings', next);
  return next;
}

// This model route can only dismiss its own suggestion. The account opt-in
// always stays in Settings, where the account scope and conditions are shown.
export async function answerOffer(modelId, input, deps) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1 || input.answer !== 'not-now')
    throw fail('Choose Not now here. Turn on background improvement in account Settings.');
  const at = (deps.now ?? Date.now)();
  return deps.change(modelId, { action: 'offer', answer: 'not-now', at });
}

export function publicImprovementSettings(settings) {
  const { scheduleConsent, editConsent, ...preferences } = settings;
  return { ...preferences, scheduleEnabled: Boolean(scheduleConsent), includeEdits: Boolean(editConsent) };
}

export function checkedSettings(input, current) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length ||
      Object.keys(input).some(key => !['paused', 'scheduleEnabled', 'includeEdits', 'onlyOnPower', 'onlyWhenIdle', 'runWhenPowerUnknown', 'keepVersions'].includes(key)))
    throw fail('Choose an improvement setting.');
  const next = { ...current };
  for (const key of ['paused', 'scheduleEnabled', 'onlyOnPower', 'onlyWhenIdle', 'runWhenPowerUnknown']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') throw fail('Choose on or off.');
    if (key !== 'paused' && key !== 'scheduleEnabled') next[key] = input[key];
  }
  if (input.scheduleEnabled !== undefined && input.paused !== undefined) throw fail('Choose one background improvement setting.');
  if (input.includeEdits !== undefined && typeof input.includeEdits !== 'boolean') throw fail('Choose on or off.');
  if (input.includeEdits !== undefined && (input.scheduleEnabled !== undefined || input.paused !== undefined))
    throw fail('Choose one background improvement setting.');
  if (input.scheduleEnabled === true) {
    next.scheduleConsent ??= randomUUID();
    next.paused = false;
  } else if (input.scheduleEnabled === false || input.paused === true) {
    delete next.scheduleConsent;
    delete next.editConsent;
    next.paused = true;
  }
  if (input.includeEdits === true) {
    if (!next.scheduleConsent) throw fail('Turn on background improvement first.');
    next.editConsent ??= randomUUID();
  } else if (input.includeEdits === false) delete next.editConsent;
  if (input.keepVersions !== undefined) {
    if (!Number.isInteger(input.keepVersions) || input.keepVersions < 1 || input.keepVersions > 5) throw fail('Keep 1 to 5 earlier versions.');
    next.keepVersions = input.keepVersions;
  }
  return next;
}
/**
 * Go back (or forward) to a kept version. The original weights are v1. A
 * run in progress for this model is stopped first, so it never compares
 * against the version you left.
 */
export async function useVersion(modelId, number, deps) {
  if (!Number.isInteger(number) || number < 1) throw fail('Version not found.', 404);
  const record = improvementRecord(await deps.read(), modelId);
  if (record.current === number) return record;
  if (number !== 1) {
    const version = list(record.versions).find(item => item.number === number);
    if (!version || version.status !== 'kept' || !version.binding) throw fail('That version is no longer on this Mac.', 404);
    await deps.verify?.(version.binding);
  }
  await deps.stopBackground?.(job => job.kind === 'model-improve' && job.payload?.modelRecordId === modelId, 'You chose another version.');
  try {
    return (await deps.change(modelId, { action: 'use', number, at: (deps.now ?? Date.now)() })).record;
  } catch (error) {
    if (/no longer on this Mac|not found/i.test(error.message)) throw fail(error.message, 404);
    throw error;
  }
}

/**
 * The binding a chat of this model uses now: the current improved version's
 * adapter on the chat's own base, or null for the original weights. The
 * chat's stored binding never changes, so its model membership stays put.
 */
const bindingIdentity = binding => JSON.stringify([binding?.fingerprint, binding?.base?.fingerprint, binding?.adapter?.path, binding?.harness]);

export function activeBinding(records, modelId, original) {
  const record = records?.[recordKey(modelId)];
  if (!record || record.current === 1) return null;
  const version = list(record.versions).find(item => item?.number === record.current && item.status === 'kept');
  if (version?.crossModelConsent && version.crossModelConsent !== crossModelConsent(records)) return null;
  const binding = version?.binding;
  if (!binding?.adapter?.path || !original?.base?.fingerprint || binding.base?.fingerprint !== original.base.fingerprint ||
      JSON.stringify(binding.harness) !== JSON.stringify(original.harness))
    throw Error('The active model version cannot be verified against its original setup. Review it in Models.');
  return { binding, number: version.number, ...(version.crossModelConsent ? { crossModelConsent: version.crossModelConsent } : {}) };
}

export function improvedBinding(records, modelId, task) {
  if (!uuid.test(String(modelId)) || task?.recipeKind !== 'general' || task.model?.runtime !== 'mlx') return null;
  return activeBinding(records, modelId, task.prepared?.binding);
}

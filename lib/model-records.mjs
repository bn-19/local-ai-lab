// Model records (redesign phase 3).
//
// A model is made for one job and holds many chats. Records live in the
// Project actor as `model:<uuid>`; there is no other datastore. Work saved
// before this phase is back-filled on read, with stable ids, from the same
// sources the web sidebar used to derive models from:
//   - a saved reusable tool (a task with toolResult)            → kind 'tool'
//   - a saved monthly CSV report (trendTool:)                   → kind 'report'
//   - a personal profile (profile:) and the chats bound to it   → kind 'profile'
//   - chats that share one exact tuned adapter binding          → kind 'chat'
// A stored record with the same id overlays the derived one (rename, save,
// deletion). Chats join a stored model through its chatIds (Make a model for
// this) or the modelId they were created with (New chat in this model).
//
// Deleting a model frees its own tuned weights and run files through the
// existing storage release (personal-storage releaseStorage). Anything another
// chat or model still uses is kept and reported. Deleting chats is a separate
// choice; kept chats are marked as no longer having a model.
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { canNameChat, hasSavedNamedBase, namedChatBase, namedChatRecipe } from '../web/src/named-chat.js';

const MODEL = 'model:';
export const MODEL_KINDS = ['chat', 'tool', 'report', 'profile'];
export const IDLE_REMINDER_MS = 7 * 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const active = job => ['queued', 'running'].includes(job?.status);
const stamp = value => Number.isFinite(value) ? value : 0;
const text = (value, fallback = '') => typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim() : fallback;
const fail = (message, status = 400) => Object.assign(Error(message), { status });

/** A stable uuid for a back-filled model, derived from its source key. */
export function stableModelId(key) {
  const h = createHash('sha256').update('local-lab-model\0' + key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${(8 | (parseInt(h[16], 16) & 3)).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export const validModelId = id => typeof id === 'string' && uuid.test(id);

// The same derivation as web/src/models-index.js modelKeyFor.
export function derivedKeyFor(task) {
  if (!task || typeof task !== 'object') return null;
  const profile = task.personalProfile?.id;
  if (typeof profile === 'string' && profile) return 'profile:' + profile;
  const adapter = task.prepared?.binding?.adapter;
  if (adapter) {
    const digest = adapter.files?.['adapters.safetensors']?.sha256 || adapter.sha256 || adapter.path;
    if (typeof digest === 'string' && digest) return 'adapter:' + digest;
  }
  return null;
}

export function cleanName(value) {
  if (typeof value !== 'string') throw fail('Name the model.');
  const name = value.replace(/\s+/g, ' ').trim();
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(value.replace(/[\t\n\r]/g, ' ')))
    throw fail('Use a model name of 1 to 60 characters.');
  return name;
}
export function cleanPurpose(value) {
  if (typeof value !== 'string' || value.length > 300) throw fail('Describe what the model is for in 300 characters or fewer.');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw fail('Describe what the model is for in plain text.');
  return value.trim();
}

function baseOf(model) {
  if (!model || typeof model !== 'object' || model.runtime === 'none' || typeof model.id !== 'string') return null;
  return { id: model.id, ...(typeof model.digest === 'string' ? { digest: model.digest } : {}), revision: typeof model.revision === 'string' ? model.revision : null, runtime: typeof model.runtime === 'string' ? model.runtime : null };
}
const lastTurnAt = task => Math.max(stamp(task?.createdAt), ...(task?.turns || []).map(turn => stamp(turn?.at)));
const chatTitle = task => text(task?.request, '') || text(task?.turns?.[0]?.request, 'New chat');

/**
 * Every model in an account snapshot, back-filled and merged with stored
 * records. Pure: no storage scan, no writes.
 * @returns {{models: object[], byId: Map<string, object>, chatModel: Map<string, string>}}
 *   models excludes deleted ones; byId includes them (for idempotent deletes).
 */
export function deriveModels(records = {}, { root = path.resolve('.local-lab'), artifactsOf = null } = {}) {
  const entries = Object.entries(records || {});
  // One pass builds every index, so a read stays linear in the number of
  // records (it runs on every /api/state poll).
  const tasks = new Map(), conversations = [], jobsByTask = new Map(), jobsByProfile = new Map(), runRecords = new Map(),
    trendRunsByTool = new Map(), stored = new Map(), improveJobs = new Map();
  const push = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value); };
  for (const [key, value] of entries) {
    if (!value || typeof value !== 'object') continue;
    if (key.startsWith('task:')) {
      tasks.set(value.id, value);
      if (value.kind === 'conversation') conversations.push(value);
      if (value.kind === 'trend') for (const toolId of new Set([value.trendResult?.reusedToolId, value.trendReuse?.toolId]))
        if (toolId) push(trendRunsByTool, toolId, Math.max(stamp(value.trendResult?.completedAt), stamp(value.createdAt)));
    } else if (key.startsWith('job:')) {
      if (value.taskId) push(jobsByTask, value.taskId, [key, value]);
      if (value.payload?.profileId) push(jobsByProfile, value.payload.profileId, key);
      if (value.kind === 'model-improve' && validModelId(value.payload?.modelRecordId)) push(improveJobs, value.payload.modelRecordId, key);
    } else if (key.startsWith('trainingRun:') || key.startsWith('fineTune:')) push(runRecords, key.slice(key.indexOf(':') + 1), key);
    else if (key.startsWith('selectedAdapter:') && typeof value.jobId === 'string') push(runRecords, value.jobId, key);
    else if (key.startsWith(MODEL) && validModelId(key.slice(MODEL.length)) && value.id === key.slice(MODEL.length)) stored.set(value.id, value);
  }
  const candidates = new Map();
  const add = model => { candidates.set(model.id, { chatIds: [], sources: new Set(), ...model }); return candidates.get(model.id); };
  const jobsFor = id => jobsByTask.get(id) || [];

  for (const task of tasks.values()) {
    const tool = task?.toolResult;
    if (!tool || typeof tool !== 'object') continue;
    const key = 'tool:' + task.id;
    const model = add({ id: stableModelId(key), key, kind: 'tool', status: 'saved',
      name: tool.recipeKind === 'email' ? 'Email replies' : text(tool.name, 'Sales reporting'),
      purpose: text(tool.request ?? task.request), baseModel: baseOf(tool.binding?.base) || baseOf(task.model),
      createdAt: stamp(tool.createdAt) || stamp(task.createdAt),
      lastUsedAt: Math.max(stamp(task.completedAt), stamp(tool.createdAt), stamp(task.createdAt),
        ...jobsFor(task.id).map(([, job]) => Math.max(stamp(job.finishedAt), stamp(job.createdAt)))) });
    model.sources.add('task:' + task.id);
    if (records['tool:' + task.id]) model.sources.add('tool:' + task.id);
    for (const [jobKey] of jobsFor(task.id)) model.sources.add(jobKey);
  }
  for (const [recordKey, tool] of entries) {
    if (!recordKey.startsWith('trendTool:') || !tool?.id) continue;
    const key = 'report:' + tool.id;
    const runs = trendRunsByTool.get(tool.id) || [];
    const model = add({ id: stableModelId(key), key, kind: 'report', status: 'saved', name: text(tool.title, 'Monthly report'),
      purpose: tool.rangeMode === 'file' ? 'Monthly totals, dates from each CSV' : 'Monthly totals for a saved date range',
      baseModel: null, createdAt: stamp(tool.createdAt), lastUsedAt: Math.max(stamp(tool.createdAt), stamp(tool.lastUsedAt), ...runs) });
    model.sources.add(recordKey);
  }
  for (const [recordKey, profile] of entries) {
    if (!recordKey.startsWith('profile:') || !profile?.id) continue;
    const key = 'profile:' + profile.id;
    const model = add({ id: stableModelId(key), key, kind: 'profile', status: 'saved', name: text(profile.name, 'Personal model'),
      purpose: '', profileId: profile.id, baseModel: baseOf(profile.binding?.base) || null,
      createdAt: stamp(profile.createdAt), lastUsedAt: stamp(profile.updatedAt ?? profile.createdAt) });
    model.sources.add(recordKey);
    for (const jobKey of jobsByProfile.get(profile.id) || []) model.sources.add(jobKey);
  }

  // Chat membership: an explicit live model first, then a model that is being
  // deleted (its journal holds the chats until the deletion finishes), then
  // "no model" for chats whose model was deleted, then the derived profile or
  // tuned-adapter group.
  const live = id => {
    const record = stored.get(id);
    return record && !['deleted', 'deleting'].includes(record.status) ? record : null;
  };
  const claimed = new Map();
  for (const record of stored.values()) {
    if (!live(record.id)) continue;
    for (const chatId of Array.isArray(record.chatIds) ? record.chatIds : [])
      if (tasks.get(chatId)?.kind === 'conversation' && !claimed.has(chatId)) claimed.set(chatId, record.id);
  }
  for (const task of conversations)
    if (validModelId(task.modelId) && live(task.modelId) && !claimed.has(task.id)) claimed.set(task.id, task.modelId);
  for (const record of stored.values()) {
    if (record.status !== 'deleting') continue;
    for (const chatId of Array.isArray(record.deletion?.chatIds) ? record.deletion.chatIds : [])
      if (tasks.get(chatId)?.kind === 'conversation' && !claimed.has(chatId)) claimed.set(chatId, record.id);
  }
  const chatModel = new Map(), chatsByModel = new Map();
  for (const task of [...conversations].sort((a, b) => stamp(a.createdAt) - stamp(b.createdAt) || String(a.id).localeCompare(String(b.id)))) {
    let id = claimed.get(task.id);
    if (!id && !task.formerModel) {
      const key = derivedKeyFor(task);
      // A deleted (or deleting) derived model never takes chats back.
      if (key && (!stored.has(stableModelId(key)) || live(stableModelId(key)))) {
        id = stableModelId(key);
        if (!candidates.has(id)) add(key.startsWith('profile:')
          ? { id, key, kind: 'profile', status: 'saved', name: text(task.personalProfile?.name, 'Personal model'), purpose: '',
            profileId: task.personalProfile?.id, baseModel: baseOf(task.model), createdAt: stamp(task.createdAt), lastUsedAt: 0 }
          : { id, key, kind: 'chat', status: 'in-use', name: chatTitle(task).slice(0, 60), purpose: 'Tuned with your examples',
            baseModel: baseOf(task.model), createdAt: stamp(task.createdAt), lastUsedAt: 0 });
      }
    }
    if (id) { chatModel.set(task.id, id); push(chatsByModel, id, task); }
  }

  const byId = new Map();
  const ids = new Set([...candidates.keys(), ...stored.keys()]);
  for (const id of ids) {
    const derived = candidates.get(id), record = stored.get(id);
    if (!derived && !record) continue;
    const base = derived || { id, key: null, kind: MODEL_KINDS.includes(record.kind) ? record.kind : 'chat', sources: new Set(), chatIds: [],
      name: text(record.name, 'Model'), purpose: '', baseModel: baseOf(record.baseModel), createdAt: stamp(record.createdAt), lastUsedAt: 0, status: 'in-use' };
    const model = { ...base, sources: new Set(base.sources) };
    if (record) {
      for (const field of ['name', 'purpose', 'status', 'recipeKind', 'formerChatIds', 'deletion', 'deletedAt', 'savedAt', 'createdFromChat']) if (record[field] !== undefined) model[field] = record[field];
      if (record.baseModel && !model.baseModel) model.baseModel = baseOf(record.baseModel);
      model.lastUsedAt = Math.max(stamp(model.lastUsedAt), stamp(record.lastUsedAt));
      model.createdAt = stamp(record.createdAt) || model.createdAt;
      model.stored = true;
    }
    const chats = chatsByModel.get(id) || [];
    model.chatIds = chats.sort((a, b) => lastTurnAt(b) - lastTurnAt(a) || String(a.id).localeCompare(String(b.id))).map(task => task.id);
    model.chats = chats.map(task => ({ id: task.id, title: chatTitle(task), at: lastTurnAt(task), recipeKind: task.recipeKind ?? null }));
    // Background improvement: its record (kept versions) and its runs are the model's own.
    if (records['improvement:' + id]) model.sources.add('improvement:' + id);
    for (const jobKey of improveJobs.get(id) || []) model.sources.add(jobKey);
    for (const task of chats) {
      model.sources.add('task:' + task.id);
      for (const [jobKey] of jobsFor(task.id)) model.sources.add(jobKey);
      if (!model.baseModel || (model.baseModel.runtime === 'ollama' && !model.baseModel.digest &&
          model.baseModel.id === task.model?.id)) model.baseModel = baseOf(task.model);
      if (!model.recipeKind && task.recipeKind) model.recipeKind = task.recipeKind;
    }
    // A tuning run's own records (trainingRun:, fineTune:, selectedAdapter:)
    // belong to the model that ran it, found through its jobs and through the
    // run folders its bindings name, so its adapter counts as its own.
    const runs = new Set();
    for (const key of model.sources) {
      if (key.startsWith('job:')) runs.add(key.slice(4));
      for (const binding of bindingsOf(key, records[key])) { const run = runOf(binding?.adapter?.path, root); if (run) runs.add(run); }
    }
    for (const run of runs) for (const key of runRecords.get(run) || []) model.sources.add(key);
    model.lastUsedAt = Math.max(stamp(model.lastUsedAt), ...chats.map(lastTurnAt)) || null;
    // Its own tuned weights and run files, by storage artifact id.
    const artifacts = new Map();
    for (const key of model.sources) for (const item of (artifactsOf || defaultArtifacts(root))(key, records[key], records))
      artifacts.set(item.artifactId, item);
    model.artifactIds = [...artifacts.keys()].sort();
    model.adapters = [...artifacts.values()].filter(item => item.kind === 'adapter').map(item => item.artifactId).sort();
    if (model.kind === 'chat') model.chatSetupSupported = namedChatBase(model.baseModel) && namedChatRecipe(model.recipeKind) &&
      (!record || hasSavedNamedBase(record.baseModel));
    byId.set(id, model);
  }
  const models = [...byId.values()].filter(model => model.status !== 'deleted')
    .sort((a, b) => stamp(b.lastUsedAt) - stamp(a.lastUsedAt) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { models, byId, chatModel };
}

function bindingsOf(key, value) {
  if (!value || typeof value !== 'object') return [];
  if (key.startsWith('task:')) return [value.binding, value.prepared?.binding, value.toolResult?.binding];
  if (key.startsWith('tool:')) return [value.binding];
  if (key.startsWith('profile:')) return [value.binding, ...(Array.isArray(value.versions) ? value.versions.map(version => version?.binding) : [])];
  if (key.startsWith('improvement:')) return Array.isArray(value.versions) ? value.versions.map(version => version?.binding) : [];
  return [];
}
// The run folder under <root>/finetune that an adapter path names, or null.
function runOf(adapterPath, root) {
  if (typeof adapterPath !== 'string' || !adapterPath) return null;
  const relative = path.relative(path.join(root, 'finetune'), path.resolve(adapterPath));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  const run = relative.split(path.sep)[0];
  return run && run !== 'model.json' ? run : null;
}

let storageModule = null;
function defaultArtifacts(root) {
  if (!storageModule) throw Error('Storage helpers are not loaded.');
  return (key, value, records) => storageModule.recordArtifacts(key, value, records, root);
}
async function loadStorage() { storageModule ??= await import('./personal-storage.mjs'); return storageModule; }

/** The public shape of one model (no internal source keys). */
export function publicModel(model, { sizes = null, now = Date.now() } = {}) {
  const status = model.status === 'saved' ? 'saved' : model.status === 'deleting' ? 'deleting' : model.status === 'deleted' ? 'deleted' : 'in-use';
  return {
    id: model.id, name: model.name, purpose: model.purpose || '', kind: model.kind,
    baseModel: model.baseModel ? { ...model.baseModel, ...(sizes?.base ? sizes.base : {}) } : null,
    adapters: model.adapters, status, createdAt: model.createdAt || null, lastUsedAt: model.lastUsedAt || null,
    chatIds: model.chatIds, chats: model.chats, recipeKind: model.recipeKind ?? null,
    ...(model.kind === 'chat' ? { chatSetupSupported: model.chatSetupSupported } : {}),
    ...(model.profileId ? { profileId: model.profileId } : {}),
    ...(model.key?.startsWith('tool:') ? { open: { type: 'task', id: model.key.slice(5) } } : model.key?.startsWith('report:') ? { open: { type: 'trend', id: model.key.slice(7) } } : {}),
    source: model.key ? 'derived' : 'stored',
    ...(sizes ? { sizeBytes: sizes.own, sharedBytes: sizes.shared } : {}),
    unsaved: status === 'in-use',
    idle: status === 'in-use' && Boolean(model.lastUsedAt) && now - model.lastUsedAt >= IDLE_REMINDER_MS,
    ...(model.status === 'deleting' ? { deletion: { pending: true, deleteChats: Boolean(model.deletion?.deleteChats),
      chatsDone: Array.isArray(model.deletion?.chatsDone) ? model.deletion.chatsDone.length : 0,
      chatCount: Array.isArray(model.deletion?.chatIds) ? model.deletion.chatIds.length : 0,
      // The interrupted run planned to free a base model, so it may already be gone.
      baseMayBeFreed: Array.isArray(model.deletion?.release) && model.deletion.release.some(item => typeof item?.artifactId === 'string' && !item.artifactId.startsWith('adapter:')) } } : {}),
  };
}

// Which of a model's artifacts are its own (freed on delete) and which are
// kept, with the reason. An artifact is the model's own only when every
// record that refers to it belongs to the model. A base model is kept when
// the model's chats are kept, so they can continue.
function deletionPlan(records, model, deleteChats, inventory, artifactsOf) {
  const users = new Map();
  for (const [key, value] of Object.entries(records)) {
    if (key.startsWith('storageRef:') || key.startsWith(MODEL)) continue;
    for (const item of artifactsOf(key, value, records)) {
      if (!users.has(item.artifactId)) users.set(item.artifactId, new Set());
      users.get(item.artifactId).add(key);
    }
  }
  const byId = new Map((inventory?.artifacts || []).map(item => [item.artifactId, item]));
  const release = [], kept = [];
  for (const artifactId of model.artifactIds) {
    const info = byId.get(artifactId);
    const descriptor = { artifactId, kind: info?.kind || (artifactId.startsWith('adapter:') ? 'adapter' : 'base-model'), name: info?.name || 'Model files', bytes: info?.bytes ?? 0 };
    const others = [...(users.get(artifactId) || [])].filter(key => !model.sources.has(key));
    const base = !artifactId.startsWith('adapter:');
    if (others.length) kept.push({ ...descriptor, reason: 'shared', detail: base ? 'Shared base model, used by other chats or models' : `Also used by ${others.length} other ${others.length === 1 ? 'item' : 'items'}` });
    else if (info && info.otherOwnerCount > 0) kept.push({ ...descriptor, reason: 'shared', detail: 'Used by another account on this Mac' });
    else if (base && !deleteChats) kept.push({ ...descriptor, reason: 'kept-chats', detail: 'Kept so the chats you keep can continue' });
    else release.push(descriptor);
  }
  // Adapters before their base model: releaseStorage refuses a base that an
  // adapter still depends on.
  release.sort((a, b) => Number(!a.artifactId.startsWith('adapter:')) - Number(!b.artifactId.startsWith('adapter:')) || a.artifactId.localeCompare(b.artifactId));
  // An item to release has no user outside the model, so a tool or selected
  // adapter that pins it is the model's own and is cleared by the deletion.
  const estimate = item => {
    const info = byId.get(item.artifactId);
    if (!info) return 0;
    const reasons = (info.protectedBy || []).filter(reason => !['dependent-tool', 'dependent-adapter'].includes(reason));
    if (reasons.length) return 0;
    return info.protectedBy?.length ? info.bytes : info.reclaimableBytes ?? info.bytes ?? 0;
  };
  for (const item of release) item.estimatedBytes = estimate(item);
  const blocked = release.flatMap(item => (byId.get(item.artifactId)?.protectedBy || []).filter(reason => ['active-job', 'unattributed-active-work'].includes(reason)));
  return { release, kept, freedBytes: release.reduce((sum, item) => sum + item.estimatedBytes, 0), blocked: [...new Set(blocked)] };
}

// The plan a deletion that already started will finish with. The journal's
// confirmed plan is re-checked against the records as they are now: what is
// already freed stays freed, anything that has gained another user since (a
// chat moved to another model, a new tool) moves to kept, and nothing is
// added beyond what the person confirmed.
function resumePlan(records, model, journal, deleteChats, inventory, artifactsOf) {
  const fresh = deletionPlan(records, model, deleteChats, inventory, artifactsOf);
  const freshRelease = new Map(fresh.release.map(item => [item.artifactId, item]));
  const freshKept = new Map(fresh.kept.map(item => [item.artifactId, item]));
  const release = [], kept = [...(journal.kept || [])];
  for (const item of journal.release || []) {
    if (journal.released?.[item.artifactId]?.released === true) release.push({ ...item, estimatedBytes: journal.released[item.artifactId].reclaimedBytes || 0 });
    else if (freshRelease.has(item.artifactId)) release.push({ ...item, estimatedBytes: freshRelease.get(item.artifactId).estimatedBytes });
    else kept.push(freshKept.get(item.artifactId) || { ...item, reason: 'shared', detail: 'Now used by another chat or model' });
  }
  const pending = new Set(release.filter(item => journal.released?.[item.artifactId]?.released !== true).map(item => item.artifactId));
  const byId = new Map((inventory?.artifacts || []).map(item => [item.artifactId, item]));
  const blocked = [...pending].flatMap(artifactId => (byId.get(artifactId)?.protectedBy || []).filter(reason => ['active-job', 'unattributed-active-work'].includes(reason)));
  const unique = [...new Map(kept.map(item => [item.artifactId, item])).values()];
  return { release, kept: unique, freedBytes: release.reduce((sum, item) => sum + (item.estimatedBytes || 0), 0), blocked: [...new Set(blocked)] };
}

// Another live model now holds this chat (it was moved while a deletion was
// interrupted), so the deletion must leave it alone.
function claimedElsewhere(records, chatId, selfId) {
  for (const [key, value] of Object.entries(records)) {
    if (!key.startsWith(MODEL) || !value || value.id === selfId || ['deleted', 'deleting'].includes(value.status)) continue;
    if (Array.isArray(value.chatIds) && value.chatIds.includes(chatId)) return true;
  }
  const modelId = records['task:' + chatId]?.modelId;
  if (!validModelId(modelId) || modelId === selfId) return false;
  const owner = records[MODEL + modelId];
  return Boolean(owner && !['deleted', 'deleting'].includes(owner.status));
}

// The choice a resumed deletion runs with. Keeping chats always wins: a
// person who now wants their chats kept is never overruled by an earlier
// "delete chats too". Asking to delete chats that an earlier choice keeps is
// refused, because some of them may already be marked as kept.
function resumeChoice(journal, requested) {
  if (requested === undefined) return Boolean(journal.deleteChats);
  if (requested === false) return false;
  if (!journal.deleteChats) throw fail('This model is already being deleted with its chats kept. Finish that first, then delete the chats you no longer want.', 409);
  return true;
}

function activeJobsFor(records, model, chatIds = model.chatIds) {
  const ids = new Set([...chatIds, ...(model.key?.startsWith('tool:') ? [model.key.slice(5)] : []), ...(model.key?.startsWith('report:') ? [model.key.slice(7)] : [])]);
  return Object.entries(records).filter(([key, job]) => key.startsWith('job:') && active(job) &&
    (ids.has(job.taskId) || (model.profileId && job.payload?.profileId === model.profileId) || job.payload?.modelRecordId === model.id ||
      ids.has(job.payload?.toolId) || ids.has(job.payload?.reuseToolId))).map(([, job]) => job);
}
const BACKGROUND = ['chat-summary', 'model-improve'];
// What a person reads for a job that blocks a change: never the raw kind.
const JOB_LABELS = { 'conversation-turn': 'a reply', 'chat-summary': 'a chat summary', 'model-improve': 'background improvement',
  'chat-setup': 'model setup', 'model-check': 'a model check', 'draft-examples': 'drafting examples', 'profile-adapt': 'profile learning', 'tool-build': 'a tool build',
  'tool-run': 'a tool run', 'tool-calculate': 'a calculation', 'trend-plan': 'a report', 'trend-calculate': 'a report', install: 'a download' };
export const jobLabel = job => typeof job?.stage === 'string' && /\s/.test(job.stage.trim()) && !/^Queued locally$/.test(job.stage)
  ? '“' + job.stage.trim().slice(0, 80) + '”' : JOB_LABELS[job?.kind] || 'work on this Mac';

/**
 * The model API over injected dependencies, so tests can run it against the
 * real Project actor and a temporary storage root.
 */
export function modelStore(deps = {}) {
  const root = path.resolve(deps.root ?? '.local-lab');
  const now = deps.now ?? (() => Date.now());
  async function load() {
    const storage = await loadStorage();
    const artifactsOf = (key, value, records) => storage.recordArtifacts(key, value, records, root);
    const records = await deps.state();
    return { records, artifactsOf, storage, ...deriveModels(records, { root, artifactsOf }) };
  }
  async function inventory(storage) {
    const context = await deps.storageContext();
    return storage.storageInventory({ ...context, root });
  }
  function find(byId, id) {
    if (!validModelId(id)) throw fail('Model not found.', 404);
    const model = byId.get(id);
    if (!model || model.status === 'deleted') throw fail('Model not found.', 404);
    return model;
  }
  function sizesFor(model, artifacts) {
    let own = 0, shared = 0, base = null;
    for (const id of model.artifactIds) {
      const item = artifacts.get(id);
      if (!item) continue;
      if (item.kind === 'adapter') own += item.bytes; else {
        shared += item.bytes;
        base ??= { artifactId: id, bytes: item.bytes, shared: item.shared || undefined };
      }
    }
    return { own, shared, base };
  }
  async function freeBytes() {
    try {
      const { statfs } = await import('node:fs/promises');
      const disk = await statfs(root);
      return disk.bavail * disk.bsize;
    } catch { return null; }
  }

  async function list() {
    const { models, storage } = await load();
    const inv = await inventory(storage);
    const artifacts = new Map(inv.artifacts.map(item => [item.artifactId, item]));
    const at = now();
    const shown = models.map(model => publicModel(model, { sizes: sizesFor(model, artifacts), now: at }));
    const idle = shown.filter(model => model.idle);
    return {
      models: shown,
      storage: { usedBytes: inv.deviceBytes, ownerBytes: inv.ownerBytes, reclaimableBytes: inv.reclaimableBytes, freeBytes: await freeBytes() },
      unsavedReminder: { count: idle.length, bytes: idle.reduce((sum, model) => sum + (model.sizeBytes || 0), 0), ids: idle.map(model => model.id), idleDays: IDLE_REMINDER_MS / 86400000 },
    };
  }
  async function get(id) {
    const { records, byId, storage, artifactsOf } = await load();
    const model = find(byId, id);
    const inv = await inventory(storage);
    const artifacts = new Map(inv.artifacts.map(item => [item.artifactId, item]));
    const shape = plan => ({ freedBytes: plan.freedBytes, released: plan.release, kept: plan.kept, blockedBy: plan.blocked });
    const shown = publicModel(model, { sizes: sizesFor(model, artifacts), now: now() });
    const journal = model.status === 'deleting' ? records[MODEL + id]?.deletion : null;
    if (journal) {
      // The figures the resumed deletion will actually run with. Delete chats
      // too is offered only when that was the confirmed choice.
      const preview = { keepChats: shape(resumePlan(records, model, journal, false, inv, artifactsOf)) };
      if (journal.deleteChats) preview.deleteChats = shape(resumePlan(records, model, journal, true, inv, artifactsOf));
      return { ...shown, deletePreview: preview };
    }
    const preview = keep => shape(deletionPlan(records, model, !keep, inv, artifactsOf));
    return { ...shown, deletePreview: { keepChats: preview(true), deleteChats: preview(false) } };
  }
  async function create(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['chatId', 'name', 'purpose'].includes(key)))
      throw fail('Choose a chat to make a model from.');
    if (!uuid.test(String(input.chatId))) throw fail('Choose a chat to make a model from.');
    const { records, chatModel, byId } = await load();
    if (records['forgottenChat:' + input.chatId]) throw fail('This chat was deleted.', 404);
    const task = records['task:' + input.chatId];
    if (task?.kind !== 'conversation') throw fail('Chat not found.', 404);
    if (!task.turns?.length || !canNameChat(task)) throw fail('Make a model from a text or email chat with a saved local model.');
    const name = input.name === undefined ? chatTitle(task).slice(0, 60) : cleanName(input.name);
    const purpose = input.purpose === undefined ? '' : cleanPurpose(input.purpose);
    const owner = chatModel.get(task.id);
    if (owner && byId.get(owner)?.status === 'deleting')
      throw fail('This chat’s model is still being deleted. Finish deleting it from Models first.', 409);
    if (owner) {
      const existing = byId.get(owner);
      // A resend of the same request returns the model it already made.
      if (existing?.stored && existing.createdFromChat === task.id && existing.name === name) return publicModel(existing, { now: now() });
      throw fail('This chat already belongs to ' + (existing?.name || 'a model') + '.', 409);
    }
    const at = now();
    const record = { id: randomUUID(), name, purpose, kind: 'chat', baseModel: baseOf(task.model), adapters: [], status: 'in-use',
      createdAt: at, lastUsedAt: Math.max(lastTurnAt(task), at), chatIds: [task.id], createdFromChat: task.id,
      ...(task.recipeKind ? { recipeKind: task.recipeKind } : {}) };
    await deps.save(MODEL + record.id, record);
    const after = await load();
    return publicModel(after.byId.get(record.id), { now: now() });
  }
  // A derived model becomes a stored overlay the first time it is changed.
  function overlay(model, changes) {
    const prior = model.stored ? model : null;
    return { id: model.id, ...(model.key ? { key: model.key } : {}), kind: model.kind, name: model.name, purpose: model.purpose || '',
      baseModel: model.baseModel, status: model.status, createdAt: model.createdAt || now(), lastUsedAt: model.lastUsedAt || null,
      // Derived membership stays derived; a stored record keeps its own chatIds.
      chatIds: prior ? [...model.chatIds] : [], ...(model.createdFromChat ? { createdFromChat: model.createdFromChat } : {}),
      ...(model.recipeKind ? { recipeKind: model.recipeKind } : {}), ...changes };
  }
  async function storedRecord(id) { return (await deps.state())[MODEL + id] || null; }
  async function update(id, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length || Object.keys(input).some(key => !['name', 'purpose'].includes(key)))
      throw fail('Change the name or what the model is for.');
    const changes = {
      ...(input.name !== undefined ? { name: cleanName(input.name) } : {}),
      ...(input.purpose !== undefined ? { purpose: cleanPurpose(input.purpose) } : {}),
    };
    const { byId } = await load();
    const model = find(byId, id);
    if (model.status === 'deleting') throw fail('This model is being deleted.', 409);
    const prior = await storedRecord(id);
    await deps.save(MODEL + id, prior ? { ...prior, ...changes } : overlay(model, changes));
    return publicModel((await load()).byId.get(id), { now: now() });
  }
  async function keep(id) {
    const { byId } = await load();
    const model = find(byId, id);
    if (model.status === 'deleting') throw fail('This model is being deleted.', 409);
    if (model.status !== 'saved') {
      const prior = await storedRecord(id);
      const changes = { status: 'saved', savedAt: now() };
      await deps.save(MODEL + id, prior ? { ...prior, ...changes } : overlay(model, changes));
    }
    return publicModel((await load()).byId.get(id), { now: now() });
  }

  /**
   * Delete a model: free its own tuned weights and run files, keep what is
   * shared, and keep or delete its chats. Safe to retry after a crash: the
   * plan and every finished step are written to the model record.
   */
  async function remove(id, input = {}, { dryRun = false } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'deleteChats') ||
        (input.deleteChats !== undefined && typeof input.deleteChats !== 'boolean'))
      throw fail('Choose whether to delete the model’s chats too.');
    if (!validModelId(id)) throw fail('Model not found.', 404);
    let { records, byId, storage, artifactsOf } = await load();
    const prior = records[MODEL + id];
    if (prior?.status === 'deleted') return { ...prior.deletion.result, alreadyDeleted: true };
    const model = find(byId, id);
    const resuming = prior?.status === 'deleting' ? prior.deletion : null;
    // Background summaries and improvement runs for this model are stopped;
    // anything else waiting or running for it must finish first.
    const chatScope = resuming ? resuming.chatIds : model.chatIds;
    if (!dryRun && activeJobsFor(records, model, chatScope).some(job => BACKGROUND.includes(job.kind)) && deps.stopBackground) {
      const scope = new Set(chatScope);
      await deps.stopBackground(job => scope.has(job.taskId) || job.payload?.modelRecordId === id, 'The model was deleted.');
      ({ records, byId, storage, artifactsOf } = await load());
    }
    const job = activeJobsFor(records, model, chatScope).find(job => !(dryRun && BACKGROUND.includes(job.kind)));
    if (job) throw fail('Wait for ' + jobLabel(job) + ' to finish or stop it before deleting this model.', 409);
    const deleteChats = resuming ? resumeChoice(resuming, input.deleteChats) : input.deleteChats === true;
    const inv = await inventory(storage);
    const plan = resuming
      ? resumePlan(records, model, resuming, deleteChats, inv, artifactsOf)
      : deletionPlan(records, model, deleteChats, inv, artifactsOf);
    if (plan.blocked.length) throw fail('This model’s files are in use by work on this Mac. Wait for it to finish, then delete again.', 409);
    const chatIds = resuming ? resuming.chatIds : model.chatIds;
    if (dryRun) return { id, dryRun: true, deleteChats, freedBytes: plan.freedBytes, released: plan.release, kept: plan.kept, chats: chatIds };
    // 1. Write the intent before anything changes on disk. A resumed deletion
    //    rewrites it with the re-checked plan and the choice it now runs with.
    const journal = resuming
      ? { ...resuming, deleteChats, release: plan.release, kept: plan.kept, estimatedBytes: plan.freedBytes, released: { ...resuming.released },
        chatsDone: [...(resuming.chatsDone || [])], chatOutcome: { ...(resuming.chatOutcome || {}) }, resumedAt: now() }
      : { deleteChats, chatIds, release: plan.release, kept: plan.kept, estimatedBytes: plan.freedBytes,
        startedAt: now(), released: {}, chatsDone: [], chatOutcome: {} };
    const base = prior || overlay(model, {});
    let record = { ...base, status: 'deleting', deletion: journal };
    await deps.save(MODEL + id, record);
    // 2. A saved tool stops being runnable, so its weights are no longer pinned by it.
    const toolKey = model.key?.startsWith('tool:') ? 'tool:' + model.key.slice(5) : null;
    if (toolKey && records[toolKey] && records[toolKey].status !== 'deleted') {
      const { binding: _binding, ...tool } = records[toolKey];
      await deps.save(toolKey, { ...tool, status: 'deleted', deletedAt: now() });
    }
    // Its own runs stop being the selected adapter for the planner, but only
    // when this delete frees that run's adapter. An adapter kept because
    // another model shares it stays selected.
    const releasing = new Set(journal.release.map(item => item.artifactId));
    for (const key of model.sources) {
      if (!key.startsWith('selectedAdapter:') || typeof records[key]?.jobId !== 'string') continue;
      const own = artifactsOf(key, records[key], records).filter(item => item.kind === 'adapter');
      if (!own.some(item => releasing.has(item.artifactId))) continue;
      await deps.save(key, { ...records[key], jobId: null, clearedAt: now() });
    }
    const reportKey = model.key?.startsWith('report:') ? 'trendTool:' + model.key.slice(7) : null;
    if (reportKey && records[reportKey] && !records[reportKey].deletedAt) await deps.save(reportKey, { ...records[reportKey], deletedAt: now() });
    if (model.profileId && records['profile:' + model.profileId] && !records['profile:' + model.profileId].deletedAt) {
      const profile = records['profile:' + model.profileId];
      await deps.save('profile:' + model.profileId, { ...profile, binding: null, activeVersion: 'original', adaptationEnabled: false, deletedAt: now() });
    }
    // 3. Release each of the model's own artifacts, recording each result.
    for (const item of journal.release) {
      if (journal.released[item.artifactId]?.released === true) continue;
      const context = await deps.storageContext();
      let result;
      try {
        result = await storage.releaseStorage({ ...context, root, artifactId: item.artifactId, persistReference: deps.save });
      } catch (error) {
        // Already gone from this account (a retry after the files were removed).
        if (!/unavailable for this account/.test(error.message)) throw error;
        result = { released: true, deleted: false, reclaimedBytes: 0, retainedBy: [] };
      }
      if (!result.released) throw fail('Model storage is still protected. Retry deletion when it is available.', 409);
      journal.released[item.artifactId] = { released: true, deleted: Boolean(result.deleted), reclaimedBytes: result.reclaimedBytes || 0, retainedBy: result.retainedBy || [] };
      record = { ...record, deletion: journal };
      await deps.save(MODEL + id, record);
    }
    // 4. Chats: deleted only when asked; otherwise kept without a model. A
    //    chat another live model now holds is left alone.
    for (const chatId of chatIds) {
      if (journal.chatsDone.includes(chatId)) continue;
      records = await deps.state();
      let outcome;
      if (claimedElsewhere(records, chatId, id)) outcome = 'skipped';
      else if (deleteChats) { await deps.forgetChat(chatId, { confirm: true }); outcome = 'deleted'; }
      else {
        const task = records['task:' + chatId];
        if (task?.kind === 'conversation') {
          const { modelId: _modelId, ...rest } = task;
          await deps.save('task:' + chatId, { ...rest, formerModel: { id, name: model.name, at: now() } });
          outcome = 'kept';
        } else outcome = records['forgottenChat:' + chatId] ? 'deleted' : 'kept';
      }
      journal.chatOutcome[chatId] = outcome;
      journal.chatsDone.push(chatId);
      record = { ...record, deletion: journal };
      await deps.save(MODEL + id, record);
    }
    // 5. Done: the record stays as a tombstone so back-fill never resurrects it.
    const released = journal.release.map(item => ({ ...item, ...journal.released[item.artifactId] }));
    const freed = released.reduce((sum, item) => sum + (item.reclaimedBytes || 0), 0);
    const kept = [...journal.kept, ...released.filter(item => !item.deleted && item.retainedBy?.length)
      .map(item => ({ artifactId: item.artifactId, kind: item.kind, name: item.name, bytes: item.bytes, reason: item.retainedBy[0], detail: 'Still in use: ' + item.retainedBy.join(', ') }))];
    // Older journals have no outcomes: their chats followed the one choice.
    const outcomeOf = chatId => journal.chatOutcome[chatId] || (journal.deleteChats ? 'deleted' : 'kept');
    const chats = { deleted: chatIds.filter(chatId => outcomeOf(chatId) === 'deleted'), kept: chatIds.filter(chatId => outcomeOf(chatId) === 'kept'),
      ...(chatIds.some(chatId => outcomeOf(chatId) === 'skipped') ? { skipped: chatIds.filter(chatId => outcomeOf(chatId) === 'skipped') } : {}) };
    const result = { id, name: model.name, deleted: true, freedBytes: freed, released: released.filter(item => item.deleted || !item.retainedBy?.length), kept, chats };
    await deps.save(MODEL + id, { ...record, status: 'deleted', deletedAt: now(), chatIds: [], formerChatIds: chatIds, deletion: { ...journal, finishedAt: now(), result } });
    return result;
  }

  /** Validate a modelId for a new chat; returns the model or throws. */
  async function forNewChat(id) {
    const { byId } = await load();
    const model = find(byId, id);
    if (model.status === 'deleting') throw fail('This model is being deleted.', 409);
    if (model.kind !== 'profile' && !model.chatSetupSupported)
      throw fail('Open a saved text or email model to start a new chat.');
    return publicModel(model, { now: now() });
  }
  return { list, get, create, update, save: keep, remove, forNewChat };
}

let defaultStore = null;
/** The store bound to the live actors and the account storage root. */
export async function models() {
  if (defaultStore) return defaultStore;
  const actors = await import('./actors.mjs');
  // Storage and chat deletion load on first use, so admission checks stay light.
  const workspace = () => import('./account-workspace.mjs');
  defaultStore = modelStore({ state: actors.state, save: actors.save,
    stopBackground: async (match, reason) => (await import('./jobs.mjs')).stopBackgroundJobs(match, reason),
    storageContext: async () => (await workspace()).storageContext(),
    forgetChat: async (id, input) => (await workspace()).forgetChat(id, input) });
  return defaultStore;
}
/** The lightweight list for /api/state (no storage scan). */
export async function modelSummaries(records) {
  const storage = await loadStorage();
  const root = path.resolve('.local-lab');
  const { models: list } = deriveModels(records, { root, artifactsOf: (key, value, all) => storage.recordArtifacts(key, value, all, root) });
  const at = Date.now();
  return list.map(model => publicModel(model, { now: at }));
}

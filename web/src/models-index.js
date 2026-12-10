// Pure derivation of the sidebar's Models and Recent chats from the
// account-scoped companion snapshot. No DOM, storage or network access.
//
// Until the companion stores model records (redesign phase 3), a "model" is
// one of the things that already holds tuned or reusable work:
// - a saved reusable tool (a task with toolResult);
// - a saved monthly CSV report (state.trendTools);
// - a personal profile (state.profiles, and chats bound to one);
// - chats that share one exact tuned adapter binding.
// Chats with none of these are quick chats. Recent lists every chat, like the
// recents of a chat app; a chat that belongs to a model carries its modelName.

const KIND_LABELS = {
  chat: 'Model',
  tool: 'Reusable tool',
  report: 'Monthly CSV report',
  profile: 'Personal model',
  tuned: 'Tuned chat model',
};
const list = value => Array.isArray(value) ? value : [];
const stamp = value => Number.isFinite(value) ? value : 0;
const text = (value, fallback) => typeof value === 'string' && value.trim() ? value.trim() : fallback;

export function modelKeyFor(task) {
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

function toolName(tool) {
  if (tool.recipeKind === 'email') return 'Email replies';
  return text(tool.name, 'Sales reporting');
}

/**
 * @param snapshot companion state ({tasks, jobs, trendTools, profiles, profileKinds})
 * @param rows chat rows from chatRows(): {id,title,status,state,search,at,modelKey}
 * @returns {{models: Array, recent: Array}} models newest first; recent holds every row in
 *   its original order, with modelKey and modelName set on rows that belong to a model.
 */
export function buildModelsIndex(snapshot = {}, rows = []) {
  const state = snapshot || {};
  // Companions with model records (features.modelLifecycle) send the list.
  if (Array.isArray(state.models)) return indexFromRecords(state.models, rows);
  const models = new Map();
  const add = model => { models.set(model.key, {chats: [], ...model}); return models.get(model.key); };
  const jobsFor = id => list(state.jobs).filter(job => job.taskId === id);
  for (const task of list(state.tasks)) {
    const tool = task?.toolResult;
    if (!tool || typeof tool !== 'object') continue;
    const used = Math.max(stamp(task.completedAt), stamp(tool.createdAt), stamp(task.createdAt),
      ...jobsFor(task.id).map(job => Math.max(stamp(job.finishedAt), stamp(job.createdAt))));
    add({key: 'tool:' + task.id, kind: 'tool', name: toolName(tool), description: text(tool.request ?? task.request, ''),
      lastUsed: used, open: {type: 'task', id: task.id}});
  }
  for (const tool of list(state.trendTools)) {
    if (!tool?.id) continue;
    const runs = list(state.tasks).filter(task => task?.kind === 'trend' && task.trendResult?.reusedToolId === tool.id)
      .map(task => Math.max(stamp(task.trendResult.completedAt), stamp(task.createdAt)));
    add({key: 'report:' + tool.id, kind: 'report', name: text(tool.title, 'Monthly report'),
      description: tool.rangeMode === 'file' ? 'Dates from each CSV' : 'Saved date range',
      lastUsed: Math.max(stamp(tool.createdAt), stamp(tool.lastUsedAt), ...runs), open: {type: 'trend', id: tool.id}});
  }
  for (const profile of list(state.profiles)) {
    if (!profile?.id) continue;
    const label = state.profileKinds?.[profile.kind]?.label;
    add({key: 'profile:' + profile.id, kind: 'profile', name: text(profile.name, 'Personal model'),
      description: label ? label + ' preferences' : '', lastUsed: stamp(profile.updatedAt ?? profile.createdAt), open: null});
  }
  const tasks = new Map(list(state.tasks).map(task => [task?.id, task]));
  const recent = [];
  // Oldest first, so a tuned group is named after the chat that started it.
  for (const row of [...rows].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))) {
    const key = row.modelKey;
    if (!key) continue;
    let model = models.get(key);
    if (!model) {
      const task = tasks.get(row.id);
      model = key.startsWith('profile:')
        ? add({key, kind: 'profile', name: text(task?.personalProfile?.name, 'Personal model'), description: '', lastUsed: 0, open: null})
        : add({key, kind: 'tuned', name: text(row.title, 'Tuned chat'), description: 'Tuned with your examples', lastUsed: 0, open: null});
    }
    model.chats.push(row);
  }
  for (const row of rows) recent.push(row.modelKey && models.has(row.modelKey) ? {...row, modelName: models.get(row.modelKey).name} : row);
  const result = [...models.values()].map(model => {
    const chats = [...model.chats].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    return {...model, kindLabel: KIND_LABELS[model.kind], chats, chatCount: chats.length,
      lastUsed: Math.max(model.lastUsed, ...chats.map(chat => chat.at)) || null};
  }).sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  return {models: result, recent};
}

const STATUS_LABELS = { saved: 'Saved', 'in-use': 'In use', deleting: 'Deleting' };
/**
 * The same index from companion model records ({id,name,purpose,kind,status,
 * chatIds,lastUsedAt,open,...}). Keys are 'model:<id>'.
 */
export function indexFromRecords(records = [], rows = []) {
  const byChat = new Map();
  const models = list(records).filter(record => record && typeof record.id === 'string' && record.status !== 'deleted').map(record => {
    const model = { key: 'model:' + record.id, id: record.id, kind: KIND_LABELS[record.kind] ? record.kind : 'chat',
      name: text(record.name, 'Model'), description: text(record.purpose, ''), status: record.status, statusLabel: STATUS_LABELS[record.status] || 'In use',
      open: record.open || null, record, chats: [] };
    for (const chatId of list(record.chatIds)) byChat.set(chatId, model);
    return model;
  });
  const recent = rows.map(row => {
    const model = byChat.get(row.id);
    if (!model) return { ...row, modelKey: null };
    model.chats.push(row);
    return { ...row, modelKey: model.key, modelName: model.name };
  });
  const result = models.map(model => {
    const chats = [...model.chats].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    return { ...model, kindLabel: KIND_LABELS[model.kind], chats, chatCount: chats.length,
      lastUsed: Math.max(stamp(model.record.lastUsedAt), ...chats.map(chat => chat.at)) || null };
  }).sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  return { models: result, recent };
}

export function matchesQuery(row, query) {
  const needle = (query || '').trim().toLocaleLowerCase();
  return !needle || String(row.search ?? row.title ?? '').toLocaleLowerCase().includes(needle);
}

// A model stays visible when its name matches (with all its chats) or when any
// of its chats match (with only those chats).
export function filterModelsIndex(index, query) {
  const needle = (query || '').trim().toLocaleLowerCase();
  if (!needle) return index;
  const models = [];
  for (const model of index.models) {
    const named = (model.name + ' ' + (model.description || '')).toLocaleLowerCase().includes(needle);
    const chats = named ? model.chats : model.chats.filter(chat => matchesQuery(chat, needle));
    if (named || chats.length) models.push({...model, chats});
  }
  return {models, recent: index.recent.filter(row => matchesQuery(row, needle))};
}

export const DATE_GROUPS = [
  {id: 'today', label: 'Today'},
  {id: 'yesterday', label: 'Yesterday'},
  {id: 'week', label: 'Previous 7 days'},
  {id: 'older', label: 'Older'},
];

// Local calendar days, so "Yesterday" follows the person's clock and DST.
export function dateGroupFor(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0) return 'older';
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  const week = new Date(today); week.setDate(today.getDate() - 7);
  if (at >= today.getTime()) return 'today';
  if (at >= yesterday.getTime()) return 'yesterday';
  if (at >= week.getTime()) return 'week';
  return 'older';
}

export function groupByDate(rows, now = Date.now()) {
  const buckets = new Map(DATE_GROUPS.map(group => [group.id, []]));
  for (const row of rows) buckets.get(dateGroupFor(row.at, now)).push(row);
  return DATE_GROUPS.map(group => ({...group, rows: buckets.get(group.id)})).filter(group => group.rows.length);
}

export function lastUsedLabel(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0) return 'Not used yet';
  const group = dateGroupFor(at, now);
  if (group === 'today') return 'Used today';
  if (group === 'yesterday') return 'Used yesterday';
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return 'Last used ' + date.toLocaleDateString(undefined, sameYear ? {month: 'short', day: 'numeric'} : {month: 'short', day: 'numeric', year: 'numeric'});
}

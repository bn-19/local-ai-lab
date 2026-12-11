import { randomUUID } from 'node:crypto';
import { state, save } from './actors.mjs';
import { accountMemoryPolicy, reserveConversation } from './personal-accounts.mjs';
import { chatModelId, chatModelIds, memoryKey, supportsMemory } from './chat-memory-scope.mjs';

export { chatModelId, chatModelIds, memoryKey, supportsMemory } from './chat-memory-scope.mjs';

export function chatRecord(records, id) {
  const task = records['task:' + id];
  if (task?.kind !== 'conversation') throw Object.assign(Error('Conversation not found.'), { status: 404 });
  return task;
}
function memoryState(records, task, policy, ids) {
  const modelId = chatModelId(task, ids);
  const scope = memoryKey(task, modelId);
  const memory = records[scope];
  const oldOptOut = modelId && records[memoryKey(task, null)]?.enabled === false;
  return {
    model: task.model.id,
    scope,
    modelId,
    enabled: memory?.enabled ?? (!oldOptOut && policy.personal),
    accountAllows: policy.allowed,
    notes: memory?.notes ?? '',
    includeEarlierChats: memory?.includeEarlierChats ?? false,
    useInChat: task.useModelMemory !== false,
  };
}
export function chatMemory(records, task, policy = accountMemoryPolicy(), ids = chatModelIds(records)) {
  return {
    ...memoryState(records, task, policy, ids),
    hasEarlierChats: Object.entries(records).some(
      ([key, record]) => key.startsWith('task:') && record.kind === 'conversation' && !record.personalChat,
    ),
    personalChat: task.personalChat === true,
    supported: supportsMemory(task),
  };
}
export function allowsChatMemory(records, task, policy = accountMemoryPolicy(), ids = chatModelIds(records)) {
  if (!supportsMemory(task) || task.useModelMemory === false) return false;
  const memory = memoryState(records, task, policy, ids);
  return memory.accountAllows && memory.enabled;
}

export function chatMemoryStamp(records, task, policy = accountMemoryPolicy(), ids = chatModelIds(records)) {
  if (!task || !supportsMemory(task) || task.useModelMemory === false) return null;
  const memory = memoryState(records, task, policy, ids);
  if (!memory.accountAllows || !memory.enabled) return null;
  return JSON.stringify([memory.scope, policy.revision, records[memory.scope]?.revision, task.prepared?.binding?.adapter?.path]);
}

export async function updateMemory(id, input) {
  const records = await state(),
    task = chatRecord(records, id);
  if (!supportsMemory(task)) throw Error('Model memory is available for text and email conversations.');
  if (typeof input.enabled !== 'boolean' || typeof input.notes !== 'string' || input.notes.length > 2000)
    throw Error('Use up to 2,000 characters for your saved model memory.');
  const { scope, includeEarlierChats } = chatMemory(records, task);
  if (input.scope !== undefined && input.scope !== scope)
    throw Error('This chat changed models. Reopen its memory settings.');
  if (input.includeEarlierChats !== undefined && typeof input.includeEarlierChats !== 'boolean')
    throw Error('Choose whether to include earlier chats.');
  const value = {
    enabled: input.enabled,
    notes: input.notes.trim(),
    includeEarlierChats: input.includeEarlierChats ?? includeEarlierChats,
    revision: randomUUID(),
  };
  await save(scope, value);
  // Memory off: this chat no longer feeds background improvement.
  if (!value.enabled) {
    const { stopImprovementForChat } = await import('./improvement-runtime.mjs');
    void stopImprovementForChat(id, 'A chat it was learning from was made private.', { wait: false }).catch(() => {});
  }
  return chatMemory({ ...records, [scope]: value }, task);
}
export function recalledNotes(records, task, savedPolicy) {
  if (!supportsMemory(task)) return '';
  const memory = savedPolicy ?? chatMemory(records, task);
  return memory.accountAllows && memory.enabled && memory.useInChat ? memory.notes : '';
}

export async function newChatWithSetup(sourceId, { useModelMemory = true } = {}) {
  if (typeof useModelMemory !== 'boolean') throw Error('Choose whether to use model memory.');
  const records = await state(),
    source = chatRecord(records, sourceId);
  if(source.personalProfile)throw Error('Use New chat and explicitly choose the personal profile.');
  const id = randomUUID();
  const modelId = chatModelIds(records).get(source.id);
  reserveConversation(id);
  const task = {
    id,
    kind: 'conversation',
    model: source.model,
    ...(source.formerModel ? { formerModel: source.formerModel } :
      modelId ? { modelId } : {}),
    status: 'ready',
    createdAt: Date.now(),
    request: '',
    turns: [],
    useModelMemory,
    personalChat: accountMemoryPolicy().personal,
  };
  for (const key of ['recipeKind', 'datasetId', 'filename', 'periods', 'sourceSHA256', 'taskPlan', 'reviewRestoredModel']) {
    if (source[key] !== undefined) task[key] = source[key];
  }
  if (source.prepared) {
    // Carry the tested model configuration, including an exact adapter, but no
    // interpreted brief, city guide, incoming email, past turns or writing guide.
    task.prepared = {};
    for (const key of [
      'version',
      'recipeId',
      'recipe',
      'binding',
      'selected',
      'evidence',
      'modelSHA256',
      'runtimeSHA256',
      'tuning',
    ]) {
      if (source.prepared[key] !== undefined) task.prepared[key] = source.prepared[key];
    }
  }
  await save('task:' + id, task);
  return task;
}

// An attached source can survive in replies, pins, summaries and follow-ups
// even when no file is sent again. Legacy chats can still carry its turn.
export function chatHasAttachmentHistory(task) {
  return task?.attachmentHistory === true || (Array.isArray(task?.turns) && task.turns.some(turn => Boolean(turn?.attachment)));
}

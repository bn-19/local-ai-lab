import { createHash, randomUUID } from 'node:crypto';
import { state, save } from './actors.mjs';
import { accountMemoryPolicy, reserveConversation } from './personal-accounts.mjs';

export function chatRecord(records, id) {
  const task = records['task:' + id];
  if (task?.kind !== 'conversation') throw Object.assign(Error('Conversation not found.'), { status: 404 });
  return task;
}
export function memoryKey(task) {
  const { id, runtime, digest, revision } = task.model;
  const adapter = task.prepared?.binding?.adapter?.files?.['adapters.safetensors']?.sha256 ?? null;
  return (
    'modelMemory:' +
    createHash('sha256')
      .update(JSON.stringify([runtime, id, digest || revision || null, adapter]))
      .digest('hex')
  );
}
export const supportsMemory = (task) => !task.personalProfile && task.model?.runtime !== 'none' && ['general', 'email'].includes(task.recipeKind);
export function chatMemory(records, task) {
  const memory = records[memoryKey(task)];
  const policy = accountMemoryPolicy();
  return {
    model: task.model.id,
    scope: memoryKey(task),
    enabled: memory?.enabled ?? policy.personal,
    accountAllows: policy.allowed,
    notes: memory?.notes ?? '',
    includeEarlierChats: memory?.includeEarlierChats ?? false,
    hasEarlierChats: Object.entries(records).some(
      ([key, record]) => key.startsWith('task:') && record.kind === 'conversation' && !record.personalChat,
    ),
    personalChat: task.personalChat === true,
    useInChat: task.useModelMemory !== false,
    supported: supportsMemory(task),
  };
}
export async function updateMemory(id, input) {
  const records = await state(),
    task = chatRecord(records, id);
  if (!supportsMemory(task)) throw Error('Model memory is available for text and email conversations.');
  if (typeof input.enabled !== 'boolean' || typeof input.notes !== 'string' || input.notes.length > 2000)
    throw Error('Use up to 2,000 characters for your saved model memory.');
  if (input.scope !== undefined && input.scope !== memoryKey(task))
    throw Error('This chat changed models. Reopen its memory settings.');
  if (input.includeEarlierChats !== undefined && typeof input.includeEarlierChats !== 'boolean')
    throw Error('Choose whether to include earlier chats.');
  const value = {
    enabled: input.enabled,
    notes: input.notes.trim(),
    includeEarlierChats: input.includeEarlierChats ?? records[memoryKey(task)]?.includeEarlierChats ?? false,
  };
  await save(memoryKey(task), value);
  // Memory off: this chat no longer feeds background improvement.
  if (!value.enabled) {
    const { stopImprovementForChat } = await import('./improvement-runtime.mjs');
    void stopImprovementForChat(id, 'A chat it was learning from was made private.', { wait: false }).catch(() => {});
  }
  return chatMemory({ ...records, [memoryKey(task)]: value }, task);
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
  reserveConversation(id);
  const task = {
    id,
    kind: 'conversation',
    model: source.model,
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

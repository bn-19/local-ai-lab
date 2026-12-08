import { hasReleasedWeights } from './personal-storage.mjs';
import { accountMemoryPolicy } from './personal-accounts.mjs';
import { historyRecall } from './history-recall.mjs';
import { chatMemory, memoryKey, recalledNotes, supportsMemory } from './chat-settings.mjs';
import { weeklyGuide } from './weekly-writing.mjs';
import { reusableWritingGuide, isEmailDraftGuide } from './writing-guides.mjs';
import { state, save } from './actors.mjs';
import { salesColumns, salesPeriods } from './quarter-sales.mjs';
import { trainingModel } from './tool-artifacts.mjs';
import {isStarterModel, latestChatSetup} from './chat-setup.mjs';
import { makeTaskPlan } from './task-plan.mjs';
import { conversationKind, missingCapability } from '../web/src/task-routing.js';
import { checkedExamples } from './task-tuning.mjs';

const recipes = new Map([
  ['general', async () => { const { generalSetup: setup, generalTurn: turn } = await import('./general-conversation.mjs'); return { setup, turn }; }],
  ['email', async () => { const { emailSetup: setup, emailTurn: turn } = await import('./email-conversation.mjs'); return { setup, turn }; }],
  ['image', async () => { const { imageSetup: setup, imageTurn: turn } = await import('./image-conversation.mjs'); return { setup, turn }; }],
  ['research', async () => { const { researchSetup: setup, researchTurn: turn } = await import('./research-conversation.mjs'); return { setup, turn }; }],
  ['trip', async () => { const { tripSetup: setup, tripTurn: turn } = await import('./trip-conversation.mjs'); return { setup, turn }; }],
]);

function recipeFor(kind) {
  const load = recipes.get(kind);
  if (!load) throw Error('This conversation type is unavailable.');
  return load();
}

export async function conversationSetup(kind, request, boundModel) {
  if (kind == null) return (await import('./sales-conversation.mjs')).salesSetup();
  return (await recipeFor(kind)).setup(request, boundModel);
}

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
export async function conversationPlan({ kind, request, taskId } = {}) {
  if (typeof request !== 'string' || !request.trim() || request.length > 6000 ||
      (kind != null && !recipes.has(kind)) || (taskId !== undefined && !uuid.test(taskId)))
    throw Error('Enter a task to check its local requirements.');
  const task = taskId ? (await state())['task:' + taskId] : null;
  if (kind === undefined) kind = task ? task.recipeKind ?? null : conversationKind(request);
  if (taskId && (!task || task.kind !== 'conversation' || (task.recipeKind ?? null) !== kind))
    throw Error('Reopen the conversation to review its setup.');
  return plannedSetup(kind, task?.request || request.trim(), task?.model);
}

async function plannedSetup(kind, request, boundModel) {
  const error = kind === 'general' && missingCapability(request);
  if (error) return { error };
  const setup = await conversationSetup(kind, request, boundModel);
  if (setup.error) return setup;
  // The older CSV setup response identifies its model with the repository name.
  const model = typeof setup.model === 'string'
    ? { id: setup.model, runtime: 'mlx', revision: trainingModel.revision } : setup.model;
  const starter = isStarterModel(model) && latestChatSetup(await state());
  const covered = starter && (['queued','running'].includes(starter.status) ||
    (starter.status === 'ready' && setup.modelCached && setup.runtimeReady));
  const selection = { ...setup, model, ...(covered ? { setupJobId:starter.id } : {}) };
  return { ...setup, ...(covered ? {setupJobId:starter.id} : {}), kind, plan: makeTaskPlan(kind, request, selection) };
}
const pending = new Map();
// Serialize admission per conversation. Replays return the existing job. A retry of a
// failed attempt uses a new turn ID and the same last successful parent.
export function queueConversation(id, input, enqueue) {
  if (
    !uuid.test(id) ||
    !input ||
    !uuid.test(input.turnId) ||
    typeof input.request !== 'string' ||
    !input.request.trim() ||
    input.request.length > 6000 ||
    typeof input.allowSetup !== 'boolean' ||
    (input.useModelMemory !== undefined && typeof input.useModelMemory !== 'boolean') ||
    (input.planKey !== undefined && (typeof input.planKey !== 'string' || !/^[0-9a-f]{64}$/.test(input.planKey))) ||
    (input.setupJobId !== undefined && (!uuid.test(input.setupJobId) || !input.planKey)) ||
    (input.mode !== undefined && !['respond', 'save-style', 'save-guide', 'fresh','tune','restore-base'].includes(input.mode)) ||
    (input.mode === 'restore-base' && input.kind !== 'general') ||
    (input.mode === 'tune' ? input.kind !== 'general' || !Array.isArray(input.examples) : input.examples !== undefined) ||
    (input.mode && input.mode !== 'respond' && !['general', 'email'].includes(input.kind)) ||
    (input.guideId !== undefined && (!uuid.test(input.guideId) || !['general','email'].includes(input.kind))) ||
    (input.mode === 'save-guide' ? typeof input.guideText !== 'string' || !input.guideText.trim() || input.guideText.length > 3000 : input.guideText !== undefined) ||
    (input.parent !== null && !uuid.test(input.parent)) ||
    (input.kind != null && !recipes.has(input.kind)) ||
    (input.kind == null ? !uuid.test(input.datasetId) : input.datasetId != null) ||
    (input.incoming !== undefined && (input.kind !== 'email' ||
      typeof input.incoming !== 'string' || input.incoming.length > 4000))
  )
    throw Error('Invalid conversation turn.');
  const previous = pending.get(id) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => admit(id, input, enqueue));
  pending.set(id, next);
  return next.finally(() => {
    if (pending.get(id) === next) pending.delete(id);
  });
}
async function admit(id, input, enqueue) {
  const examples = input.mode === 'tune' ? checkedExamples(input.examples) : undefined;
  const snapshot = await state(),
    dataset = snapshot['dataset:' + input.datasetId];
  const email = input.kind === 'email';
  const fileBased = input.kind == null;
  if (fileBased && !dataset?.columns) throw Error('Attach a sales CSV.');
  const clean = email
    ? (await import('./email-conversation.mjs')).publicEmailText
    : (value) => value.trim();
  const request = clean(input.request);
  if (!request) throw Error('Describe the reply using details that can go in the outgoing email.');
  const incoming = email ? clean(input.incoming || '') : undefined;
  let task = snapshot['task:' + id];
  if (
    task &&
    (task.kind !== 'conversation' ||
      (task.recipeKind ?? null) !== (input.kind ?? null) ||
      (fileBased && task.datasetId !== dataset.id))
  )
    throw Error('This conversation belongs to a different task or file.');
  if (email && task?.request && input.incoming !== undefined && incoming !== task.incoming)
    throw Error('The original email changed. Start a new conversation.');
  if (task && input.useModelMemory !== undefined && input.useModelMemory !== (task.useModelMemory !== false))
    throw Error('Start a new chat to change its privacy setting.');
  const jobs = Object.entries(snapshot)
    .filter(([key, j]) => key.startsWith('job:') && j.taskId === id && j.kind !== 'model-check')
    .map(([, j]) => j);
  const old = jobs.find((j) => j.payload?.turnId === input.turnId);
  if (old) {
    if (JSON.stringify(old.payload.examples) !== JSON.stringify(examples)) throw Error('This turn ID already belongs to different training examples.');
    if (old.payload.request !== request || old.payload.parent !== input.parent || (old.payload.mode || 'respond') !== (input.mode || 'respond') || (old.payload.guideId || null) !== (input.guideId || null) || (old.payload.guideText || null) !== (input.guideText?.trim() || null))
      throw Error('This turn ID already belongs to another message.');
    return old;
  }
  if (jobs.some((j) => ['queued', 'running'].includes(j.status)))
    throw Error('The previous message is still running.');
  if ((task?.turns.at(-1)?.id ?? null) !== input.parent)
    throw Error('This conversation changed. Reopen it before sending another message.');
  if (input.guideId && task && task.inheritedGuideId !== input.guideId) throw Error('Choose a guide in a new conversation.');
  const inherited = !task && input.guideId ? reusableWritingGuide(snapshot, input.guideId, input.kind) : null;
  // Planned general chats select a bounded prompt from the saved transcript.
  // Legacy and specialized recipes can still require the whole conversation.
  if (task?.turns.length >= 40 && !(task.recipeKind === 'general' && task.taskPlan))
    throw Error('This conversation has reached 40 turns. Start a new conversation.');
  if (examples && (!task?.taskPlan || !task.prepared || task.model.runtime !== 'mlx'))
    throw Error('Start a conversation with the local MLX model before tuning with examples.');
  if (input.mode === 'restore-base' && !task?.prepared?.binding?.adapter) throw Error('This conversation already uses its original model.');
  if (['save-style','save-guide'].includes(input.mode) && !task?.turns.length) throw Error('Teach your style in the conversation first.');
  if (input.mode === 'fresh' && !task?.writingStyle && !inherited) throw Error('Save a writing style first.');
  if (fileBased) salesColumns(dataset);
  let setup;
  if (!task?.prepared || task.reviewRestoredModel || input.kind === 'image' || hasReleasedWeights(snapshot,task) || (task.taskPlan && task.status === 'failed')) {
    setup = input.planKey || task?.taskPlan || task?.reviewRestoredModel
      ? await plannedSetup(input.kind ?? null, task?.request || input.request.trim(), task?.model)
      : await conversationSetup(input.kind);
    if (setup.error) throw Error(setup.error);
    if (input.planKey && setup.plan.key !== input.planKey)
      throw Error('Local setup changed. Review the current model and download again.');
    if (!fileBased && task && task.model.id !== setup.model.id)
      throw Error('Your selected model is unavailable. Start a new conversation to choose again.');
    if (input.setupJobId && input.setupJobId !== setup.setupJobId)
      throw Error('Local setup changed. Review the current model and download again.');
    if ((!setup.modelCached || !setup.runtimeReady) && !input.allowSetup && !input.setupJobId)
      throw Error('Approve the local download before starting.');
  }
  if (!task) {
    task = {
      id,
      kind: 'conversation',
      request,
      ...(!fileBased
        ? { recipeKind: input.kind, ...(email ? { incoming } : {}) }
        : { datasetId: dataset.id, filename: dataset.name, periods: salesPeriods() }),
      createdAt: Date.now(),
      personalChat: accountMemoryPolicy().personal, useModelMemory: input.useModelMemory !== false,
      status: 'queued',
      turns: [],
      ...(setup.plan ? { taskPlan: setup.plan } : {}),
      ...(inherited ? { writingStyle: inherited, inheritedGuideId: input.guideId } : {}),
      model: !fileBased
        ? setup.model
        : { id: trainingModel.repository, revision: trainingModel.revision, runtime: 'mlx' },
    };
    await save('task:' + id, task);
  }
  if (!task.request && !task.turns.length) {
    task = { ...task, request, ...(email ? { incoming: incoming ?? '' } : {}), ...(setup?.plan ? { taskPlan: setup.plan } : {}) };
    await save('task:' + id, task);
  }
  return enqueue('conversation-turn', id, {
    request,
    parent: input.parent,
    turnId: input.turnId,
    allowSetup: input.allowSetup && !input.setupJobId,
    ...(input.setupJobId && setup?.setupJobId === input.setupJobId ? {setupJobId:input.setupJobId} : {}),
    mode: input.mode || 'respond',
    ...(input.guideId ? { guideId: input.guideId } : {}),
    ...(input.mode === 'save-guide' ? { guideText: input.guideText.trim() } : {}),
    ...(examples ? { examples } : {}),
  });
}
export async function runConversation(job, signal, progress) {
  const records = await state();
  const task = records['task:' + job.taskId];
  if (task?.kind !== 'conversation') throw Error('Conversation not found.');
  const { request, parent, turnId } = job.payload;
  const done = task.turns.find((t) => t.id === turnId);
  if (done) return { turnId: done.id };
  if (job.payload.setupJobId && records['job:' + job.payload.setupJobId]?.status !== 'ready')
    throw Error('Chat model setup did not finish. Your message is saved. Retry when you are ready to prepare the model.');
  if ((task.turns.at(-1)?.id ?? null) !== parent) throw Error('Conversation history changed.');
  if (job.payload.mode === 'save-guide') {
    const text = job.payload.guideText;
    if (task.recipeKind === 'email' && isEmailDraftGuide(text)) throw Error('Enter reusable voice instructions, not a complete email or project reference.');
    const weekly = task.recipeKind === 'general' ? weeklyGuide([text], task.writingStyle) : null;
    const writingStyle = { ...(weekly || { text, teaching:[text] }), id:task.writingStyle?.id || task.id, savedAt:Date.now(), sourceTurn:parent };
    signal.throwIfAborted();
    await save('task:'+task.id, { ...task, writingStyle, status:'ready', error:null,
      turns:[...task.turns,{id:turnId,request,at:Date.now(),action:'save-style',answer:{kind:'text',text:writingStyle.text},modelMs:0}] });
    return {turnId};
  }
  // Saved quarterly CSV conversations predate named recipes.
  if (task.recipeKind == null) {
    const { salesTurn } = await import('./sales-conversation.mjs');
    return salesTurn(job, task, signal, progress);
  }
  const recipe = await recipeFor(task.recipeKind);
  const ordinary = !job.payload.mode || job.payload.mode === 'respond';
  const policy = supportsMemory(task) ? chatMemory(records, task) : null;
  const notes = ordinary && policy ? recalledNotes(records, task, policy) : '';
  const earlier = ordinary && policy ? historyRecall(records, task, request, policy) : [];
  const privateTurn = !ordinary || task.useModelMemory === false || (task.personalChat && (!policy?.enabled || !policy.accountAllows));
  const { prepared, writingStyle, ...result } = await recipe.turn(job, { ...task, modelMemory: notes, earlierMessages: earlier }, signal, progress);
  signal.throwIfAborted();
  await save('task:' + task.id, {
    ...task, prepared, ...(task.reviewRestoredModel ? { reviewRestoredModel: false } : {}), ...(writingStyle ? { writingStyle } : {}), status: 'ready', error: null,
    turns: [...task.turns, { id: turnId, request, at: Date.now(), ...result,
      ...(policy ? { memoryScope: memoryKey({ ...task, prepared }), privateTurn: Boolean(privateTurn) } : {}) }],
  });
  return { turnId };
}

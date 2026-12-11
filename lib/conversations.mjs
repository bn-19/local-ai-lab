import {randomUUID} from 'node:crypto';
import {algebraHint} from './algebra-hints.mjs';
import {inlineCsvTotals} from './inline-csv-reply.mjs';
import {getProfile,profileSnapshot,profileModel} from './personal-profiles.mjs';
import { hasReleasedWeights } from './personal-storage.mjs';
import { accountId, accountMemoryPolicy } from './personal-accounts.mjs';
import { historyRecall } from './history-recall.mjs';
import { chatMemory, memoryKey, recalledNotes, supportsMemory } from './chat-settings.mjs';
import { weeklyGuide } from './weekly-writing.mjs';
import { reusableWritingGuide, isEmailDraftGuide } from './writing-guides.mjs';
import { state, save } from './actors.mjs';
import { salesColumns, salesPeriods } from './quarter-sales.mjs';
import { trainingModel } from './tool-artifacts.mjs';
import {isStarterModel, latestChatSetup} from './chat-setup.mjs';
import { makeTaskPlan, checkResponseFormat } from './task-plan.mjs';
import { chatFactCheck, conversationKind, missingCapability } from '../web/src/task-routing.js';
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

const unselectedModel = { id:'No model selected', runtime:'none' };
const selectedModel = task => task?.model?.runtime === 'none' ? undefined : task?.model;
const needsRestoredModelReview = task => task?.reviewRestoredModel && task.model?.runtime !== 'none';

function immediateReply(request, turns = []) {
  return (!turns.length && inlineCsvTotals(request)) || algebraHint(request, turns);
}

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
export async function conversationPlan({ kind, request, taskId, profileId, allowInstant = true, instantReplyVersion } = {}) {
  if (typeof request !== 'string' || !request.trim() || request.length > 6000 ||
      (kind != null && !recipes.has(kind)) || (taskId !== undefined && !uuid.test(taskId)))
    throw Error('Enter a task to check its local requirements.');
  const task = taskId ? (await state())['task:' + taskId] : null;
  if (kind === undefined) kind = task ? task.recipeKind ?? null : conversationKind(request);
  if (taskId && (!task || task.kind !== 'conversation' || (task.recipeKind ?? null) !== kind))
    throw Error('Reopen the conversation to review its setup.');
  const profile=profileId?getProfile(await state(),profileId):null;
  if(profile && kind!==(profile.kind==='image'?'image':'general'))throw Error('Use the selected profile in its supported chat type.');
  if (allowInstant === true && kind === 'general' && !needsRestoredModelReview(task) && immediateReply(request, task?.turns)) {
    return instantReplyVersion === 1 ? { kind, instantReply:true }
      : { kind, error:'Update the workspace to use this reply without a local model download.' };
  }
  const bound = selectedModel(task);
  return plannedSetup(kind, (bound && (task.modelRequest || task.request)) || request.trim(),
    bound || ((profile || task?.personalProfile) && kind === 'general' ? profileModel : undefined));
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
    (input.confirmPublicLookup !== undefined && input.confirmPublicLookup !== true) ||
    (input.profileId !== undefined && !uuid.test(input.profileId)) ||
    (input.modelId !== undefined && !uuid.test(input.modelId)) ||
    (input.report !== undefined && (!input.report || !uuid.test(input.report.datasetId) || typeof input.report.column!=='string' || input.report.column.length>200)) ||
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
  const profile=input.profileId?getProfile(snapshot,input.profileId):task?.personalProfile;
  if(task && input.profileId && task.personalProfile?.id!==input.profileId)throw Error('Choose a profile in a new chat.');
  if(profile && (input.kind!==(profile.kind==='image'?'image':'general') || input.guideId || !['respond',undefined].includes(input.mode)))throw Error('Use the profile with a fresh ordinary chat, without a separate guide or chat tuning.');
  if(input.report && (profile?.kind!=='reporting' || !snapshot['dataset:'+input.report.datasetId]))throw Error('Choose an available CSV with the reporting profile.');
  if (
    task &&
    (task.kind !== 'conversation' ||
      (task.recipeKind ?? null) !== (input.kind ?? null) ||
      (fileBased && task.datasetId !== dataset.id))
  )
    throw Error('This conversation belongs to a different task or file.');
  const ordinary = !input.mode || input.mode === 'respond';
  const lookup = task?.recipeKind === 'general' && ordinary ? chatFactCheck(request) : null;
  if (lookup?.error) throw Error(lookup.error);
  if (lookup && !input.confirmPublicLookup)
    throw Error('Review and approve the public search terms before looking them up.');
  if (input.confirmPublicLookup && (!lookup || !task.prepared || !task.turns.length || task.reviewRestoredModel ||
      hasReleasedWeights(snapshot, task) || input.allowSetup || input.setupJobId || input.planKey))
    throw Error('A public fact check needs an existing chat with its local model ready.');
  if (lookup && process.env.LOCAL_LAB_DEVELOPMENT_OFFLINE === '1')
    throw Error('Online sources are unavailable in this offline session.');
  if (email && task?.request && input.incoming !== undefined && incoming !== task.incoming)
    throw Error('The original email changed. Start a new conversation.');
  if (task && input.useModelMemory !== undefined && input.useModelMemory !== (task.useModelMemory !== false))
    throw Error('Start a new chat to change its privacy setting.');
  // A chat joins a model when it starts (New chat in this model). The model
  // is checked here; the chat keeps its id in modelId.
  if (task && input.modelId !== undefined && input.modelId !== task.modelId)
    throw Error('Start a new chat to use a different model.');
  if (!task && input.modelId !== undefined) {
    const { models } = await import('./model-records.mjs');
    const model = await (await models()).forNewChat(input.modelId);
    if (model.kind === 'profile' && input.profileId !== model.profileId) throw Error('Start this model’s chats with its profile.');
  }
  const jobs = Object.entries(snapshot)
    .filter(([key, j]) => key.startsWith('job:') && j.taskId === id && !['model-check', 'chat-summary'].includes(j.kind))
    .map(([, j]) => j);
  const old = jobs.find((j) => j.payload?.turnId === input.turnId);
  if (old) {
    if (JSON.stringify(old.payload.examples) !== JSON.stringify(examples)) throw Error('This turn ID already belongs to different training examples.');
    if (Boolean(old.payload.confirmPublicLookup) !== Boolean(input.confirmPublicLookup) || JSON.stringify(old.payload.report)!==JSON.stringify(input.report) || old.payload.request !== request || old.payload.parent !== input.parent || (old.payload.mode || 'respond') !== (input.mode || 'respond') || (old.payload.guideId || null) !== (input.guideId || null) || (old.payload.guideText || null) !== (input.guideText?.trim() || null))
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
  if (task?.pins?.length && task.model?.runtime !== 'none') {
    const { pinTexts, pinsFit, pinsTooLarge } = await import('./chat-pins.mjs');
    const { sizedModel, currentMachine } = await import('./context-window.mjs');
    if (!pinsFit(pinTexts(task), request, sizedModel(task.model, await currentMachine()).context || 8192)) throw Error(pinsTooLarge);
  }
  const immediate = input.kind === 'general' && ordinary && !lookup && !input.report &&
    !input.guideId && !needsRestoredModelReview(task) && immediateReply(request, task?.turns);
  const unbound = task?.model?.runtime === 'none';
  if (immediate && (input.setupJobId || input.planKey))
    throw Error('This reply needs no model setup. Send it without a model plan.');
  let setup;
  if (!immediate && !lookup && (unbound || !task?.prepared || task.reviewRestoredModel || input.kind === 'image' || hasReleasedWeights(snapshot,task) || (task.taskPlan && task.status === 'failed'))) {
    const bound = selectedModel(task);
    setup = unbound || profile || input.planKey || task?.taskPlan || task?.reviewRestoredModel
      ? await plannedSetup(input.kind ?? null, (bound && (task.modelRequest || task.request)) || request,
        bound || (profile && profile.kind !== 'image' ? profileModel : undefined))
      : await conversationSetup(input.kind);
    if (setup.error) throw Error(setup.error);
    if (input.planKey && setup.plan?.key !== input.planKey)
      throw Error('Local setup changed. Review the current model and download again.');
    if (!fileBased && bound && bound.id !== setup.model.id)
      throw Error('Your selected model is unavailable. Start a new conversation to choose again.');
    if (input.setupJobId && input.setupJobId !== setup.setupJobId)
      throw Error('Local setup changed. Review the current model and download again.');
    if ((!setup.modelCached || !setup.runtimeReady) && !input.allowSetup && !input.setupJobId)
      throw Error('Approve the local download before starting.');
  }
  const first = !task;
  if (first) {
    task = {
      ...(profile?{personalProfile:profileSnapshot(profile)}:{}),
      id,
      kind: 'conversation',
      request,
      ...(!fileBased
        ? { recipeKind: input.kind, ...(email ? { incoming } : {}) }
        : { datasetId: dataset.id, filename: dataset.name, periods: salesPeriods() }),
      createdAt: Date.now(),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      personalChat: accountMemoryPolicy().personal, useModelMemory: input.useModelMemory !== false,
      status: 'queued',
      turns: [],
      ...(setup?.plan ? { taskPlan: setup.plan } : {}),
      ...(inherited ? { writingStyle: inherited, inheritedGuideId: input.guideId } : {}),
      model: !fileBased
        ? setup?.model || unselectedModel
        : { id: trainingModel.repository, revision: trainingModel.revision, runtime: 'mlx' },
    };
  }
  if (!task.request && !task.turns.length) {
    task = { ...task, request, ...(email ? { incoming: incoming ?? '' } : {}), ...(setup?.plan ? { taskPlan: setup.plan } : {}) };
  }
  if (unbound && setup) task = {...task, model:setup.model, taskPlan:setup.plan, modelRequest:request};
  const payload = {
    request,
    parent: input.parent,
    turnId: input.turnId,
    allowSetup: !immediate && input.allowSetup && !input.setupJobId,
    ...(input.setupJobId && setup?.setupJobId === input.setupJobId ? {setupJobId:input.setupJobId} : {}),
    mode: input.mode || 'respond',
    ...(lookup ? { confirmPublicLookup: true } : {}),
    ...(input.guideId ? { guideId: input.guideId } : {}),
    ...(input.mode === 'save-guide' ? { guideText: input.guideText.trim() } : {}),
    ...(examples ? { examples } : {}),
    ...(input.report?{report:input.report}:{}),
  };
  if (immediate) {
    const now=Date.now(), scope=supportsMemory(task) ? chatMemory(snapshot,task) : null;
    const privateTurn=Boolean(task.personalProfile) || task.useModelMemory===false ||
      (task.personalChat && (!scope?.enabled || !scope?.accountAllows));
    const stage='Answered locally without inference';
    const job={id:randomUUID(),accountId:accountId(),kind:'conversation-turn',taskId:id,payload,status:'ready',
      stage,createdAt:now,startedAt:now,finishedAt:now,notBefore:now,viaRelay:false,transport:'local-instant',
      events:[{at:now,actor:'System',phase:'conversation-turn',status:'ready',summary:stage}]};
    const turn={id:input.turnId,request,at:now,action:'respond',modelMs:0,
      answer:{kind:'text',text:immediate,formatChecks:checkResponseFormat(request,immediate)},
      ...(scope ? {memoryScope:memoryKey(task),privateTurn} : privateTurn?{privateTurn:true}:{})};
    const {project}=await import('./actors.mjs');
    return JSON.parse(await project.finishInstantConversation(id,JSON.stringify({initialTask:first?task:null,job,turn})));
  }
  if(first || (unbound && setup) || (!snapshot['task:'+id]?.request && !task.turns.length)) await save('task:' + id,task);
  return enqueue('conversation-turn',id,payload);
}
export async function runConversation(job, signal, progress, { enqueue } = {}) {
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
  if (job.payload.confirmPublicLookup) {
    const lookup = chatFactCheck(request);
    if (task.recipeKind !== 'general' || !task.prepared || !lookup || lookup.error ||
        job.payload.mode !== 'respond' || job.payload.allowSetup || job.payload.setupJobId)
      throw Error('Reopen the conversation and review the public lookup.');
    const { researchFollowUp } = await import('./research-conversation.mjs');
    const { prepared: _unchanged, ...result } = await researchFollowUp(job, task, lookup, signal, progress);
    signal.throwIfAborted();
    await save('task:' + task.id, { ...task, status:'ready', error:null,
      turns:[...task.turns,{ id:turnId, request, at:Date.now(), ...result, privateTurn:true }] });
    return { turnId };
  }
  const recipe = await recipeFor(task.recipeKind);
  const ordinary = !job.payload.mode || job.payload.mode === 'respond';
  const policy = !task.personalProfile && supportsMemory(task) ? chatMemory(records, task) : null;
  // A chat whose memory was turned off in its settings stays private, also
  // when it was started while signed out (personalChat false).
  const turnedOff = policy && records[memoryKey(task)]?.enabled === false;
  const privateTurn = Boolean(task.personalProfile) || !ordinary || task.useModelMemory === false || turnedOff || (task.personalChat && (!policy?.enabled || !policy.accountAllows));
  // Context and memory (redesign phase 5). Pins belong to this chat and are
  // packed in every reply. Saved notes (About you and this model's memory) are
  // read and changed only by ordinary turns of chats that are not private.
  const context = await turnContext(records, task, request, { ordinary, policy, privateTurn });
  const notes = ordinary && policy ? recalledNotes(records, task, policy) : '';
  // Background improvement (redesign phase 6): ordinary replies in a model's
  // chats use its current improved version. The chat's own stored binding
  // is kept, so the chat stays in its model and Go back works at once.
  const improved = ordinary ? await improvedFor(records, task, context.modelId) : null;
  const turnTask = improved ? { ...task, prepared: { ...task.prepared, binding: improved.binding } } : task;
  const { prepared: returned, writingStyle, ...result } = await recipe.turn(job, { ...turnTask, model: context.model, modelMemory: notes,
    earlierMessages: context.earlier, pinnedFacts: context.pins, savedNotes: context.savedNotes, semanticRanks: context.semantic }, signal, progress);
  signal.throwIfAborted();
  const prepared = improved && returned?.binding?.fingerprint === improved.binding.fingerprint ? { ...returned, binding: task.prepared.binding } : returned;
  const saved = {
    ...task, prepared, ...(task.reviewRestoredModel ? { reviewRestoredModel: false } : {}), ...(writingStyle ? { writingStyle } : {}), status: 'ready', error: null,
    turns: [...task.turns, { id: turnId, request, at: Date.now(), ...result, ...(improved ? { modelVersion: improved.number } : {}),
      ...(policy ? { memoryScope: memoryKey({ ...task, prepared }), privateTurn: Boolean(privateTurn) } : task.personalProfile?{privateTurn:true}:{}) }],
  };
  // The reply is saved first, so the person sees it without waiting for memory.
  await save('task:' + task.id, saved);
  // Memory for this turn, afterwards and still inside this turn's own Device
  // reservation (no other job is awaited). Stop or a newer reply cancels it:
  // anything it added is taken back and the saved reply stays as it is.
  if (context.memoryAllowed) await turnMemory(job, task, { ...context, prepared, request, turnId, records }, signal, progress);
  // A long chat gets a background summary of turns that no longer fit.
  if (ordinary && enqueue) try {
    const { queueSummary } = await import('./chat-summaries.mjs');
    const latest = await state();
    await queueSummary(latest, latest['task:' + task.id] ?? saved, enqueue);
  } catch (error) { console.error('Chat summary:', error.message); }
  return { turnId };
}

async function improvedFor(records, task, knownModelId) {
  if (!Object.keys(records).some(key => key.startsWith('improvement:'))) return null;
  let modelId = knownModelId || task.modelId;
  if (!modelId) {
    const { deriveModels } = await import('./model-records.mjs');
    modelId = deriveModels(records, { artifactsOf: () => [] }).chatModel.get(task.id);
  }
  const { improvedBinding } = await import('./model-improvement.mjs');
  return improvedBinding(records, modelId, task);
}

async function turnContext(records, task, request, { ordinary, policy, privateTurn }) {
  const { sizedModel, currentMachine } = await import('./context-window.mjs');
  const { pinTexts } = await import('./chat-pins.mjs');
  const memoryAllowed = ordinary && !privateTurn && ['general', 'email'].includes(task.recipeKind) && task.model?.runtime !== 'none';
  let modelId = task.modelId;
  if (memoryAllowed && !modelId) {
    const { deriveModels } = await import('./model-records.mjs');
    modelId = deriveModels(records).chatModel.get(task.id);
  }
  const { notesForTurn } = await import('./memory.mjs');
  const context = {
    model: sizedModel(task.model, await currentMachine()), pins: pinTexts(task), memoryAllowed, modelId,
    savedNotes: memoryAllowed ? notesForTurn(records, modelId) : [], semantic: null, earlier: [],
  };
  if (!ordinary || !policy) return context;
  // Meaning-based recall when the reviewed local embedding model is installed;
  // otherwise, or when embedding fails, keyword recall.
  const { embeddingProvider, semanticRanks, crossChatScores } = await import('./embeddings.mjs');
  const provider = await embeddingProvider();
  let scores = null;
  if (provider) try {
    const { packedHistory } = await import('./chat-summaries.mjs');
    const history = packedHistory(task).map(turn => ({ request: turn.request, response: turn.answer?.text ?? '' }));
    context.semantic = task.recipeKind === 'general' ? await semanticRanks(provider, task.id, history, request) : null;
    const { recallCandidates } = await import('./history-recall.mjs');
    scores = await crossChatScores(provider, recallCandidates(records, task, policy), request);
  } catch (error) {
    console.error('Meaning-based recall unavailable:', error.message);
    context.semantic = null; scores = null;
  }
  context.earlier = historyRecall(records, task, request, policy, scores);
  return context;
}

async function turnMemory(job, task, { modelId, prepared, request, turnId, records, model }, signal, progress) {
  const { memoryFromTurn } = await import('./memory.mjs');
  const { project } = await import('./actors.mjs');
  const { generateText } = await import('./conversation-model.mjs');
  const binding = prepared?.binding;
  const change = async input => JSON.parse(await project.memoryChange(JSON.stringify(input)));
  let memory;
  try {
    memory = await memoryFromTurn({ records, request, chatId: task.id, turnId, modelId, allowed: true }, {
      change, signal,
      // A bounded proposal from the chat's own local model, inside this turn's
      // reservation. Its output is untrusted and checked in lib/memory.mjs.
      generate: binding && task.recipeKind === 'general'
        ? async (brief, instructions, format) => {
          await progress?.('Reply saved · checking what to remember');
          return generateText(job, model, binding, brief, signal, instructions, format, 256);
        } : null,
    });
  } catch (error) {
    if (!signal.aborted) console.error('Memory for this turn:', error.message);
    return;
  }
  if (signal.aborted) {
    // Cancelled after the reply was saved: nothing new is remembered.
    for (const { id } of memory.added) await change({ action: 'delete', id }).catch(() => {});
    if (memory.removed.length) await change({ action: 'restore', ids: memory.removed.map(item => item.id), at: Date.now() }).catch(() => {});
    return;
  }
  if (!memory.added.length && !memory.removed.length) return;
  const latest = (await state())['task:' + task.id];
  if (!latest?.turns?.some(turn => turn.id === turnId)) return;
  await save('task:' + task.id, { ...latest, turns: latest.turns.map(turn => turn.id !== turnId ? turn : { ...turn,
    ...(memory.added.length ? { memoryUpdated: memory.added } : {}),
    ...(memory.removed.length ? { memoryForgotten: memory.removed } : {}) }) });
}

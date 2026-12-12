import { notesForTurn } from './memory.mjs';
import { crossModelConsent, memorySourceGuard } from './chat-memory-scope.mjs';
import {randomUUID} from 'node:crypto';
import {algebraHint} from './algebra-hints.mjs';
import {inlineCsvTotals} from './inline-csv-reply.mjs';
import {getProfile,profileSnapshot,profileModel} from './personal-profiles.mjs';
import { hasReleasedWeights } from './personal-storage.mjs';
import { accountId, accountMemoryPolicy } from './personal-accounts.mjs';
import { historyRecall } from './history-recall.mjs';
import { chatMemory, chatMemoryStamp, chatModelId, memoryKey, recalledNotes, supportsMemory, chatHasAttachmentHistory } from './chat-settings.mjs';
import { weeklyGuide } from './weekly-writing.mjs';
import { reusableWritingGuide, isEmailDraftGuide } from './writing-guides.mjs';
import { state, save } from './actors.mjs';
import { deriveModels } from './model-records.mjs';
import { activeBinding } from './model-improvement.mjs';
import { learnedPreferencesFor } from './learned-preferences.mjs';
import { salesColumns, salesPeriods } from './quarter-sales.mjs';
import { trainingModel } from './tool-artifacts.mjs';
import {isStarterModel, latestChatSetup} from './chat-setup.mjs';
import { makeTaskPlan, checkResponseFormat } from './task-plan.mjs';
import { canNameChat, hasSavedNamedBase, namedChatRecipe } from '../web/src/named-chat.js';
import { chatFactCheck, conversationKind, missingCapability } from '../web/src/task-routing.js';
import { checkedExamples, tuningPermissionStamp } from './task-tuning.mjs';
import { beginUsage, endUsage } from './usage-meter.mjs';
import { attachmentRecord } from './chat-attachments.mjs';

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
export async function conversationPlan({ kind, request, taskId, profileId, modelId, allowInstant = true, instantReplyVersion } = {}) {
  if (typeof request !== 'string' || !request.trim() || request.length > 6000 ||
      (kind != null && !recipes.has(kind)) || (taskId !== undefined && !uuid.test(taskId)) || (modelId !== undefined && !uuid.test(modelId)))
    throw Error('Enter a task to check its local requirements.');
  const records = taskId || profileId || modelId ? await state() : {};
  const task = taskId ? records['task:' + taskId] : null;
  if (kind === undefined) kind = task ? task.recipeKind ?? null : conversationKind(request);
  if (taskId && (!task || task.kind !== 'conversation' || (task.recipeKind ?? null) !== kind))
    throw Error('Reopen the conversation to review its setup.');
  const profile=profileId?getProfile(records,profileId):null;
  const named = namedChatSetup(records, task, modelId, profile?.id ?? task?.personalProfile?.id, kind);
  if(profile && kind!==(profile.kind==='image'?'image':'general'))throw Error('Use the selected profile in its supported chat type.');
  if (allowInstant === true && kind === 'general' && !named && !needsRestoredModelReview(task) && immediateReply(request, task?.turns)) {
    return instantReplyVersion === 1 ? { kind, instantReply:true }
      : { kind, error:'Update the workspace to use this reply without a local model download.' };
  }
  const bound = named?.base || selectedModel(task);
  return plannedSetup(kind, (bound && (task?.modelRequest || task?.request)) || request.trim(),
    bound || ((profile || task?.personalProfile) && kind === 'general' ? profileModel : undefined), named);
}

const namedReceipt = named => [named.id, named.active?.number ?? 1,
  (named.active?.binding ?? named.originalBinding)?.fingerprint ?? null];
const unavailableNamed = () => Error('The exact setup saved for this model is unavailable. Review the model in Models.');
const sameTextModel = (a, b) => Boolean(a && b) && a.runtime === b.runtime && a.id === b.id &&
  (a.runtime === 'mlx' ? Boolean(a.revision) && a.revision === b.revision :
    a.runtime === 'ollama' && typeof a.digest === 'string' && typeof b.digest === 'string' && Boolean(a.digest) &&
      a.digest.replace(/^sha256:/, '') === b.digest?.replace(/^sha256:/, ''));

function namedChatSetup(records, task, requestedId, profileId, kind) {
  if (!requestedId && (!task || task.formerModel)) return null;
  const { byId, chatModel } = deriveModels(records, { artifactsOf: () => [] });
  // Older builds could attach a chat before it had weights, or attach an
  // unsupported recipe. Its original chat remains usable with its own setup.
  if (task && !task.personalProfile && !canNameChat(task)) return null;
  const id = task ? chatModel.get(task.id) : requestedId;
  if (!id) return null;
  const named = byId.get(id);
  if (!named || named.status === 'deleted') throw Object.assign(Error('Model not found.'), { status: 404 });
  if (named.status === 'deleting') throw unavailableNamed();
  if (task && !task.modelId && !named.stored && !records['improvement:' + id]) return null;
  if (named.kind === 'profile') {
    if (profileId !== named.profileId) throw Error('Start this model’s chats with its profile.');
    return null;
  }
  const stored = records['model:' + id];
  if (stored?.kind === 'chat' && !hasSavedNamedBase(stored.baseModel)) {
    if (task) return null;
    throw unavailableNamed();
  }
  if (named.kind !== 'chat' || profileId || !namedChatRecipe(kind) || (named.recipeKind && named.recipeKind !== kind))
    throw Error('Open this model using its saved chat type.');
  const sources = named.chatIds.map(chatId => records['task:' + chatId]).filter(Boolean);
  const original = records['task:' + named.createdFromChat];
  const source = original && sources.includes(original) ? original : sources.find(chat => chat.prepared?.binding?.adapter) ??
    sources.find(chat => chat.prepared?.binding) ?? sources[0];
  const base = named.baseModel?.runtime === 'ollama' && !named.baseModel.digest && source &&
    named.baseModel.id === source.model?.id && source.model.runtime === 'ollama' ? source.model : named.baseModel;
  if (!sameTextModel(base, base) || (source && !sameTextModel(base, source.model)) || (task && !sameTextModel(base, task.model)))
    throw unavailableNamed();
  if (named.key?.startsWith('adapter:') && !source?.prepared?.binding?.adapter) throw unavailableNamed();
  const originalBinding = source?.prepared?.binding;
  if (originalBinding?.adapter && (!originalBinding.fingerprint || originalBinding.base?.repository !== base.id ||
      originalBinding.base?.revision !== base.revision || (task && task.prepared?.binding?.fingerprint !== originalBinding.fingerprint)))
    throw unavailableNamed();
  const active = activeBinding(records, id, task?.prepared?.binding ?? originalBinding);
  const prepared = (originalBinding?.adapter || active) ? {
    version: source.prepared.version, recipeId: source.prepared.recipeId, binding: originalBinding,
    selected: originalBinding.adapter ? 'adapter' : 'baseline',
  } : null;
  return { id, base, prepared, originalBinding, active };
}

async function plannedSetup(kind, request, boundModel, named) {
  const error = kind === 'general' && missingCapability(request);
  if (error) return { error };
  const setup = await conversationSetup(kind, request, boundModel);
  if (setup.error) return setup;
  // The older CSV setup response identifies its model with the repository name.
  const model = typeof setup.model === 'string'
    ? { id: setup.model, runtime: 'mlx', revision: trainingModel.revision } : setup.model;
  if (named && !sameTextModel(named.base, model)) throw unavailableNamed();
  const starter = isStarterModel(model) && latestChatSetup(await state());
  const covered = starter && (['queued','running'].includes(starter.status) ||
    (starter.status === 'ready' && setup.modelCached && setup.runtimeReady));
  const selection = { ...setup, model, ...(named ? { namedBinding: namedReceipt(named) } : {}), ...(covered ? { setupJobId:starter.id } : {}) };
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
    // A file attached to an ordinary general chat turn (lib/chat-attachments.mjs).
    (input.attachmentId !== undefined && (!uuid.test(input.attachmentId) || input.kind !== 'general' ||
      (input.mode !== undefined && input.mode !== 'respond') || input.report !== undefined || input.guideId !== undefined)) ||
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
  const snapshot = await state(),
    dataset = snapshot['dataset:' + input.datasetId];
  const examples = input.mode === 'tune' ? checkedExamples(input.examples, snapshot, id) : undefined;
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
  const attachment = input.attachmentId ? attachmentRecord(snapshot, input.attachmentId) : null;
  if (attachment && profile) throw Error('Attach files in an ordinary chat, without a personal profile.');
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
  if (lookup && attachment) throw Error('Send the file in its own message, without a public lookup.');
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
  const jobs = Object.entries(snapshot)
    .filter(([key, j]) => key.startsWith('job:') && j.taskId === id && !['model-check', 'chat-summary', 'draft-examples'].includes(j.kind))
    .map(([, j]) => j);
  const old = jobs.find((j) => j.payload?.turnId === input.turnId);
  if (old) {
    if (JSON.stringify(old.payload.examples) !== JSON.stringify(examples)) throw Error('This turn ID already belongs to different training examples.');
    if (Boolean(old.payload.confirmPublicLookup) !== Boolean(input.confirmPublicLookup) || JSON.stringify(old.payload.report)!==JSON.stringify(input.report) || (old.payload.attachment?.id ?? null) !== (input.attachmentId ?? null) || old.payload.request !== request || old.payload.parent !== input.parent || (old.payload.mode || 'respond') !== (input.mode || 'respond') || (old.payload.guideId || null) !== (input.guideId || null) || (old.payload.guideText || null) !== (input.guideText?.trim() || null))
      throw Error('This turn ID already belongs to another message.');
    return old;
  }
  const named = namedChatSetup(snapshot, task, input.modelId, profile?.id, input.kind);
  if (named && ['tune', 'restore-base'].includes(input.mode)) throw Error('Manage this named model’s weights from Models.');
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
  const immediate = input.kind === 'general' && ordinary && !named && !lookup && !input.report && !attachment &&
    !input.guideId && !needsRestoredModelReview(task) && immediateReply(request, task?.turns);
  const unbound = task?.model?.runtime === 'none';
  if (immediate && (input.setupJobId || input.planKey))
    throw Error('This reply needs no model setup. Send it without a model plan.');
  let setup;
  if (!immediate && !lookup && (unbound || !task?.prepared || task.reviewRestoredModel || input.kind === 'image' || hasReleasedWeights(snapshot,task) || (task.taskPlan && task.status === 'failed'))) {
    const bound = named?.base || selectedModel(task);
    setup = named || unbound || profile || input.planKey || task?.taskPlan || task?.reviewRestoredModel
      ? await plannedSetup(input.kind ?? null, (bound && (task?.modelRequest || task?.request)) || request,
        bound || (profile && profile.kind !== 'image' ? profileModel : undefined), named)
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
      ...(named?.prepared ? { prepared: named.prepared } : {}),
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
    ...(named ? { namedBinding: namedReceipt(named) } : {}),
    ...(lookup ? { confirmPublicLookup: true } : {}),
    ...(input.guideId ? { guideId: input.guideId } : {}),
    ...(input.mode === 'save-guide' ? { guideText: input.guideText.trim() } : {}),
    ...(examples ? { examples, tuningPermission: tuningPermissionStamp(snapshot, task, accountMemoryPolicy()) } : {}),
    ...(input.report?{report:input.report}:{}),
    ...(attachment ? { attachment } : {}),
  };
  if (immediate) {
    const now=Date.now(), scope=supportsMemory(task) ? chatMemory(snapshot,task) : null;
    const privateTurn=Boolean(task.personalProfile) || task.useModelMemory===false || !accountMemoryPolicy().allowed ||
      Boolean(scope && (!scope.enabled || !scope.accountAllows));
    const stage='Answered locally without inference';
    const job={id:randomUUID(),accountId:accountId(),kind:'conversation-turn',taskId:id,payload,status:'ready',
      stage,createdAt:now,startedAt:now,finishedAt:now,notBefore:now,viaRelay:false,transport:'local-instant',
      events:[{at:now,actor:'System',phase:'conversation-turn',status:'ready',summary:stage}]};
    const turn={id:input.turnId,request,at:now,action:'respond',modelMs:0,
      answer:{kind:'text',text:immediate,formatChecks:checkResponseFormat(request,immediate)},
      ...(scope ? {memoryScope:scope.scope,privateTurn:Boolean(privateTurn)} : privateTurn?{privateTurn:true}:{})};
    const {project}=await import('./actors.mjs');
    return JSON.parse(await project.finishInstantConversation(id,JSON.stringify({initialTask:first?task:null,job,turn})));
  }
  if(first || (unbound && setup) || (!snapshot['task:'+id]?.request && !task.turns.length)) await save('task:' + id,task);
  return enqueue('conversation-turn',id,payload);
}
export async function runConversation(job, signal, progress, { enqueue, preview } = {}) {
  // Tokens this reply processes locally are tallied on the saved turn (lib/usage-meter.mjs).
  beginUsage(job.id);
  try { return await conversationTurn(job, signal, progress, { enqueue, preview }); }
  finally { endUsage(job.id); }
}
// A turn's usage, closed once its reply is ready and before it is saved:
// later memory and summary calls are not part of the reply.
function replyUsage(job) {
  const usage = endUsage(job.id);
  return usage ? { usage } : {};
}
async function conversationTurn(job, signal, progress, { enqueue, preview } = {}) {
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
      turns:[...task.turns,{ id:turnId, request, at:Date.now(), ...result, ...replyUsage(job), privateTurn:true }] });
    return { turnId };
  }
  const recipe = await recipeFor(task.recipeKind);
  const ordinary = !job.payload.mode || job.payload.mode === 'respond';
  const policy = !task.personalProfile && supportsMemory(task) ? chatMemory(records, task) : null;
  const named = namedChatSetup(records, task, undefined, task.personalProfile?.id, task.recipeKind);
  if (job.payload.namedBinding && (!named || JSON.stringify(job.payload.namedBinding) !== JSON.stringify(namedReceipt(named))))
    throw Error('The named model changed while this message was waiting. Retry with its current version.');
  if (named && ['tune', 'restore-base'].includes(job.payload.mode)) throw Error('Manage this named model’s weights from Models.');
  const privateTurn = Boolean(task.personalProfile) || !ordinary || task.useModelMemory === false ||
    !accountMemoryPolicy().allowed || (policy && !policy.enabled);
  // Context and memory (redesign phase 5). Pins belong to this chat and are
  // packed in every reply. Saved notes (About you and this model's memory) are
  // read and changed only by ordinary turns of chats that are not private.
  const memoryStamp = privateTurn ? null : chatMemoryStamp(records, task);
  const attachedContext = Boolean(job.payload.attachment) || chatHasAttachmentHistory(task);
  const context = await turnContext(records, task, request, { ordinary, policy, privateTurn: privateTurn || attachedContext });
  const contextRecords = (context.memoryAllowed || named?.active?.crossModelConsent) && await state();
  if (context.memoryAllowed && contextRecords) {
    const current = contextRecords['task:' + task.id];
    if (chatMemoryStamp(contextRecords, current) !== memoryStamp || chatHasAttachmentHistory(current)) {
      context.memoryAllowed = false;
      context.earlier = []; context.savedNotes = []; context.semantic = null;
    } else {
      const currentPolicy = chatMemory(contextRecords, current);
      context.earlier = historyRecall(contextRecords, current, request, currentPolicy, context.scores);
      context.savedNotes = notesForTurn(contextRecords, context.modelId);
    }
  }
  const notes = context.memoryAllowed ? recalledNotes(contextRecords, contextRecords['task:' + task.id]) : '';
  // Background improvement (redesign phase 6): ordinary replies in a model's
  // chats use its current improved version. The chat's own stored binding
  // is kept, so the chat stays in its model and Go back works at once.
  const improved = named?.active ?? null;
  const sharingChanged = () => Error('Sharing across models changed during this reply. Try again with the current memory settings.');
  if (improved?.crossModelConsent && crossModelConsent(contextRecords) !== improved.crossModelConsent)
    throw sharingChanged();
  const template = task.prepared ?? named?.prepared;
  const turnTask = improved ? { ...task, prepared: { ...template, binding: improved.binding } } : task;
  // Learned preferences (lib/learned-preferences.mjs): the model's current
  // guide, quoted into the instructions of its general chats on any runtime.
  const learned = named && context.memoryAllowed && task.recipeKind === 'general' ? learnedPreferencesFor(contextRecords, named.id) : null;
  const recallIds = context.earlier.map(source => source.chatId);
  const sharedRecall = context.earlier.some(({ chatId, turnId }) => {
    const source = contextRecords['task:' + chatId];
    const recalled = source?.turns?.find(turn => turn.id === turnId);
    return recalled?.memoryScope && recalled.memoryScope !== policy?.scope;
  });
  const usedSharing = improved?.crossModelConsent ?? learned?.crossModelConsent ?? (sharedRecall ? crossModelConsent(contextRecords) : null);
  const sharedMemory = Boolean(usedSharing || task.turns.some(turn => turn.sharedMemory));
  const guardRecords = usedSharing && contextRecords;
  const guard = guardRecords && memorySourceGuard(guardRecords, [task.id, ...recallIds], named ? ['improvement:' + named.id] : []);
  const { prepared: returned, writingStyle, ...result } = await recipe.turn(job, { ...turnTask, model: context.model, modelMemory: notes,
    ...(learned ? { learnedPreferences: learned.text } : {}),
    earlierMessages: context.earlier, pinnedFacts: context.pins, savedNotes: context.savedNotes, semanticRanks: context.semantic,
    useChatSummaries: context.memoryAllowed, namedChat: Boolean(named) }, signal, progress, { preview });
  signal.throwIfAborted();
  const latest = (memoryStamp || usedSharing) && await state();
  const currentStamp = latest && chatMemoryStamp(latest, latest['task:' + task.id]);
  if (usedSharing && crossModelConsent(latest) !== usedSharing) throw sharingChanged();
  signal.throwIfAborted();
  const prepared = improved && returned?.binding?.fingerprint === improved.binding.fingerprint ? { ...returned, binding: named.originalBinding } : returned;
  const attachmentHistory = Boolean(job.payload.attachment) || chatHasAttachmentHistory(task);
  const saved = {
    ...task, ...(attachmentHistory ? { attachmentHistory: true } : {}), prepared, ...(task.reviewRestoredModel ? { reviewRestoredModel: false } : {}), ...(writingStyle ? { writingStyle } : {}), status: 'ready', error: null,
    turns: [...task.turns, { id: turnId, request, at: Date.now(), ...result, ...replyUsage(job), ...(improved ? { modelVersion: improved.number } : {}),
      ...(learned ? { preferencesVersion: learned.number } : {}), ...(sharedMemory ? { sharedMemory: true } : {}),
      ...(policy ? { memoryScope: memoryKey({ ...task, prepared }, context.modelId), privateTurn: Boolean(privateTurn || !currentStamp || currentStamp !== memoryStamp) } : task.personalProfile?{privateTurn:true}:{}) }],
  };
  // Account memory policy changes share this lock with reply commit. The
  // actor separately checks Project-owned consent and sources at assignment.
  if (guard) {
    const { workspaceJobChange } = await import('./account-workspace.mjs');
    await workspaceJobChange(() => {
      if (memoryStamp && chatMemoryStamp(guardRecords, guardRecords['task:' + task.id]) !== memoryStamp) throw sharingChanged();
      return save('task:' + task.id, saved, guard);
    }, signal);
  } else await save('task:' + task.id, saved);
  // The validated reply is saved; its streamed preview ends (the chat hides a
  // preview whose turn is already saved, so the two never show together).
  preview?.close();
  // Memory for this turn, afterwards and still inside this turn's own Device
  // reservation (no other job is awaited). Stop or a newer reply cancels it:
  // anything it added is taken back and the saved reply stays as it is.
  if (!sharedMemory && !attachmentHistory && context.memoryAllowed && currentStamp && currentStamp === memoryStamp)
    await turnMemory(job, task, { ...context, prepared, request, turnId, records, memoryStamp }, signal, progress);
  // A long chat gets a background summary of turns that no longer fit.
  if (!sharedMemory && context.memoryAllowed && enqueue) try {
    const { queueSummary } = await import('./chat-summaries.mjs');
    const latest = await state();
    if (latest['task:' + task.id]) await queueSummary(latest, latest['task:' + task.id], enqueue);
  } catch (error) { console.error('Chat summary:', error.message); }
  return { turnId };
}

async function turnContext(records, task, request, { ordinary, policy, privateTurn }) {
  const { sizedModel, currentMachine } = await import('./context-window.mjs');
  const { pinTexts } = await import('./chat-pins.mjs');
  const memoryAllowed = ordinary && !privateTurn && ['general', 'email'].includes(task.recipeKind) && task.model?.runtime !== 'none';
  const modelId = policy?.modelId ?? chatModelId(task);
  const context = {
    model: sizedModel(task.model, await currentMachine()), pins: pinTexts(task), memoryAllowed, modelId,
    savedNotes: memoryAllowed ? notesForTurn(records, modelId) : [], semantic: null, earlier: [],
  };
  if (!memoryAllowed || !policy) return context;
  // Meaning-based recall when the reviewed local embedding model is installed;
  // otherwise, or when embedding fails, keyword recall.
  const { embeddingProvider, semanticRanks, crossChatScores } = await import('./embeddings.mjs');
  const provider = await embeddingProvider();
  let scores = null;
  if (provider) try {
    const { effectiveReply, packedHistory } = await import('./chat-summaries.mjs');
    const history = packedHistory(task).map(turn => ({ request: turn.request, response: effectiveReply(turn) }));
    context.semantic = task.recipeKind === 'general' ? await semanticRanks(provider, task.id, history, request) : null;
    const { recallCandidates } = await import('./history-recall.mjs');
    scores = await crossChatScores(provider, recallCandidates(records, task, policy), request);
  } catch (error) {
    console.error('Meaning-based recall unavailable:', error.message);
    context.semantic = null; scores = null;
  }
  context.scores = scores;
  return context;
}

async function turnMemory(job, task, { modelId, prepared, request, turnId, records, model, memoryStamp }, signal, progress) {
  const { memoryFromTurn } = await import('./memory.mjs');
  const { project } = await import('./actors.mjs');
  const { workspaceJobChange } = await import('./account-workspace.mjs');
  const { generateText } = await import('./conversation-model.mjs');
  const binding = prepared?.binding;
  const change = async input => JSON.parse(await project.memoryChange(JSON.stringify(input)));
  try {
    await memoryFromTurn({ records, request, chatId: task.id, turnId, modelId, allowed: true }, {
      change, signal,
      commit: apply => workspaceJobChange(async () => {
        const current = await state();
        const latest = current['task:' + task.id];
        const last = latest?.turns?.at(-1);
        if (last?.id !== turnId || last.privateTurn || chatMemoryStamp(current, latest) !== memoryStamp ||
            JSON.stringify(current.memory) !== JSON.stringify(records.memory)) return { added: [], removed: [] };
        signal.throwIfAborted();
        const memory = await apply();
        if (signal.aborted) {
          for (const { id } of memory.added) await change({ action: 'delete', id });
          if (memory.removed.length) await change({ action: 'restore', ids: memory.removed.map(item => item.id), at: Date.now() });
        } else if (memory.added.length || memory.removed.length) {
          await save('task:' + task.id, { ...latest, turns: [...latest.turns.slice(0, -1), { ...last,
            ...(memory.added.length ? { memoryUpdated: memory.added } : {}),
            ...(memory.removed.length ? { memoryForgotten: memory.removed } : {}) }] });
        }
        return memory;
      }, signal),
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
}

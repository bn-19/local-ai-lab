import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { macFacts } from './mac-profiles.mjs';
import { MINIMUM_PEAK_BYTES, headroomBytes, smallestPeakBytes, tuningTier } from '../../lib/tuning-tiers.mjs';
const store = {};
let cached = false, unreadableModel = false;
let machine = macFacts(32, 16, 40);
// The launch check reads the Mac again; bytesAvailable can drop below the declared facts.
mock.module('../../lib/health.mjs', { namedExports: { machineFacts: async () => machine, health: async () => ({ machine }),
  checkWeightTuningResources: async (message, recipe = null) => {
    const now = tuningTier({ ...machine, availableMemoryBytes: Math.min(machine.availableMemoryBytes, bytesAvailable) });
    if (!now.ready) throw Error(now.reason);
    if (recipe && now.budget.budgetBytes < smallestPeakBytes(recipe)) throw Error(message);
    return now;
  } } });
const model = { id:'local-coder', digest:'fixture', runtime:'ollama', context:8192 };
const starter={id:'starter-chat',runtime:'mlx',revision:'a'.repeat(40),context:8192};
let selection=model;
const usedBindings = [];
mock.module('../../lib/actors.mjs',{namedExports:{state:async()=>store,save:async(k,v)=>{store[k]=v;},project:{finishInstantConversation:async (id,value)=>{
  const {initialTask,job,turn}=JSON.parse(value);
  const task=store['task:'+id]??initialTask;
  assert.equal(task.id,id);
  assert.equal(task.turns.at(-1)?.id??null,job.payload.parent);
  store['task:'+id]={...task,status:'ready',turns:[...task.turns,turn]};
  store['job:'+job.id]=job;
  return JSON.stringify(job);
}}}});
mock.module('../../lib/quarter-sales.mjs',{namedExports:{salesColumns:()=>{},salesPeriods:()=>{}}});
let dropDuringVerification = false, bytesAvailable = 8 * 2 ** 30;
mock.module('../../lib/tool-artifacts.mjs',{namedExports:{trainingModel:{repository:starter.id,revision:starter.revision},smallTrainingModel:{repository:'Qwen/Qwen3-1.7B-MLX-4bit',revision:'small'},mlxBaseFor:model=>(model?.repository??model?.id)===starter.id?{repository:starter.id,revision:starter.revision}:null,reviewedBase:model=>model, trainingBaseFor: model => model,writeTrainingModelRecord:async()=>{
  if (dropDuringVerification) bytesAvailable -= 16 * 1024;
}}});
mock.module('../../lib/general-conversation.mjs',{namedExports:{
  generalSetup: async (request,bound) => {if(unreadableModel)throw Object.assign(Error("Model-file read failed"),{code:"EIO"});assert.match(request,/Python|first hint|this CSV/);const exact = bound ? { ...bound, context: 8192 } : selection;
    return {model:exact,downloadGB:cached?0:1,modelCached:cached,runtimeReady:true};},
  generalTurn:async(_job, task) => {
    usedBindings.push(task.prepared?.binding?.fingerprint);
    return { prepared: task.prepared ?? { selected: 'baseline' }, action: 'respond', answer: { kind: 'text', text: 'Ready' } };
  },
}});
const {conversationPlan,queueConversation}=await import('../../lib/conversations.mjs');
const id=crypto.randomUUID(),request='Write a Python function.';
const {plan}=await conversationPlan({request});
const turn={kind:'general',request,allowSetup:false,turnId:crypto.randomUUID(),mode:'respond',parent:null,planKey:plan.key};
let count=0;
const enqueue=async(kind,taskId,payload)=>{
  const job={kind,taskId,payload,id:crypto.randomUUID(),status:'queued'};
  store['job:'+job.id]=job;count++;return job;
};
await assert.rejects(queueConversation(id,turn,enqueue),/Approve the local download/);
assert.equal(store['task:'+id],undefined);
cached=true;
await assert.rejects(queueConversation(id,{...turn,allowSetup:true},enqueue),/setup changed/);
const current=await conversationPlan({request});
const approved={...turn,planKey:current.plan.key};
const job=await queueConversation(id,approved,enqueue);
assert.equal((await queueConversation(id,approved,enqueue)).id,job.id);
assert.equal(count,1);assert.equal(store['task:'+id].taskPlan.key,current.plan.key);
assert.deepEqual((await conversationPlan({taskId:id,request:'retry'})).model, model);
const firstTask = store['task:' + id];
firstTask.turns = [{ id: approved.turnId }];
firstTask.prepared = { selected: 'baseline' };
store['job:' + job.id].status = 'ready';
store['job:' + crypto.randomUUID()] = { taskId: id, kind: 'model-check', status: 'running', payload: {} };
const next = await queueConversation(id, { ...approved, turnId: crypto.randomUUID(), parent: approved.turnId, request: 'Change the example.' }, enqueue);
assert.equal(next.payload.parent, approved.turnId);

const {queueChatSetup}=await import('../../lib/chat-setup.mjs');
const setupJob=await queueChatSetup(enqueue);
assert.equal((await queueChatSetup(enqueue)).id,setupJob.id);
assert.equal((await conversationPlan({request})).setupJobId,undefined); // separate Ollama model
selection=starter;cached=false;
const pending=await conversationPlan({request});
assert.equal(pending.setupJobId,setupJob.id);
const joined={...turn,turnId:crypto.randomUUID(),planKey:pending.plan.key,setupJobId:setupJob.id};
await assert.rejects(queueConversation(crypto.randomUUID(),{...joined,setupJobId:crypto.randomUUID()},enqueue),/setup changed/);
const waiting=await queueConversation(crypto.randomUUID(),joined,enqueue);
assert.equal(waiting.payload.allowSetup,false);
assert.equal(waiting.payload.setupJobId,setupJob.id);
setupJob.status='cancelled';
const {runConversation}=await import('../../lib/conversations.mjs');
await assert.rejects(runConversation(waiting,new AbortController().signal,()=>{}),/setup did not finish/);
assert.equal((await conversationPlan({request})).setupJobId,undefined);
setupJob.status='ready';cached=true;
const completed=await conversationPlan({request});
assert.equal(completed.plan.key,pending.plan.key); // completion between preview and submit
assert.equal((await queueConversation(crypto.randomUUID(),joined,enqueue)).payload.setupJobId,setupJob.id);
cached=false;assert.equal((await conversationPlan({request})).setupJobId,undefined); // weights released

cached=false;
const local='Give a first hint to solve 5x + 3 = 18.';
const instantId=crypto.randomUUID();
unreadableModel=true;
await assert.rejects(conversationPlan({request:'Write a Python function.'}), /Model-file read failed/);
assert.match((await conversationPlan({kind:'general',request:local})).error,/Update the workspace/);
const p=await conversationPlan({kind:'general',request:local,instantReplyVersion:1});
assert.deepEqual(p,{kind:'general',instantReply:true});
const instant={kind:'general',request:local,allowSetup:false,turnId:crypto.randomUUID(),mode:'respond',parent:null};
const deviceBefore=count;
const [direct,replay]=await Promise.all([queueConversation(instantId,instant,enqueue),queueConversation(instantId,instant,enqueue)]);
assert.equal(direct.id,replay.id);
assert.equal(direct.transport,'local-instant');
assert.equal(direct.status,'ready');
assert.equal(count,deviceBefore);
assert.equal(store['task:'+instantId].turns.length,1);
assert.match(store['task:'+instantId].turns[0].answer.text,/subtract 3/);
await assert.rejects(queueConversation(instantId,{...instant,request:local+' Different.'},enqueue),/another message/);
await assert.rejects(queueConversation(instantId,{...instant,turnId:crypto.randomUUID()},enqueue),/conversation changed/i);

assert.equal(store['task:'+instantId].model.runtime,'none');
assert.equal(store['task:'+instantId].prepared,undefined);
const nextHint = { ...instant, request:'I subtracted 3 from both sides. Give me the next hint.', parent:instant.turnId, turnId:crypto.randomUUID() };
assert.deepEqual(await conversationPlan({kind:'general',request:nextHint.request,taskId:instantId,instantReplyVersion:1}), {kind:'general',instantReply:true});
const hint = await queueConversation(instantId,nextHint,enqueue);
assert.equal(hint.transport,'local-instant');
assert.match(store['task:'+instantId].turns.at(-1).answer.text,/divide both sides by 5/);
const ordinary = { ...instant, request:'Write a Python function.', parent:nextHint.turnId, turnId:crypto.randomUUID() };
await assert.rejects(queueConversation(instantId,ordinary,enqueue),/Model-file read failed/);
unreadableModel=false;
await assert.rejects(queueConversation(instantId,ordinary,enqueue),/Approve the local download/);
const followPlan=await conversationPlan({kind:'general',request:ordinary.request,taskId:instantId});
assert.deepEqual(followPlan.model,starter);
assert.equal((await queueConversation(instantId,{...ordinary,planKey:followPlan.plan.key,allowSetup:true},enqueue)).payload.allowSetup,true);

assert.deepEqual(store['task:'+instantId].model,starter);
assert.equal(store['task:'+instantId].modelRequest, ordinary.request);
unreadableModel=true;
const csvId=crypto.randomUUID();
const csv='Sum units by group in this CSV. Return only two lines in the format Group: total, highest total first.\ngroup,units\nFir,3\nOak,1\nFir,4';
assert.deepEqual(await conversationPlan({kind:'general',request:csv,instantReplyVersion:1}), {kind:'general',instantReply:true});
const beforeCsv=count;
const csvJob=await queueConversation(csvId,{...instant,request:csv,turnId:crypto.randomUUID()},enqueue);
assert.equal(csvJob.transport,'local-instant');
assert.equal(store['task:'+csvId].turns[0].answer.text,'Fir: 7\nOak: 1');
assert.equal(count,beforeCsv);

// New chat in a model: the turn carries an optional modelId, checked against
// the account's model records; the new chat stores it.
{
  const modelId = crypto.randomUUID();
  const modelKey = 'model:' + modelId;
  store[modelKey] = { id:modelId, name:'Code drafts', kind:'chat', status:'in-use', chatIds:[], createdAt:1 };
  const inModel = crypto.randomUUID();
  const fresh = { ...instant, request, turnId:crypto.randomUUID(), parent:null };
  assert.throws(() => queueConversation(inModel, { ...fresh, modelId:'../model' }, enqueue), /Invalid conversation turn/);
  await assert.rejects(queueConversation(inModel, { ...fresh, modelId:crypto.randomUUID() }, enqueue), /Model not found/);
  await assert.rejects(queueConversation(inModel, { ...fresh, modelId }, enqueue), /exact setup/);
  store[modelKey].baseModel = model;
  unreadableModel = false;
  const namedPlan = await conversationPlan({ kind:'general', request, modelId });
  assert.equal(namedPlan.model.digest, model.digest, 'named Ollama model stays selected while default planner selects MLX');
  assert.notEqual(namedPlan.plan.key, (await conversationPlan({ kind:'general', request })).plan.key);
  await assert.rejects(queueConversation(inModel, { ...fresh, modelId }, enqueue), /Approve the local download/);
  const admitted = await queueConversation(inModel, { ...fresh, modelId, planKey:namedPlan.plan.key, allowSetup:true }, enqueue);
  assert.equal(store['task:' + inModel].modelId, modelId, 'the chat records its model');
  assert.equal(store['task:' + inModel].model.digest, model.digest);
  await runConversation(admitted, new AbortController().signal, async () => {});
  admitted.status = 'ready';
  const next = { ...fresh, turnId:crypto.randomUUID(), parent:store['task:' + inModel].turns.at(-1).id };
  await assert.rejects(queueConversation(inModel, { ...next, modelId:crypto.randomUUID() }, enqueue), /different model/);
  store['model:' + modelId] = { ...store['model:' + modelId], status:'deleted' };
  await assert.rejects(queueConversation(crypto.randomUUID(), { ...fresh, turnId:crypto.randomUUID(), modelId }, enqueue), /Model not found/);
}
// A named MLX model starts from the saved adapter and uses a kept version
// on subsequent turns without rewriting the original binding.
{
  const modelId = crypto.randomUUID(), sourceId = crypto.randomUUID(), target = crypto.randomUUID();
  const base = { repository: starter.id, revision: starter.revision, fingerprint: 'reviewed-base' };
  const original = { base, adapter: { path: 'original', files: { 'adapters.safetensors': { sha256: 'a' } } }, fingerprint: 'original' };
  const improved = { ...original, adapter: { path: 'improved' }, fingerprint: 'improved' };
  const stored = 'model:' + modelId;
  store[stored] = { id:modelId, name:'Model with an adapter', kind:'chat', baseModel:starter, createdFromChat:sourceId, chatIds:[sourceId] };
  store['task:' + sourceId] = { id:sourceId, kind:'conversation', recipeKind:'general', model:starter, turns:[],
    prepared:{ binding:original, selected:'adapter', recipeId:'saved-recipe' } };
  cached = true;
  const opening = await conversationPlan({ request, modelId });
  const first = { ...instant, request, turnId:crypto.randomUUID(), modelId, planKey:opening.plan.key };
  const admitted = await queueConversation(target, first, enqueue);
  assert.deepEqual(store['task:' + target].prepared.binding, original);
  await runConversation(admitted, new AbortController().signal, async () => {});
  admitted.status = 'ready';
  assert.equal(usedBindings.at(-1), 'original');
  const change = 'improvement:' + modelId;
  store[change] = { current: 2, versions: [{ number:2, status:'kept', binding:improved }] };
  const next = { ...instant, request, turnId:crypto.randomUUID(), parent:first.turnId };
  const reply = await queueConversation(target, next, enqueue);
  store[change].current = 1;
  await assert.rejects(runConversation(reply, new AbortController().signal, async () => {}), /named model changed/);
  store[change].current = 2;
  await runConversation(reply, new AbortController().signal, async () => {});
  reply.status = 'ready';
  assert.equal(usedBindings.at(-1), 'improved');
  assert.equal(store['task:' + target].prepared.binding.fingerprint, 'original');
  assert.equal(store['task:' + target].turns.at(-1).modelVersion, 2);
  const active = await conversationPlan({ request, modelId });
  assert.notEqual(active.plan.key, opening.plan.key, 'approval belongs to the selected version');
  const unknown = { ...improved, base: { ...base, fingerprint: 'other-base' } };
  store[change].versions[0].binding = unknown;
  await assert.rejects(conversationPlan({ request, modelId }), /active model version cannot be verified/);
  await assert.rejects(queueConversation(target, { ...next, turnId:crypto.randomUUID(), parent:next.turnId }, enqueue),
    /active model version cannot be verified/);
}
// A model-free chat already linked by a prior build still gives hints,
// and an eventual model-dependent turn uses ordinary review.
{
  const original = 'task:' + csvId, oldModel = crypto.randomUUID();
  store['model:' + oldModel] = { id: oldModel, kind: 'chat', name: 'Old empty model', baseModel: null,
    recipeKind: 'general', chatIds: [csvId], createdFromChat: csvId };
  const id = crypto.randomUUID(), parent = crypto.randomUUID();
  store['task:' + id] = { ...store[original], id, modelId: oldModel, request: local,
    turns: [{ id: parent, request: local, answer: { kind: 'text', text: 'First hint' } }] };
  const nextHint = 'I subtracted 3 from both sides. Give me the next hint.';
  assert.deepEqual(await conversationPlan({ taskId: id, request: nextHint, instantReplyVersion: 1 }), { kind: 'general', instantReply: true });
  const reply = await queueConversation(id, { ...instant, request: nextHint, parent, turnId: crypto.randomUUID() }, enqueue);
  assert.equal(reply.transport, 'local-instant');
  const next = { ...instant, request, parent: reply.payload.turnId, turnId: crypto.randomUUID() };
  const ordinary = await conversationPlan({ taskId: id, request });
  const queued = await queueConversation(id, { ...next, planKey: ordinary.plan.key }, enqueue);
  assert.equal(queued.payload.namedBinding, undefined);
  await runConversation(queued, new AbortController().signal, async () => {});
  await assert.rejects(conversationPlan({ request, modelId: oldModel }), /exact setup/);
}
// A queued retry returns its existing receipt even if resources have changed.
{
  // Too little free memory to tune on this 16 GB Mac (an estimate).
  machine = macFacts(16, 5, 8);
  const tuneId = crypto.randomUUID();
  store['task:' + tuneId] = { id: tuneId, kind: 'conversation', recipeKind: 'general', request, model: starter,
    taskPlan: { key: 'saved' }, prepared: { binding: { base: { fingerprint: 'fixture' } } }, turns: [], status: 'ready' };
  const tune = { kind: 'general', mode: 'tune', request, parent: null, turnId: crypto.randomUUID(), allowSetup: false,
    examples: Array.from({ length: 6 }, (_, index) => ({ request: 'Question ' + index, response: 'Answer ' + index })) };
  const prior = count;
  await assert.rejects(queueConversation(tuneId, tune, enqueue), /free memory/);
  machine = { ...macFacts(16, 6, 8), freeDiskBytes: undefined };
  await assert.rejects(queueConversation(tuneId, tune, enqueue), /free disk space/);
  assert.equal(count, prior);
  machine = macFacts(16, 6, 8);
  const accepted = await queueConversation(tuneId, tune, enqueue);
  machine = {};
  assert.equal((await queueConversation(tuneId, tune, enqueue)).id, accepted.id);
  assert.equal(count, prior + 1);
  machine = macFacts(32, 16, 40);
}
console.log('model chat admission ok');


// Prior unfinished drafts are rechecked in both ordinary admission and the
// eventual worker. Both final cases still run in the stubbed positive lane.
const { tuneConversation } = await import('../../lib/task-tuning.mjs');
const { recordDraftExposure } = await import('../../lib/draft-exposure.mjs');
const tuningId = crypto.randomUUID(), draftId = crypto.randomUUID();
const tuning = { id:tuningId, kind:'conversation', recipeKind:'general', status:'ready', turns:[],
  model:starter, taskPlan:{key:'local-tuning'}, prepared:{binding:{base:{fingerprint:'fixture'}}} };
store['task:' + tuningId] = tuning;
const independent = Array.from({length:6}, (_, i) => ({request:'Ordinary independent example ' + i,response:'Expected ' + i}));
const attempted = { id:draftId, taskId:tuningId, kind:'draft-examples', status:'failed',
  payload:{avoid:[independent[5].request]}, draftExposure:recordDraftExposure([independent[5].request]) };
store['job:' + draftId] = attempted;
const tuneInput = {kind:'general',mode:'tune',allowSetup:false,request:'Tune with the examples.',turnId:crypto.randomUUID(),parent:null,examples:independent};
const noSignal = new AbortController().signal;
tuning.request = independent[5].request;
store['job:' + draftId] = { ...attempted, draftExposure:undefined, payload:{avoid:[]} };
await assert.rejects(queueConversation(tuningId, tuneInput, enqueue), /Draft history is incomplete/);
await assert.rejects(tuneConversation({payload:tuneInput}, tuning, tuning.prepared, 'Synthetic instructions', noSignal, async()=>{}), /Draft history is incomplete/);
store['job:' + draftId] = attempted;
await assert.rejects(queueConversation(tuningId, tuneInput, enqueue), /may have been sent/);
await assert.rejects(tuneConversation({payload:tuneInput}, tuning, tuning.prepared, 'Synthetic instructions', noSignal, async()=>{}), /may have been sent/);
const separate = [...independent.slice(0,5), {request:'New independent final question',response:'Expected independently'}];
const admitted = await queueConversation(tuningId, {...tuneInput,examples:separate}, enqueue);
let finalCases = 0;
mock.module('../../lib/finetune.mjs', {namedExports:{runFineTune:async(_job,_signal,_progress,options)=>{
  finalCases = options.data.final.length;
  assert.deepEqual(options.exampleSources.final.map(item=>item.source), ['user-written','user-written']);
  assert.doesNotMatch(JSON.stringify(options.data), /Ordinary independent example 5/);
  return {selected:'baseline',baseline:{score:2}};
}}});
// Just enough free memory for the smallest settings; any drop leaves too little.
bytesAvailable = Math.ceil(MINIMUM_PEAK_BYTES + headroomBytes(machine.memoryBytes));
dropDuringVerification = true;
await assert.rejects(tuneConversation(admitted, tuning, tuning.prepared, 'Synthetic instructions', noSignal, async()=>{}), /about 7\.4 GB of free memory/);
assert.equal(finalCases, 0, 'a resource drop during verification must never call the trainer');
dropDuringVerification = false;
bytesAvailable = 8 * 2 ** 30;
const kept = await tuneConversation(admitted, tuning, tuning.prepared, 'Synthetic instructions', noSignal, async()=>{});
assert.equal(finalCases, 2);
assert.equal(kept.prepared.tuning.promoted, false);

// A failed drafter still saw the standalone question embedded in its task.
const { queueDraftExamples, runDraftExamples } = await import('../../lib/example-drafts.mjs');
const embedded = {request:'Could you print the opening roster for the west station?',response:'Use the west station roster.'};
const embeddedTaskId = crypto.randomUUID();
const embeddedTask = {...tuning,id:embeddedTaskId,request:'Draft scenario notes for the reception. Include this example question: '+embedded.request+' Add the corresponding answer afterwards.'};
store['task:'+embeddedTaskId] = embeddedTask;
const draft = await queueDraftExamples(embeddedTaskId, {}, {read:async()=>store, enqueue});
const receiptKey = 'job:'+draft.id;
await assert.rejects(runDraftExamples(draft, noSignal, async()=>{}, {
  read:async()=>store,
  recordExposure:async receipt=>{store[receiptKey]={...draft,status:'running',draftExposure:receipt};},
  generate:async(_task,messages)=>{
    assert.ok(JSON.parse(messages[1].content).task.includes(embedded.request));
    assert.ok(!JSON.stringify(store[receiptKey].draftExposure).includes(embedded.request));
    throw Error('Synthetic drafting failed after generation started');
  },
}), /Synthetic drafting failed/);
store[receiptKey].status = 'failed';
const embeddedInput = {...tuneInput,turnId:crypto.randomUUID(),examples:[...independent.slice(0,5),embedded]};
const results = await Promise.allSettled([
  queueConversation(embeddedTaskId, embeddedInput, enqueue),
  tuneConversation({payload:embeddedInput}, embeddedTask, embeddedTask.prepared, 'Synthetic instructions', noSignal, async()=>{}),
]);
assert.deepEqual(results.map(result=>result.status), ['rejected','rejected'],
  'both admission and worker must reject the question embedded in a failed draft prompt');
for (const result of results) assert.match(result.reason.message, /may have been sent/);

const independentInput = {...tuneInput,turnId:crypto.randomUUID(),examples:separate};
const sameChat = await queueConversation(embeddedTaskId, independentInput, enqueue);
finalCases = 0;
assert.equal((await tuneConversation(sameChat, embeddedTask, embeddedTask.prepared, 'Synthetic instructions', noSignal, async()=>{})).prepared.tuning.promoted, false);
assert.equal(finalCases, 2, 'independent cases still reach the stubbed worker in the affected chat');

const freshId = crypto.randomUUID(), fresh = {...tuning,id:freshId,request:'Describe a separate synthetic task.'};
store['task:'+freshId] = fresh;
const freshJob = await queueConversation(freshId, {...independentInput,turnId:crypto.randomUUID()}, enqueue);
finalCases = 0;
assert.equal((await tuneConversation(freshJob, fresh, fresh.prepared, 'Synthetic instructions', noSignal, async()=>{})).prepared.tuning.promoted, false);
assert.equal(finalCases, 2, 'fresh chat keeps its own exposure scope');
console.log('Embedded draft holdout rejected at admission and worker; separate final cases accepted');

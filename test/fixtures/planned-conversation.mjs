import assert from 'node:assert/strict';
import { mock } from 'node:test';
const store = {};
let cached = false, unreadableModel = false;
const model = { id:'local-coder', digest:'fixture', runtime:'ollama', context:8192 };
const starter={id:'starter-chat',runtime:'mlx',revision:'a'.repeat(40),context:8192};
let selection=model;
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
mock.module('../../lib/tool-artifacts.mjs',{namedExports:{trainingModel:{repository:starter.id,revision:starter.revision}}});
mock.module('../../lib/general-conversation.mjs',{namedExports:{
  generalSetup: async (request,bound) => {if(unreadableModel)throw Object.assign(Error("Model-file read failed"),{code:"EIO"});assert.match(request,/Python|first hint|this CSV/);if(bound)assert.deepEqual(bound,selection);
    return {model:selection,downloadGB:cached?0:1,modelCached:cached,runtimeReady:true};},generalTurn:async()=>{},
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
  store['model:' + modelId] = { id:modelId, name:'Email replies', kind:'chat', status:'in-use', chatIds:[], createdAt:1 };
  const inModel = crypto.randomUUID();
  const fresh = { ...instant, request:csv, turnId:crypto.randomUUID(), parent:null };
  assert.throws(() => queueConversation(inModel, { ...fresh, modelId:'../model' }, enqueue), /Invalid conversation turn/);
  await assert.rejects(queueConversation(inModel, { ...fresh, modelId:crypto.randomUUID() }, enqueue), /Model not found/);
  await queueConversation(inModel, { ...fresh, modelId }, enqueue);
  assert.equal(store['task:' + inModel].modelId, modelId, 'the chat records its model');
  const next = { ...fresh, turnId:crypto.randomUUID(), parent:store['task:' + inModel].turns.at(-1).id };
  await assert.rejects(queueConversation(inModel, { ...next, modelId:crypto.randomUUID() }, enqueue), /different model/);
  store['model:' + modelId] = { ...store['model:' + modelId], status:'deleted' };
  await assert.rejects(queueConversation(crypto.randomUUID(), { ...fresh, turnId:crypto.randomUUID(), modelId }, enqueue), /Model not found/);
}
console.log('model chat admission ok');

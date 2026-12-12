import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';

const conversationId = randomUUID();
const datasetId = randomUUID();
const taskKey = 'task:' + conversationId;
const records = {
  ['dataset:' + datasetId]: {
    id: datasetId,
    name: 'fixture.csv',
    columns: ['date', 'product', 'quantity'].map((name) => ({ name })),
  },
};
const mockLib = (name, namedExports) => mock.module('../../lib/' + name + '.mjs', { namedExports });
mockLib('actors', {
  state: async () => structuredClone(records),
  save: async (key, value) => {
    records[key] = structuredClone(value);
  },
});
mockLib('health', {
  health: async () => ({
    machine: {
      platform: 'darwin',
      arch: 'arm64',
      memoryGB: 32,
      freeDiskGB: 100,
      availableMemoryGB: 20,
    },
  }),
});
mockLib('tool-setup', {
  setupAvailability: async () => ({ modelCached: true, runtimeReady: true }),
  prepareTraining: assert.fail,
});
mockLib('managed-python', {
  managedRuntimeStatus: async () => ({ ready: true, spec: { id: 'test-runtime' } }),
});
mockLib('tool-artifacts', {
  fileIdentity: async () => ({ sha256: sourceHash }),
  trainingModel: { repository: 'test', revision: 'test' },
  smallTrainingModel: { repository: 'small-test', revision: 'test' },
  mlxBaseFor: () => null, reviewedBase: model => model, trainingBaseFor: model => model,
  writeTrainingModelRecord: async () => ({ fingerprint: 'test' }),
  bindToolArtifacts: async () => ({ base: { fingerprint: 'test' } }),
});
let sourceHash = 'original',
  attempts = 0,
  checksPassed = false,
  inferCalls = 0;
mockLib('finetune', {
  runFineTune: async (_job, _signal, _progress, options) => {
    attempts++;
    const cases = options.data.final.map((c) => ({ ...c, passed: checksPassed, plan: c.expected }));
    const candidate = { score: checksPassed ? cases.length : 0, cases };
    return {
      selected: 'baseline',
      total: cases.length,
      baseline: candidate,
      adapted: candidate,
      gate: { weights: { nonzeroLoRABParameters: 10 } },
    };
  },
});
mockLib('bound-inference', {
  inferBoundPlan: async () => {
    inferCalls++;
    return { plan: { action: 'unsupported' } };
  },
});
const { queueConversation, runConversation } = await import('../../lib/conversations.mjs');
const enqueue = async (kind, taskId, payload) => {
  const job = { id: randomUUID(), kind, taskId, payload, status: 'queued' };
  records['job:' + job.id] = job;
  return job;
};
const input = {
  turnId: randomUUID(),
  parent: null,
  datasetId,
  request: 'A question',
  allowSetup: false,
};
const submit = (overrides = {}) =>
  queueConversation(conversationId, { ...input, ...overrides }, enqueue);
const run = (job, signal = new AbortController().signal) =>
  runConversation(job, signal, async () => {});
const [first, duplicate] = await Promise.all([submit(), submit()]);
assert.equal(first.id, duplicate.id);
await assert.rejects(submit({ turnId: randomUUID() }), /still running/);
await assert.rejects(submit({ request: 'Something else' }), /another message/);
await assert.rejects(run(first), /checks did not pass/);
assert.equal(inferCalls, 0);
assert.equal(records[taskKey].turns.length, 0);
assert.equal(records[taskKey].prepared, undefined);
first.status = 'failed';
checksPassed = true;
const retry = await submit({ turnId: randomUUID() });
await run(retry);
retry.status = 'ready';
assert.equal(records[taskKey].turns.length, 1);
await run(retry);
assert.equal(inferCalls, 1);
await assert.rejects(submit({ turnId: randomUUID() }), /conversation changed/);
const next = await submit({ turnId: randomUUID(), parent: retry.payload.turnId });
await assert.rejects(run(next, AbortSignal.abort()), /abort/i);
assert.equal(records[taskKey].turns.length, 1);
sourceHash = 'replaced';
await assert.rejects(run(next), /CSV changed/);
assert.equal(records[taskKey].turns.length, 1);
sourceHash = 'original';
await run(next);
assert.equal(attempts, 2);
assert.equal(records[taskKey].turns.length, 2);

// File-free turns use the same admission/worker path. A failed check or an
// invalid model response must leave the last successful parent available.
let ready = false, failCheck = true, malformed = false, echo = false;
const textCalls = [];
mockLib('conversation-model', {
  localTextSetup: async kind => {
    assert.equal(kind, 'general');
    return { runtimeReady:ready, modelCached:ready, model:{id:'local',runtime:'ollama'} };
  },
  textModelBinding: async (_job,task)=>({prepared:task.prepared}),
  generateText: async (_job,_model,_binding,brief,signal)=>{
    signal.throwIfAborted();
    textCalls.push(brief);
    const text = brief.request.includes('Cedar') ? 'Join us in Cedar on Tuesday.'
      : brief.request.includes('Friday') ? (failCheck ? 'Join us on Friday.' : 'Join us in Cedar on Friday.')
      : 'Try making a zine.';
    return {value: {text: malformed ? '' : echo && !brief.correction ? brief.request : text},elapsedMs:1};
  },
});
const generalId=randomUUID();
const message={kind:'general',turnId:randomUUID(),parent:null,request:'Suggest a workshop.',allowSetup:false};
const sendGeneral=overrides=>queueConversation(generalId,{...message,...overrides},enqueue);
assert.throws(()=>sendGeneral({datasetId}),/Invalid conversation turn/);
assert.throws(()=>sendGeneral({incoming:'personal email'}),/Invalid conversation turn/);
await assert.rejects(sendGeneral({}),/Approve the local download/);
assert.equal(records['task:'+generalId],undefined);
ready=true;
const failed=await sendGeneral({});
await assert.rejects(run(failed),/model check failed/);
assert.equal(records['task:'+generalId].turns.length,0);
assert.equal(textCalls.some(c=>c.request===message.request),false);
failed.status='failed';
failCheck=false;
const firstText=await sendGeneral({turnId:randomUUID()});
await run(firstText);
firstText.status='ready';
const savedText=structuredClone(records['task:'+generalId]);
assert.equal(savedText.turns[0].answer.text,'Try making a zine.');
assert.equal(savedText.prepared.evidence.total,2);
const follow=await sendGeneral({turnId:randomUUID(),parent:firstText.payload.turnId,request:'Make it a plan.'});
malformed=true;
await assert.rejects(run(follow),/incomplete response/);
assert.deepEqual(records['task:'+generalId],savedText);
assert.deepEqual(textCalls.at(-1).history,[{request:message.request,response:'Try making a zine.'}]);
await assert.rejects(run(follow,AbortSignal.abort()),/abort/i);
assert.deepEqual(records['task:'+generalId],savedText);
follow.status='failed';
malformed=false;
echo=true;
const revise=await sendGeneral({turnId:randomUUID(),parent:firstText.payload.turnId,request:'Make a two-step plan for the workshop.'});
await run(revise);
const revised=records['task:'+generalId].turns.at(-1);
assert.ok(textCalls.at(-1).correction);
assert.equal(revised.modelMs,2);
assert.notEqual(revised.answer.text,revise.payload.request);

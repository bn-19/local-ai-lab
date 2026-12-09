import assert from "node:assert/strict";
import { createActorStub } from "terse-sdk/actors";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
try {
  process.env.TERSE_API_KEY = (
    await readFile(".local-lab/actor-secret", "utf8")
  ).trim();
} catch {}
const d = createActorStub(
  "Device",
  "test-" + randomUUID(),
  ["read", "enqueue", "reserve", "finish", "cancel", "reconcile"].map(
    (name) => ({ name, result: "value" }),
  ),
);
const id = randomUUID();
await d.enqueue(JSON.stringify({ id }));
await d.enqueue(JSON.stringify({ id }));
assert.equal(JSON.parse(await d.read()).queue.length, 1);
const one = JSON.parse(await d.reserve("owner", "attempt-one"));
assert.equal(one.id, id);
assert.equal(JSON.parse(await d.reserve("owner", "attempt-one")).id, id);
assert.equal(await d.reserve("other", "attempt-two"), "null");
await assert.rejects(d.finish("attempt-two", "{}"), /Stale attempt/);
assert.equal(JSON.parse(await d.read()).active.attempt, "attempt-one");
await d.cancel(id);
assert.equal(JSON.parse(await d.read()).active.cancel, true);
await d.finish("attempt-one", '{"status":"cancelled"}');
await d.finish("attempt-one", '{"status":"cancelled"}');
const late = randomUUID();
await d.cancel(late);
await d.enqueue(JSON.stringify({id:late}));
assert.equal(await d.reserve("owner","after-cancel"),"null",'cancel before delivery must prevent execution');
const deferred = randomUUID();
await d.enqueue(JSON.stringify({ id: deferred, notBefore: Date.now() + 1800 }));
assert.equal(await d.reserve("owner", "too-soon"), "null");
await new Promise((r) => setTimeout(r, 2500));
const state = JSON.parse(await d.read());
assert.ok(state.alarms >= 1);
assert.equal(JSON.parse(await d.reserve("owner", "after-alarm")).id, deferred);
await d.finish("after-alarm", '{"status":"ready"}');

const planId=randomUUID(), otherModel=randomUUID(), reportId=randomUUID(), reuseId=randomUUID();
for (const job of [
  {id:planId,kind:'trend-plan'},
  {id:otherModel,kind:'conversation-turn',payload:{confirmedOperation:'monthly-sum'}},
  {id:reportId,kind:'trend-calculate',payload:{fromCsv:true,confirmedOperation:'monthly-sum'}},
  {id:reuseId,kind:'trend-calculate',payload:{reuseToolId:'saved-tool'}},
]) await d.enqueue(JSON.stringify(job));
assert.equal(JSON.parse(await d.reserve('owner','background')).id,planId);
assert.equal(JSON.parse(await d.reserve('owner','report',true)).id,reportId);
assert.equal(await d.reserve('owner','second-report',true),'null');
assert.equal(await d.reserve('owner','second-model'),'null');
await d.cancel(reportId);
const concurrent=JSON.parse(await d.read());
assert.equal(concurrent.active.cancel,false);
assert.equal(concurrent.activeReport.cancel,true);
await d.finish('report','{"status":"cancelled"}');
assert.equal(JSON.parse(await d.reserve('owner','reuse',true)).id,reuseId);
await d.finish('reuse','{"status":"ready"}');
assert.equal(await d.reserve('owner','no-model-in-report-slot',true),'null');
await d.finish('background','{"status":"ready"}');
assert.equal(JSON.parse(await d.reserve('owner','next-model')).id,otherModel);
await d.finish('next-model','{"status":"ready"}');

const backgroundProfile=randomUUID(), foregroundProfile=randomUUID(), interruptingReply=randomUUID();
await d.enqueue(JSON.stringify({id:backgroundProfile,kind:'profile-adapt'}));
await d.enqueue(JSON.stringify({id:foregroundProfile,kind:'conversation-turn'}));
assert.equal(JSON.parse(await d.reserve('owner','profile-foreground')).id,foregroundProfile);
await d.finish('profile-foreground','{"status":"ready"}');
assert.equal(JSON.parse(await d.reserve('owner','profile-background')).id,backgroundProfile);
await d.enqueue(JSON.stringify({id:interruptingReply,kind:'conversation-turn'}));
assert.equal(JSON.parse(await d.read()).active.cancel,true);
assert.equal(await d.reserve('owner','no-overlap'),'null');
await d.finish('profile-background','{"status":"cancelled"}');
assert.equal(JSON.parse(await d.reserve('owner','profile-reply')).id,interruptingReply);
await d.finish('profile-reply','{"status":"ready"}');

const idleCheck = randomUUID(), followUp = randomUUID();
await d.enqueue(JSON.stringify({ id:idleCheck, kind:'model-check' }));
await d.enqueue(JSON.stringify({ id:followUp, kind:'conversation-turn' }));
assert.equal(JSON.parse(await d.reserve('owner','interactive')).id,followUp);
await d.finish('interactive','{"status":"ready"}');
assert.equal(JSON.parse(await d.reserve('owner','idle-check')).id,idleCheck);
await d.finish('idle-check','{"status":"ready"}');

const project=createActorStub('Project','test-'+randomUUID(),['put','read','updateTrend'].map(name=>({name,result:'value'})));
const taskId=randomUUID(), result={taskId,jobId:reportId,total:250}, review={jobId:planId,plan:{intent:'clarify'}};
await project.put('task:'+taskId,JSON.stringify({id:taskId,kind:'trend',trendDraft:{confirmedOperation:'monthly-sum'}}));
await project.updateTrend(taskId,JSON.stringify({result}));
await project.updateTrend(taskId,JSON.stringify({review}));
for (const status of ['failed','cancelled','interrupted']) {
  await project.updateTrend(taskId,JSON.stringify({kind:'trend-plan',status,error:'Model setup stopped'}));
}
const projectState=JSON.parse(await project.read()),saved=projectState['task:'+taskId];
assert.equal(saved.status,'ready');assert.equal(saved.error,null);
assert.deepEqual(saved.trendReview,review);assert.deepEqual(saved.trendResult,result);
assert.deepEqual(projectState['trendResult:'+reportId],result);
console.log(
  JSON.stringify({
    passed: true,
    duplicateEnqueuePrevented: true,
    exclusiveReservation: true,
    foregroundBeforeEligibleModelCheck: true,
    lateResultFenced: true,
    cancellation: true,
    alarmCount: state.alarms,
    concurrentConfirmedReportAndExclusiveModel:true,
    backgroundCompletionAndFailurePreserveReport:true,
    actorId: d.id ?? "isolated test actor",
  }),
);

import {mock}from'node:test';import assert from'node:assert/strict';
const id='0e2e9af8-8fc0-4dec-8ac9-406f3d356965',review='b8726b27-cf1b-4e16-97d5-a674ea829f88',dataset={id:'90a92919-f759-407e-b430-91063575c131',columns:['Date','Amount'].map(name=>({name}))};let s={['task:'+id]:{id,kind:'trend',datasetId:dataset.id,trendReview:{jobId:review,version:'monthly-trend-v1',sourceSHA256:'fixed',plan:{intent:'monthly_total'}}},['dataset:'+dataset.id]:dataset};mock.module('../../lib/actors.mjs',{namedExports:{state:async()=>structuredClone(s),save:async()=>{},device:{},project:{updateTrend:async()=>{}}}});
const {queueTrendCalculation}=await import('../../lib/trend-tasks.mjs');const definition={dateColumn:'Date',dateFormat:'iso',start:'2026-01-01',end:'2026-05-01',valueMode:'column',amountColumn:'Amount',quantityColumn:null,priceColumn:null,categoryColumn:null,excludedCodes:[],refunds:'include',metricLabel:'Revenue'},input={reviewJobId:review,definition,confirm:true};let calls=0;const enqueue=async(kind,taskId,payload)=>{calls++;const j={id:'job',taskId,kind,payload,status:'queued'};s['job:job']=j;return j;};await assert.rejects(queueTrendCalculation(id,{...input,confirm:false},enqueue),/confirm/);const [a,b]=await Promise.all([queueTrendCalculation(id,input,enqueue),queueTrendCalculation(id,input,enqueue)]);assert.equal(a.id,b.id);assert.equal(calls,1);await queueTrendCalculation(id,input,enqueue);assert.equal(calls,1);await assert.rejects(queueTrendCalculation(id,{...input,definition:{...definition,end:'2026-06-01'}},enqueue),/already queued/);s['job:job'].status='failed';await queueTrendCalculation(id,input,enqueue);assert.equal(calls,2);console.log('Consent, coalescing, persisted idempotency and failed-job retry passed');

const {runTrendCalculation}=await import('../../lib/trend-tasks.mjs');
const task=s['task:'+id], originalReview=task.trendReview;
task.trendDraft={version:originalReview.version,sourceSHA256:'fixed'};
delete task.trendReview;
delete s['job:job'];
s['job:'+review]={id:review,taskId:id,kind:'trend-plan',status:'running'};
const early={...input,fromCsv:true};
await assert.rejects(queueTrendCalculation(id,{...early,confirm:false},enqueue),/confirm/);
await assert.rejects(queueTrendCalculation(id,{...early,reviewJobId:'another-task'},enqueue),/question check/);
await assert.rejects(queueTrendCalculation(id,{...early,definition:{...definition,amountColumn:'Missing'}},enqueue),/existing CSV column/);
const [first,retry]=await Promise.all([queueTrendCalculation(id,early,enqueue),queueTrendCalculation(id,early,enqueue)]);
assert.equal(first.id,retry.id);
assert.deepEqual(first.payload,{reviewJobId:review,fromCsv:true,sourceSHA256:'fixed',definition});
const execute=()=>runTrendCalculation(first,new AbortController().signal,async()=>{});
await assert.rejects(execute(),/question check did not complete/);
s['job:'+review].status='ready';
task.trendReview={...originalReview,plan:{intent:'clarify'}};
await assert.rejects(execute(),/clarification/);
await assert.rejects(queueTrendCalculation(id,early,enqueue),/clarification/);
task.trendReview={...originalReview,sourceSHA256:'changed'};
await assert.rejects(execute(),/CSV changed/);
s['job:'+review].status='cancelled';
await assert.rejects(queueTrendCalculation(id,early,enqueue),/question check/);

// A completed interpretation can suggest another value. The approved definition still controls the arithmetic.
const {mkdir,writeFile}=await import('node:fs/promises');
const {createHash}=await import('node:crypto');
const csv='Date,Amount,Fees\n2026-01-02,100,2\n2026-02-02,130,3\n';
await mkdir('.local-lab/data',{recursive:true});
await writeFile('.local-lab/data/'+dataset.id+'.csv',csv);
const source=createHash('sha256').update(csv).digest('hex');
s['dataset:'+dataset.id].columns.push({name:'Fees'});
s['job:'+review].status='ready';
task.trendDraft.sourceSHA256=source;
task.trendReview={...originalReview,sourceSHA256:source,model:{revision:'verified-fixture'},plan:{intent:'monthly_total',amountColumn:'Amount'}};
delete s['job:job'];
const explicit=await queueTrendCalculation(id,{...early,definition:{...definition,amountColumn:'Fees',metricLabel:'Fees'}},enqueue);
const finished=await runTrendCalculation(explicit,new AbortController().signal,async()=>{});
assert.equal(finished.total,5);assert.equal(finished.definition.amountColumn,'Fees');
assert.equal(finished.definitionSource,'csv-confirmation');assert.deepEqual(finished.model,task.trendReview.model);
s['job:'+review].status='cancelled';
await assert.rejects(runTrendCalculation(explicit,new AbortController().signal,async()=>{}),/question check did not complete/);

delete s['job:job'];
delete task.trendReview;
const monthly={...early,confirmedOperation:'monthly-sum'};
await assert.rejects(queueTrendCalculation(id,monthly,enqueue),/explicitly confirm/);
task.trendDraft.confirmedOperation='monthly-sum';
await assert.rejects(queueTrendCalculation(id,{...monthly,confirm:false},enqueue),/explicitly confirm/);
await assert.rejects(queueTrendCalculation(id,{...monthly,confirmedOperation:'forecast'},enqueue),/explicitly confirm/);
s['job:'+review].status='running';
const [immediate,duplicate]=await Promise.all([queueTrendCalculation(id,monthly,enqueue),queueTrendCalculation(id,monthly,enqueue)]);
assert.equal(immediate,duplicate);
for (const status of ['running','failed','cancelled','ready']) {
  s['job:'+review].status=status;
  if(status==='ready')task.trendReview={...originalReview,plan:{intent:'clarify'}};
  const result=await runTrendCalculation(immediate,new AbortController().signal,async()=>{});
  assert.equal(result.total,230);assert.equal(result.model,null);assert.equal(result.modelMs,null);
  assert.equal(result.backgroundPlanJobId,review);assert.equal(result.reviewJobId,null);
}
await writeFile('.local-lab/data/'+dataset.id+'.csv',csv+'2026-02-03,12,2\n');
await assert.rejects(runTrendCalculation(immediate,new AbortController().signal,async()=>{}),/CSV changed/);

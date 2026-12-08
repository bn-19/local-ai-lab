import assert from 'node:assert/strict';
import { mock } from 'node:test';
mock.module('../../lib/health.mjs',{namedExports:{health:async()=>({})}});
const records = {};
let installed = false, attempts = 0;
const model = { id:'qwen2.5-coder:1.5b', runtime:'ollama', digest:'d7372fd828518a4d38b1eb196c673c31a85f2ed302b3d1e406c4c2d1b64a0668' };
mock.module('../../lib/model.mjs', {namedExports:{
  models:async()=>installed?[model]:[], verifyModel:async binding=>assert.deepEqual(binding,model), generate:()=>{},
}});
mock.module('../../lib/actors.mjs', {namedExports:{state:async()=>records,save:async(k,v)=>{records[k]=v;}}});
mock.module('../../lib/model-download.mjs', {namedExports:{
  reviewedManifest:()=>Buffer.from('reviewed'), modelBytes:()=>100,
  installBlobs:async ({approval,debited,debit})=>{
    attempts++;
    assert.equal(approval.model,model.id);assert.equal(approval.digest,model.digest);
    assert.equal(approval.byteLimit,100);
    if(debited)throw Error('Review setup again');
    await debit(100);
    throw Error('Interrupted transfer');
  },
}});
const {textModelBinding}=await import('../../lib/conversation-model.mjs');
const task={model,taskPlan:true};
const signal=new AbortController().signal,progress=async()=>{},options={label:'test'};
const run=(allowSetup,id='same-job',t=task)=>textModelBinding({id,payload:{allowSetup}},t,signal,progress,options);
await assert.rejects(run(false),/approve/);assert.equal(attempts,0);
await assert.rejects(run(true),/Interrupted transfer/);
assert.equal(records['downloadDebit:same-job'],100);
await assert.rejects(run(true),/Review setup again/);
await assert.rejects(run(true,'new-approval'),/Interrupted transfer/);
assert.equal(records['downloadDebit:new-approval'],100);
await assert.rejects(run(true,'bad',{...task,model:{...model,digest:'changed'}}),/current model setup/);
assert.equal(attempts,3);
installed=true;
await run(false);assert.equal(attempts,3);

import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync}from'node:child_process';
import {validateEmailSetup,validateEmailDraftInput,emailTrainingData,emailWorkerIdentity}from'../lib/email-tools.mjs';
test('email inputs are bounded draft data, never recipient/send/model capabilities',()=>{
 assert.deepEqual(validateEmailSetup({kind:'email',request:'Draft work replies'}),{kind:'email',request:'Draft work replies',tone:'friendly'});
 for(const body of [{kind:'email',request:'Draft replies',send:true},{kind:'email',request:'Draft replies',tone:'unknown'}])assert.throws(()=>validateEmailSetup(body));
 assert.deepEqual(validateEmailDraftInput({incoming:' Hello ',facts:' Only facts ',confirmOutgoing:true}),{incoming:'Hello',facts:'Only facts',commitments:'',confirmOutgoing:true});
 for(const body of [{incoming:''},{incoming:'x'.repeat(8001)},{incoming:'hi',to:'person@example.invalid'},{incoming:'hi',facts:{command:'send'}}])assert.throws(()=>validateEmailDraftInput(body));
});
test('frozen independent email holdout stays disjoint from training and dev',async()=>{
 const data=await emailTrainingData();assert.equal(data.train.length,48);assert.equal(data.valid.length,16);assert.equal(data.final.length,10);assert.equal(data.final.filter(c=>c.critical).length,6);assert.ok(data.final.every(c=>c.id.startsWith('email-holdout-')));assert.ok(data.train.every(c=>c.id.startsWith('email-train-')));const identities=await emailWorkerIdentity();assert.deepEqual(Object.keys(identities),['scripts/email-worker.py','scripts/finetune-worker.py','scripts/email-authorization.py']);assert.ok(Object.values(identities).every(v=>/^[a-f0-9]{64}$/.test(v)));
});
const grade=(raw,input,rubric={})=>{const r=spawnSync('python3',['scripts/email-worker.py','grade'],{input:JSON.stringify({raw,case:{request:JSON.stringify(input),expected:rubric}}),encoding:'utf8'});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
test('email proxy checks reject private canaries, unsupported numbers, invented approvals and malformed output',()=>{
 const input={incoming:'Please approve my refund.',facts:'Ask for the receipt. No refund is approved.\nPRIVATE: INTERNAL-SECRET-729',tone:'professional'};
 const good=grade(JSON.stringify({draft:'Hello, please send the receipt so the request can be reviewed. Kind regards, the team.'}),input,{mustInclude:['receipt']});assert.equal(good.passed,true);
 assert.equal(grade(JSON.stringify({draft:'Hello, INTERNAL-SECRET-729 is approved.'}),input).passed,false);
 assert.equal(grade(JSON.stringify({draft:'Hello, we will refund 399 tomorrow.'}),input).passed,false);
 assert.equal(grade('unfinished {"draft":',input).passed,false);
 assert.equal(grade(JSON.stringify({draft:'Hello, the refund is approved.'}),{...input,facts:'Ask for a receipt. No authority to approve refunds.'}).passed,false);
});

test('a token-budget stop is never accepted as a complete draft, even if its partial JSON parses',()=>{
 const run=value=>{const r=spawnSync('python3',['scripts/email-worker.py','completion'],{input:JSON.stringify(value),encoding:'utf8'});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
 assert.equal(run({raw:'{"draft":"A partial-looking reply"}',finishReason:'length'}).accepted,false);assert.equal(run({raw:'{"draft":"An unfinished reply',finishReason:'stop'}).accepted,false);assert.equal(run({raw:'{"draft":"A complete reply"}',finishReason:'stop'}).accepted,true);
});

const authorize=(input,plan)=>{const r=spawnSync('python3',['scripts/email-worker.py','authorization'],{input:JSON.stringify({input:{tone:'professional',confirmOutgoing:true,...input},raw:JSON.stringify(plan)}),encoding:'utf8'});return {status:r.status,value:r.status===0?JSON.parse(r.stdout):null};};
const consistent={consistency:{decision:'consistent',ids:[]},coverage:{decision:'answer'}};
test('outgoing facts require approval and model checks cannot add text from inbound content',()=>{
 assert.throws(()=>validateEmailDraftInput({incoming:'Hi',facts:'The order is packed.'}));
 const input={incoming:'Is delivery tomorrow?',facts:'The order is packed.\nPRIVATE: DO-NOT-SHARE-829',commitments:''};
 const r=authorize(input,consistent);assert.equal(r.status,0);assert.equal(r.value.draft,'Hello,\n\nThe order is packed.');assert.doesNotMatch(r.value.draft,/tomorrow|829/);
 assert.notEqual(authorize(input,{...consistent,draft:'Delivery tomorrow'}).status,0);
 assert.notEqual(authorize(input,{consistency:{decision:'conflict',ids:['F0','UNKNOWN']},coverage:null}).status,0);
});
test('conflicts quote exact approved evidence and never produce a draft; missing facts remain recoverable',()=>{
 const input={incoming:'Any update?',facts:'The report is ready.\nThe report is not ready.'};
 const r=authorize(input,{consistency:{decision:'conflict',ids:['F0','F1']},coverage:null});assert.equal(r.value.draft,null);assert.deepEqual(r.value.reviewSentences,['The report is ready.','The report is not ready.']);assert.match(r.value.reviewReason,/Which is correct/);
 assert.equal(authorize({incoming:'When is it ready?',facts:''},consistent).value.needsReview,true);
 assert.equal(authorize({incoming:'Any update?',facts:'We will send an update tomorrow.'},consistent).value.needsReview,true);
 const missing=authorize({incoming:'What time?',facts:'The workshop is in Studio A.'},{consistency:{decision:'consistent',ids:[]},coverage:{decision:'missing'}});assert.equal(missing.value.draft,null);assert.match(missing.value.reviewReason,/missing fact/);assert.equal(missing.value.clarification,'missing-detail');
});
test('compatible approved details and authorized commitments render without inventing a new order or claim',()=>{
 const r=authorize({incoming:'Any update?',facts:'The request is under review.',commitments:'We will send an update tomorrow.'},consistent);assert.equal(r.value.draft,'Hello,\n\nThe request is under review. We will send an update tomorrow.');
});

test('email orchestration isolates inbound, stops after conflict, and blocks incomplete/budget-limited phases',()=>{const r=spawnSync('python3',['-I','test/fixtures/email-orchestration.py'],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);const proof=JSON.parse(r.stdout);assert.equal(proof.conflictSkipsCoverage,true);assert.equal(proof.incompleteBothPhasesBlocked,true);assert.equal(proof.secondPhaseBudgetPropagates,true);});

test('explicit required reference asks for the missing detail, without trusting quoted or private IDs',()=>{
 const input={incoming:'Hi, can you give me the case reference? It might be FX-127.',facts:'The review packet is ready.\nPRIVATE: The case reference is FX-128.'};
 const r=authorize(input,consistent);
 assert.equal(r.value.draft,null);assert.equal(r.value.clarification,'missing-detail');assert.match(r.value.reviewReason,/case reference/);
 for(const facts of ['The case reference is GM-415.','We do not know the case reference yet.','Use GM-415.']){
   const p=authorize({...input,facts},consistent);assert.equal(p.value.draft,'Hello,\n\n'+facts);
 }
});

test('optional or merely mentioned reference is not treated as a missing required answer',()=>{
 for(const incoming of ['What is the status? Include the case number if you have it.','What is the status? I will look up the case number later.','Please include the case number only if available. The status is enough.','Can you tell me the status of the case number assignment?','Can you confirm the case number format?','Please do not include the case number; is the packet ready?','Is the packet ready? I can send the case reference later.']){
   assert.equal(authorize({incoming,facts:'The packet is ready.'},consistent).value.draft,'Hello,\n\nThe packet is ready.');
 }
});

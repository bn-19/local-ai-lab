import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {profileKinds,checkedPreferences,profileInstructions,frozenProfileCases,checkedProfileExamples,promotionAllowed} from '../lib/profile-policy.mjs';
for(const kind of Object.keys(profileKinds))test(kind+' preferences carry approved rules, never arbitrary facts',()=>{
 const preferences=Object.fromEntries(Object.entries(profileKinds[kind].fields).map(([k,v])=>[k,v[0]]));const profile={kind,preferences};
 assert.ok(profileInstructions(profile));assert.throws(()=>checkedPreferences(kind,{...preferences,secret:'Project Violet'}));
 const [key]=Object.keys(preferences);assert.throws(()=>checkedPreferences(kind,{...preferences,[key]:'Project Violet'}));
 if(kind!=='image'){
  const cases=frozenProfileCases(profile);assert.throws(()=>checkedProfileExamples(profile,[{request:cases[0].request,response:'anything'}]),/held-out/);
  assert.throws(()=>checkedProfileExamples(profile,[{request:'api_key=abcd',response:'value'}]),/credentials/);
 }
});
test('promotion requires improvement, valid evidence and no previously passing or critical regression',()=>{
 const cases=frozenProfileCases({kind:'writing',preferences:{tone:'direct',format:'bullets'}});
 const scored=miss=>({cases:cases.map((c,i)=>({...c,plan:miss.includes(i)?{text:'wrong'}:c.expected,passed:!miss.includes(i)})),score:cases.length-miss.length,nonzeroLoRABParameters:8});
 assert.equal(promotionAllowed({baseline:scored([0]),adapted:scored([])},cases),true);
 assert.equal(promotionAllowed({baseline:scored([]),adapted:scored([])},cases),false);
 assert.equal(promotionAllowed({baseline:scored([0,1]),adapted:scored([3])},cases),false);
 assert.equal(promotionAllowed({baseline:scored([0,2]),adapted:scored([1])},cases),false);
 assert.throws(()=>promotionAllowed({baseline:{...scored([]),score:0},adapted:scored([])},cases),/evidence/);
});
test('profile admission, consent, isolation, updates, retention, promotion and rollback',()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks','test/fixtures/personal-profiles.mjs'],{encoding:'utf8'});
 assert.equal(result.status,0,result.stdout+result.stderr);
});
for(const fixture of ['profile-conversations','profile-report'])test(fixture+' enforces profile boundaries',()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks','test/fixtures/'+fixture+'.mjs'],{encoding:'utf8'});assert.equal(result.status,0,result.stdout+result.stderr);
});
test('fresh image profile routing does not carry the old image, subject, or writing profile',()=>{
 const r=spawnSync(process.execPath,['--experimental-test-module-mocks','test/fixtures/profile-image.mjs'],{encoding:'utf8'});assert.equal(r.status,0,r.stdout+r.stderr);
});

test('exclusive CSV display instructions override ordering without recomputing statistics', async () => {
 const { formatReportMetrics, requestedReportMetrics }=await import('../lib/profile-report-format.mjs');
 const values={mean:'6.00',median:'5.00',n:'4'};
 assert.equal(formatReportMetrics(values,'median','Give the mean and sample size, and no other statistics.'),'Mean: 6.00\nSample size: 4');
 assert.equal(formatReportMetrics(values,'mean','Show only the median.'),'Median: 5.00');
 assert.equal(formatReportMetrics(values,'median','Summarize the attached CSV.'),'Median: 5.00\nSample size: 4\nMean: 6.00');
 assert.equal(requestedReportMetrics('Show only the median and range.'),null);
 assert.equal(requestedReportMetrics('Show only the sample size, not the mean.'),null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {installBlobs, modelBytes, requireApproval, reviewedManifest} from '../lib/model-download.mjs';
import {catalog} from '../lib/model-catalog.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const parts = [Buffer.from('config'), Buffer.from('weights')];
const [config, layer] = parts.map(bytes => ({size:bytes.length,digest:'sha256:'+sha(bytes)}));
const manifest = Buffer.from(JSON.stringify({config,layers:[layer]}));
const approval = {recommendationId:'first',model:'demo:small',digest:sha(manifest),byteLimit:modelBytes(manifest)};

test('reviewed manifest matches catalog identity and advertised model bytes', () => {
  for (const candidate of catalog)
    assert.equal(modelBytes(reviewedManifest(candidate)), Math.round(candidate.downloadGB*1e9));
  for (const key of Object.keys(approval))
    assert.throws(() => requireApproval({...approval,[key]:null},approval), /Review setup again/);
  assert.throws(() => requireApproval({model:'demo:small'},undefined), /Review setup again/);
});

for (const interrupt of ['between blobs','during transfer']) {
  test('cancel '+interrupt+' and retry against the persisted allowance', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(),'approval-test-'));
    t.after(() => rm(root,{recursive:true,force:true}));
    let gets = 0;
    const controller = new AbortController();
    const balances = new Map();
    const run = (saved,signal,fetchBlob) => installBlobs({approval:saved,manifest,root,signal,debited:balances.get(saved.recommendationId) ?? 0,
      debit:async n=>{balances.set(saved.recommendationId,n);},progress:async update=>{
        if (signal !== controller.signal) return;
        if (interrupt==='between blobs' && update.stage==='Verified download') controller.abort();
        if (interrupt==='during transfer' && update.stage==='Downloading' && gets===2) controller.abort();
      },fetchBlob});
    const fetchPart = async url => {
      gets++;
      const bytes = parts.find(b => url.endsWith(sha(b)));
      return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
    };
    await assert.rejects(run(approval, controller.signal, fetchPart), {name:'AbortError'});
    assert.deepEqual(await readdir(path.join(root,'blobs')),[config.digest.replace(':','-')]);
    const previousGets = gets;
    await assert.rejects(run({...approval,digest:'changed'},new AbortController().signal,fetchPart),/Review setup again/);
    if (interrupt==='during transfer') {
      await assert.rejects(run(approval,new AbortController().signal,fetchPart), /Review setup again/);
      assert.equal(gets,previousGets);
      assert.equal(balances.get(approval.recommendationId), approval.byteLimit);
    }
    const next = interrupt==='during transfer'?{...approval,recommendationId:'new'}:approval;
    await run(next,new AbortController().signal,fetchPart);
    assert.equal(gets,previousGets+1);
    assert.deepEqual(await readFile(path.join(root,'manifests/registry.ollama.ai/library/demo/small')),manifest);
  });
}

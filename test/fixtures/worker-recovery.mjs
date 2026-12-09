import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { accountId, legacyOwner, registerAccount, withAccount } from '../../lib/personal-accounts.mjs';

process.env.LOCAL_LAB_RELAY_ENABLED = '0';
const original = process.cwd();
const tmp = await mkdtemp(path.join(os.tmpdir(), 'local-lab-worker-recovery-'));
process.chdir(tmp);
await mkdir('.local-lab');
const password = 'synthetic-fixture-only';
await registerAccount({name:'Default fixture', password, adoptExisting:true});
const {account:{id:otherOwner}} = await registerAccount({name:'Other fixture', password});
const records = new Map([[legacyOwner, {}], [otherOwner, {}]]);
const state = async () => structuredClone(records.get(accountId()));
const save = async (key, value) => { records.get(accountId())[key] = structuredClone(value); };
const queue = [];
let active = null, retryOnFinish;
const device = {
  read:async () => JSON.stringify({active, queue}),
  enqueue:async item => { queue.push(JSON.parse(item)); },
  reserve:async () => 'null',
  reconcile:async prior => { assert.equal(prior, 'fixture-executor'); assert.equal(active, null); },
  cancel:async id => { const i=queue.findIndex(job=>job.id===id); if (i>=0) queue.splice(i,1); },
  finish:async (attempt, value, proof) => {
    if (retryOnFinish) {
      active = retryOnFinish;
      retryOnFinish = undefined;
    }
    if (attempt !== active.attempt) throw Error('Stale attempt fenced');
    assert.deepEqual(JSON.parse(proof),{executor:active.executor,processes:active.processes ?? null});
    const saved = records.get(active.accountId ?? legacyOwner)['job:' + active.id];
    assert.equal(saved.status, 'interrupted', 'persist a terminal job before releasing the slot');
    assert.equal(JSON.parse(value).status, 'interrupted');
    assert.ok(saved.finishedAt > 0);
    active = null;
  },
};
mock.module('../../lib/actors.mjs', {namedExports:{state, save, device, project:{}}});
const deadExecutor = spawn(process.execPath, ['-e', ''], {stdio:'ignore'});
await once(deadExecutor, 'exit');
const executor = {pid:deadExecutor.pid, executor:'fixture-executor'};
const refusingConnection = async () => { throw Error('Fixture refusal', {cause:{code:'ECONNREFUSED'}}); };
const oldFetch = globalThis.fetch;
let sequence = 0, child;
const recover = () => import('../../scripts/recover.mjs?attempt=' + ++sequence);
try {
  globalThis.fetch = refusingConnection;
  await writeFile('.local-lab/executor.json', JSON.stringify(executor));
  const {editProfile} = await import('../../lib/personal-profiles.mjs');
  for (const owner of [legacyOwner, otherOwner]) {
    const other = owner === legacyOwner ? otherOwner : legacyOwner;
    const beforeOther = structuredClone(records.get(other));
    const profileId = crypto.randomUUID();
    const jobId = crypto.randomUUID();
    const key = 'job:' + jobId;
    const profile = {
      id:profileId, kind:'writing', revision:1, adaptationEnabled:true, activeVersion:'original',
      preferences:{tone:'direct',format:'paragraph'}, examples:Array.from({length:6}, (_,i)=>({request:'Synthetic request '+i,response:'Synthetic answer '+i})),
    };
    const job = {id:jobId, kind:'profile-adapt', payload:{profileId, revision:1}, status:'running',
      ...(owner === legacyOwner ? {} : {accountId:owner})};
    records.get(owner)['profile:' + profileId] = profile;
    records.get(owner)[key] = job;
    active = {...job, executor:executor.executor, attempt:crypto.randomUUID()};
    const marker = '.local-lab/finetune-active.json';
    if (owner === legacyOwner) {
      await assert.rejects(recover(), /without a process marker/);
      assert.equal(records.get(owner)[key].status,'running');
      await writeFile(marker, JSON.stringify({pid:deadExecutor.pid, jobId}));
    } else {
      const launch = crypto.randomUUID();
      active.processes = {[launch]:null};
      child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {detached:true,stdio:'ignore'});
      await once(child, 'spawn');
      // Model the crash after spawn but before Device receives the PID.
      await assert.rejects(recover(), /cleanup could not be confirmed/);
      process.kill(-child.pid,0);
      assert.equal(records.get(owner)[key].status,'running');
      active.processes[launch] = child.pid;
      await assert.rejects(recover(), /cleanup could not be confirmed/);
      assert.equal(active.id,jobId);
      assert.equal(records.get(owner)[key].status,'running');
      const ended = once(child,'exit');
      child.kill();
      await ended;
      child = null;
      const previous = active;
      retryOnFinish = {...active, id:crypto.randomUUID(), executor:'new-runner', attempt:crypto.randomUUID(), processes:{[crypto.randomUUID()]:null}};
      await writeFile(marker, JSON.stringify({jobId:retryOnFinish.id, pid:deadExecutor.pid}));
      await assert.rejects(recover(), /Stale attempt fenced/);
      assert.equal(active.executor,'new-runner');
      assert.equal(JSON.parse(await readFile(marker,'utf8')).jobId,active.id);
      assert.deepEqual(Object.values(active.processes),[null]);
      active = previous;
    }
    await recover();
    assert.equal(active,null);
    assert.ok(await readFile(marker,'utf8'),'recovery leaves shared legacy paths intact');
    await unlink(marker);
    assert.deepEqual(records.get(other),beforeOther);
    const retried = await withAccount(owner, () => editProfile(profileId,{approved:true,revision:1,action:'train'},
      async (kind,taskId,payload) => {
        const next = {id:crypto.randomUUID(),kind,taskId,payload,accountId:accountId(),status:'queued'};
        await save('job:' + next.id,next);
        return next;
      }, assert.fail));
    assert.notEqual(retried.lastJobId,jobId);
    const retryKey = 'job:' + retried.lastJobId;
    assert.equal(records.get(owner)[retryKey].payload.profileId,profileId);
    assert.deepEqual(records.get(other),beforeOther);
    // Leave the startup fixture free to exercise only model-check dispatch.
    delete records.get(owner)[retryKey];
  }

  const now = Date.now();
  const makeCheck = (owner, delta, trigger) => ({
    id:crypto.randomUUID(), taskId:crypto.randomUUID(), kind:'model-check', accountId:owner, status:'queued',
    payload:{capability:'general-text', ...(trigger ? {trigger} : {})},
    transport:'local-durable', viaRelay:false, createdAt:now, notBefore:now+delta,
  });
  const ambiguous = makeCheck(otherOwner,15001);
  const explicit = makeCheck(legacyOwner,0);
  const marked = makeCheck(otherOwner,15001,'user-v1');
  for (const job of [ambiguous, explicit, marked]) records.get(job.accountId)['job:' + job.id] = job;

  const worker = await import('../../lib/jobs.mjs');
  await worker.initializeWorker();
  try {
    assert.equal(records.get(otherOwner)['job:' + ambiguous.id].status,'queued');
    assert.equal(records.get(legacyOwner)['job:' + explicit.id].status,'queued');
    assert.deepEqual(queue.map(job=>job.id),[explicit.id,ambiguous.id,marked.id]);
    const {queueModelCheck}=await import('../../lib/conversation-model-checks.mjs');
    const conversation = id => ({id, recipeKind:'general', turns:[{}], taskPlan:{modelCheck:{capability:'general-text'}}});
    records.get(otherOwner)['task:' + ambiguous.taskId]=conversation(ambiguous.taskId);
    const same = await withAccount(otherOwner,()=>queueModelCheck(ambiguous.taskId,assert.fail));
    assert.equal(same.id,ambiguous.id);
    const newId=crypto.randomUUID();
    records.get(otherOwner)['task:' + newId]=conversation(newId);
    await withAccount(otherOwner,()=>queueModelCheck(newId,async (kind, taskId, payload)=>{
      assert.equal(kind,'model-check');
      assert.equal(taskId,newId);
      assert.deepEqual(payload,{capability:'general-text',trigger:'user-v1'});
    }));
  } finally {
    await worker.stopWorker();
  }
} finally {
  if (child) {
    const ended = once(child,'exit');
    child.kill();
    await ended;
  }
  globalThis.fetch = oldFetch;
  process.chdir(original);
  await rm(tmp,{recursive:true,force:true});
}

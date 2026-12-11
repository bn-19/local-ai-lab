// Real Project and Device serialization. No worker, storage bytes or model are run.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mock } from 'node:test';
import ts from 'typescript';
import { accountId, withAccount } from '../../lib/personal-accounts.mjs';

const source = await readFile(new URL('../../src/actor.ts', import.meta.url), 'utf8');
const shimmed = source.replace(/^import \{ Actor, Persisted \} from "terse-sdk\/actor";$/m, 'class Actor {}\nconst Persisted = () => {};\n');
const { outputText } = ts.transpileModule(shimmed, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { Project, Device } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
const projects = new Map([[accountId(), new Project()]]);
const current = () => projects.get(accountId());
const realDevice = new Device();
const records = async () => JSON.parse(await current().read());
const persist = (key, value) => current().put(key, JSON.stringify(value));
let loseAck = false, beforeDelivery;
const device = {
  read: () => realDevice.read(),
  enqueue: async job => {
    if (beforeDelivery) await beforeDelivery(JSON.parse(job));
    const receipt = await realDevice.enqueue(job);
    if (loseAck) { loseAck = false; throw Error('Synthetic queue response was lost'); }
    return receipt;
  },
  cancel: id => realDevice.cancel(id),
};
mock.module('../../lib/actors.mjs', { namedExports: {
  device, state:records, save:persist, project: {
    admitWelcomeInstall: value => current().admitWelcomeInstall(value),
    routeJob: (...args) => current().routeJob(...args),
  },
} });

const { approveChatSetup } = await import('../../lib/chat-setup.mjs');
const { cancelJob, enqueue, enqueueWelcomeInstall } = await import('../../lib/jobs.mjs');
const { requireApproval } = await import('../../lib/model-download.mjs');
const offer = { runtime:'ollama', modelId:'qwen2.5-coder:1.5b', digest:'f'.repeat(64), byteLimit:986062089 };
const submit = (input = offer) => approveChatSetup(input, offer, () => assert.fail('Unexpected MLX job'), enqueueWelcomeInstall);
const allowances = async () => Object.keys(await records()).filter(key => key.startsWith('recommendation:')).length;
const queue = async () => JSON.parse(await device.read()).queue;
const savedJob = async id => (await records())['job:' + id];

loseAck = true;
await assert.rejects(submit(), /response was lost/);
const [a, b] = await Promise.all([submit(), submit()]);
assert.equal(a.id, b.id);
assert.equal(await allowances(), 1);
assert.deepEqual((await queue()).map(job => job.id), [a.id]);
const approval = a.payload.approval;
assert.deepEqual(requireApproval(approval, (await records())['recommendation:' + approval.recommendationId].approval), approval);

await cancelJob(a.id);
assert.equal((await submit()).status, 'cancelled');
assert.equal(await allowances(), 1);
assert.equal((await queue()).length, 0);
const [retry, retryAgain] = await Promise.all([submit({...offer,retryJobId:a.id}), submit({...offer,retryJobId:a.id})]);
assert.equal(retry.id, retryAgain.id);
assert.notEqual(retry.id, a.id);
assert.equal(await allowances(), 2);

// Match recovery's order: the Project records interruption before releasing the Device.
const reserved = JSON.parse(await realDevice.reserve('fixture-executor', 'fixture-attempt'));
assert.equal(reserved.id, retry.id);
const debitKey = 'downloadDebit:' + retry.payload.approval.recommendationId;
await persist(debitKey, 12);
await persist('job:' + retry.id, {...await savedJob(retry.id),status:'interrupted'});
await assert.rejects(submit({...offer,retryJobId:retry.id}), /Wait for the previous download to stop/);
assert.equal(await allowances(), 2);
await realDevice.finish('fixture-attempt', JSON.stringify({status:'interrupted'}));
assert.equal((await submit()).status, 'interrupted');
assert.equal((await submit({...offer,retryJobId:a.id})).id, retry.id, 'a late retry request does not mint more bytes');
assert.equal((await records())[debitKey], 12);
assert.equal(await allowances(), 2);
assert.equal((await queue()).length, 0);

const latest = await submit({...offer,retryJobId:retry.id});
assert.notEqual(latest.id, retry.id);
assert.equal(await allowances(), 3);
assert.equal((await queue()).length, 1);
assert.equal((await records())[debitKey], 12);
await cancelJob(latest.id);
assert.equal((await submit({...offer,retryJobId:retry.id})).id, latest.id);
assert.equal(await allowances(), 3);

// No process-local lock is needed and the two account projects stay separate.
const second = crypto.randomUUID();
projects.set(second, new Project());
await withAccount(second, async () => {
  const other = await submit();
  assert.notEqual(other.id, a.id);
  assert.equal(other.accountId, second);
  assert.equal(await allowances(), 1);
  await cancelJob(other.id);
});
assert.equal(await allowances(), 3);
assert.deepEqual(await queue(), []);


// Project cancellation can arrive after the outbox commit but before delivery.
const cancelling = crypto.randomUUID();
projects.set(cancelling, new Project());
await withAccount(cancelling, async () => {
  let arrived, continueDelivery;
  const before = new Promise(resolve => { arrived = resolve; });
  beforeDelivery = job => {
    arrived(job);
    return new Promise(resolve => { continueDelivery = resolve; });
  };
  const request = submit();
  const pending = await before;
  await cancelJob(pending.id);
  continueDelivery();
  await request;
  beforeDelivery = undefined;
  assert.equal((await submit()).status, 'cancelled');
  assert.equal(await allowances(), 1);
  assert.deepEqual(await queue(), []);

  // A successful download whose cache later goes missing also needs a new,
  // explicit consent. The reviewed offer given to submit represents that check.
  const confirmed = await submit({...offer,retryJobId:pending.id});
  const attempt = JSON.parse(await realDevice.reserve('fixture-executor', 'confirmed-again'));
  assert.equal(attempt.id, confirmed.id);
  await persist('job:' + confirmed.id, {...await savedJob(confirmed.id),status:'ready'});
  await realDevice.finish('confirmed-again', JSON.stringify({status:'ready'}));
  assert.equal((await submit()).status, 'ready');
  assert.equal(await allowances(), 2);
  const restored = await submit({...offer,retryJobId:confirmed.id});
  assert.notEqual(restored.id, confirmed.id);
  assert.equal(await allowances(), 3);
  await cancelJob(restored.id);
});

// The Models page approves the same artifact through /api/models/install.
const crossRoute = crypto.randomUUID();
projects.set(crossRoute, new Project());
await withAccount(crossRoute, async () => {
  const welcome = await submit();
  await cancelJob(welcome.id);
  const recommendationId = crypto.randomUUID();
  const modelsApproval = { recommendationId, model:offer.modelId, digest:offer.digest, byteLimit:offer.byteLimit };
  await persist('recommendation:' + recommendationId, {id:recommendationId,approval:modelsApproval});
  const models = await enqueue('install', null, {approval:requireApproval(modelsApproval,
    (await records())['recommendation:' + recommendationId].approval)});
  const pending = JSON.parse(await realDevice.reserve('fixture-executor', 'cross-route'));
  assert.equal(pending.id, models.id);
  const debit = 'downloadDebit:' + recommendationId;
  await persist(debit, 2048);
  // The ledger order remains authoritative when successive jobs have the same timestamp.
  await persist('job:' + models.id, {...await savedJob(models.id), createdAt:welcome.createdAt, status:'failed'});
  await realDevice.finish('cross-route', JSON.stringify({status:'failed'}));

  assert.equal((await submit()).id, models.id, 'plain replay sees the latest receipt across both routes');
  await assert.rejects(submit({...offer,retryJobId:welcome.id}), /This download changed/);
  assert.equal(await allowances(), 2);
  assert.deepEqual(await queue(), []);
  const [again, replay] = await Promise.all([submit({...offer,retryJobId:models.id}), submit({...offer,retryJobId:models.id})]);
  assert.equal(again.id, replay.id);
  assert.notEqual(again.id, models.id);
  assert.equal(again.payload.approval.byteLimit, offer.byteLimit);
  assert.equal((await records())[debit], 2048);
  assert.equal(await allowances(), 3);
  assert.deepEqual((await queue()).map(job => job.id), [again.id]);
  await cancelJob(again.id);
  assert.equal((await submit({...offer,retryJobId:models.id})).id, again.id);
  assert.equal(await allowances(), 3);
});

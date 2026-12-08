import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';

const original = process.cwd();
const directory = await mkdtemp(path.join(tmpdir(), 'local-lab-worker-'));
const relayEnabled = process.argv.includes('--relay');
const records = {};
const queued = [];
let stateReads = 0, checks = 0;
const device = {
  read: async () => '{}',
  reserve: async () => { checks++; return 'null'; },
  cancel: async () => {},
  enqueue: async value => queued.push(JSON.parse(value).id),
};
mock.module('../../lib/actors.mjs', { namedExports: {
  project: {updateTrend:async(id,input)=>{
    const {status,error}=JSON.parse(input);Object.assign(records['task:'+id],{status,error});
  }}, device,
  state: async () => { stateReads++; return structuredClone(records); },
  save: async (key, value) => { records[key] = structuredClone(value); },
}});
mock.module('../../lib/relay.mjs', { namedExports: {
  relayStatus: { enabled: relayEnabled, ready: relayEnabled },
  connectRelay: async () => {}, requestWork: async () => 'receipt', completed: async () => {},
}});
let worker;
try {
  process.chdir(directory);
  await mkdir('.local-lab');
  worker = await import('../../lib/jobs.mjs');
  records['task:old'] = { id: 'old', status: 'ready', dashboard: { total: 42 } };
  records['job:retired'] = { id: 'retired', taskId: 'old', kind: 'finetune', status: 'queued' };
  records['loop:started'] = { status: 'running', events: [{ summary: 'Prior work' }] };
  records['job:started'] = { id: 'started', kind: 'agentloop', status: 'queued' };
  records['evaluation:old'] = { stage: 'complete', score: 12 };
  records['job:old-check'] = { id: 'old-check', taskId: 'old', kind: 'evalcase', status: 'queued' };
  records['job:old-photo'] = { id: 'old-photo', taskId: 'old', kind: 'vision', status: 'queued' };
  records['job:next'] = { id: 'next', kind: 'deferred', status: 'queued' };
  mock.timers.enable({ apis: ['setInterval'] });
  await worker.initializeWorker();
  assert.deepEqual(queued, ['next']);
  assert.equal(records['job:retired'].status, 'cancelled');
  assert.match(records['job:retired'].stage, /retired/);
  assert.deepEqual(records['task:old'], { id: 'old', status: 'ready', dashboard: { total: 42 } });
  assert.deepEqual(records['evaluation:old'], { stage: 'complete', score: 12 });
  assert.equal(records['loop:started'].status, 'cancelled');
  assert.deepEqual(records['loop:started'].events, [{ summary: 'Prior work' }]);

  stateReads = 0;
  if (relayEnabled) {
    records['job:waiting'] = { id:'waiting', kind:'plan', taskId:'waiting', status:'queued', viaRelay:true, createdAt:Date.now()-61000 };
    records['task:waiting'] = { id:'waiting', status:'queued' };
  }
  for (let i = 0; i < 5; i++) {
    mock.timers.tick(400);
    await setImmediate();
  }
  assert.equal(checks, 5);
  if (relayEnabled) {
    assert.equal(records['job:waiting'].status, 'failed');
    assert.equal(records['task:waiting'].status, 'failed');
  } else {
    assert.equal(stateReads, 0, 'idle local queue checks must not read the saved project');
  }
  for (const kind of ['trend-plan','trend-calculate']) {
    records['task:trend'] = { id:'trend', status:'queued', trendResult:{ total:190 } };
    records['job:pending'] = { id:'pending', taskId:'trend', kind, status:'queued' };
    await worker.cancelJob('pending');
    assert.equal(records['job:pending'].status, 'cancelled');
    assert.equal(records['task:trend'].status, 'cancelled');
    assert.equal(records['task:trend'].trendResult.total, 190);
    records['task:trend'].status = 'ready';
    await worker.cancelJob('pending');
    assert.equal(records['task:trend'].status, 'ready');
  }
  await assert.rejects(worker.cancelJob('missing'), /Job not found/);
} finally {
  await worker?.stopWorker();
  mock.timers.reset();
  process.chdir(original);
  await rm(directory, { recursive:true, force:true });
}

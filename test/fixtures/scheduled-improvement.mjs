import assert from 'node:assert/strict';
import { mock } from 'node:test';

const modelId = crypto.randomUUID(), chatId = crypto.randomUUID();
const model = { id: 'fixture', runtime: 'mlx', revision: 'fixture' };
const turns = Array.from({ length: 16 }, (_, i) => ({
  id: crypto.randomUUID(), request: 'Synthetic question ' + i, answer: { kind: 'text', text: 'Synthetic reply ' + i },
  at: 1, feedback: { rating: 'good', at: 2 },
}));
const accounts = {
  first: {
    ['model:' + modelId]: { id: modelId, name: 'Synthetic model', kind: 'chat', baseModel: model, recipeKind: 'general', chatIds: [chatId] },
    ['task:' + chatId]: { id: chatId, kind: 'conversation', recipeKind: 'general', personalChat: true, model, turns,
      createdAt: 1, prepared: { binding: { base: { fingerprint: 'fixture' } } } },
  },
};
accounts.other = structuredClone(accounts.first);
let current = 'first', probes = 0, launched = 0;
const records = () => accounts[current];
mock.module('../../lib/personal-accounts.mjs', { namedExports: {
  accountMemoryPolicy: () => ({ personal: true, allowed: true }), reserveConversation: assert.fail,
  accountId: () => current, legacyOwner: 'analytics',
}});
mock.module('../../lib/actors.mjs', { namedExports: {
  state: async () => structuredClone(records()),
  save: async (key, value) => { records()[key] = value; },
  project: {}, device: { read: async () => JSON.stringify({ queue: [], history: [] }) },
}});
mock.module('../../lib/health.mjs', { namedExports: {
  machineFacts: async () => { probes++; return { power: { source: 'ac' }, platform: 'darwin', arch: 'arm64', memoryGB: 32, availableMemoryGB: 24, freeDiskGB: 40 }; },
  health: async () => { launched++; throw Error('Stubbed training precheck'); },
}});
mock.module('../../lib/jobs.mjs', { namedExports: {
  stopBackgroundJobs: async match => {
    for (const item of Object.values(records()))
      if (item.kind === 'model-improve' && match(item)) item.status = 'cancelled';
  },
}});
const { changeImprovementSettings, improvementPassFor, improvementJob } = await import('../../lib/improvement-runtime.mjs');
const { scheduledImprovementAllowed } = await import('../../lib/model-improvement.mjs');
const enqueue = async (kind, taskId, payload) => {
  const job = { id: crypto.randomUUID(), kind, taskId, payload, status: 'queued' };
  records()['job:' + job.id] = job;
  return job;
};
assert.equal(await improvementPassFor(enqueue), null, 'new workspace is off');
records().improvementSettings = { paused: false, onlyOnPower: false, onlyWhenIdle: false };
assert.equal(await improvementPassFor(enqueue), null, 'old default true is off');
assert.equal(probes, 0, 'off never reaches the machine scheduling gate');
assert.equal((await changeImprovementSettings({ paused: false })).scheduleEnabled, false, 'legacy toggle cannot grant current consent');
assert.equal((await changeImprovementSettings({ keepVersions: 3 })).scheduleEnabled, false, 'unrelated settings cannot grant consent');
const old = { id: crypto.randomUUID(), payload: { modelRecordId: modelId, trigger: 'scheduled' } };
assert.equal((await improvementJob(old, new AbortController().signal, assert.fail)).skipped, true);
assert.equal(launched, 0);
assert.equal((await changeImprovementSettings({ scheduleEnabled: true })).scheduleEnabled, true);
const queued = await improvementPassFor(enqueue);
assert.equal(queued.payload.trigger, 'scheduled');
assert.equal(scheduledImprovementAllowed(records(), queued), true);
assert.equal(await improvementPassFor(enqueue), null, 'one scheduled run per account');
current = 'other';
assert.equal(await improvementPassFor(enqueue), null, 'other account did not opt in');
assert.equal(scheduledImprovementAllowed(records(), queued), false);
current = 'first';
const manual = await enqueue('model-improve', null, { modelRecordId: modelId, trigger: 'manual' });
assert.equal((await changeImprovementSettings({ scheduleEnabled: false })).scheduleEnabled, false);
assert.equal(queued.status, 'cancelled');
assert.equal(manual.status, 'queued', 'the explicitly requested one-time run remains');
manual.status = 'cancelled';
assert.equal(await improvementPassFor(enqueue), null);
await changeImprovementSettings({ scheduleEnabled: true });
assert.equal(scheduledImprovementAllowed(records(), queued), false, 'old queued work cannot inherit a later opt-in');
assert.equal((await improvementJob(queued, new AbortController().signal, assert.fail)).skipped, true);
assert.equal(launched, 0, 'rejected attempts never reach training');

// Redesign phase 6: background improvement. Examples, the lowest-priority
// Device job and its preemption, gating, the evaluation gate, versions,
// rollback, retention and storage release. Training is stubbed: nothing here
// downloads or runs a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import {
  collectExamples, newExamples, splitExamples, promotionDecision, improvementGate, improvementStatus, runModelImprovement,
  processReleases, useVersion, checkedSettings, improvedBinding, defaultImprovementSettings, recordKey, FIXED_CHECKS,
  MIN_TOTAL_EXAMPLES, MIN_INTERVAL_MS, IDLE_MS,
} from '../lib/model-improvement.mjs';
import { powerSource } from '../lib/health.mjs';
import { deriveModels } from '../lib/model-records.mjs';
import { recordArtifacts } from '../lib/personal-storage.mjs';

async function actors() {
  const source = await readFile(new URL('../src/actor.ts', import.meta.url), 'utf8');
  const shimmed = source.replace(/^import \{ Actor, Persisted \} from "terse-sdk\/actor";$/m, 'class Actor {}\nconst Persisted = () => {};\n');
  const { outputText } = ts.transpileModule(shimmed, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  return import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64') + '#' + Math.random());
}
const id = () => crypto.randomUUID();
const mlx = { id: 'mlx-community/Qwen3-4B-4bit', repository: 'mlx-community/Qwen3-4B-4bit', revision: 'r1', runtime: 'mlx' };
const base = { repository: mlx.repository, path: '/x/.local-lab/models/qwen', fingerprint: 'base-1' };
const DAY = 86400000;
const NOW = 100 * DAY;

// A chat with `good` turns marked Good, plus optional extras.
function chat(good, extra = {}) {
  const chatId = id();
  const turns = Array.from({ length: good }, (_, index) => ({ id: id(), at: 1000 + index, request: `Question ${chatId.slice(0, 4)} ${index}`,
    answer: { kind: 'text', text: `Answer ${index}` }, feedback: { rating: 'good', at: 2000 + index } }));
  return { id: chatId, kind: 'conversation', recipeKind: 'general', model: mlx, createdAt: 500, prepared: { selected: 'base', binding: { base } }, turns, ...extra };
}
function world({ good = 12, extraChats = [], settings = {}, improvement = null } = {}) {
  const main = chat(good);
  const chats = [main, ...extraChats];
  const records = Object.fromEntries(chats.map(item => ['task:' + item.id, item]));
  const model = { id: id(), kind: 'chat', chatIds: chats.map(item => item.id), createdAt: 400, status: 'in-use' };
  if (Object.keys(settings).length) records.improvementSettings = { ...defaultImprovementSettings(), ...settings };
  if (improvement) records[recordKey(model.id)] = { modelId: model.id, ...improvement };
  return { records, model, main };
}
const idleMachine = { power: { source: 'ac' }, memoryGB: 32, availableMemoryGB: 16, freeDiskGB: 100 };
const emptyDevice = { queue: [], active: null, history: [] };
const cases = (final, passed) => ({ score: passed.filter(Boolean).length, cases: final.map((item, index) => ({ id: item.id, passed: Boolean(passed[index]) })) });

test('examples: Good replies, corrections and pins; never private chats, private turns, excluded ratings or forgotten chats', () => {
  const corrected = chat(0);
  corrected.turns = [
    { id: id(), at: 1, request: 'Write the summary', answer: { kind: 'text', text: 'Too long' }, feedback: { rating: 'needs-work', at: 5 } },
    { id: id(), at: 2, request: 'Shorter please', answer: { kind: 'text', text: 'Short summary' }, feedback: { rating: 'good', at: 6 } },
    { id: id(), at: 3, request: 'Pin me', answer: { kind: 'text', text: 'A pinned fact' } },
    { id: id(), at: 4, request: 'Secret', answer: { kind: 'text', text: 'Private' }, privateTurn: true, feedback: { rating: 'good' } },
    { id: id(), at: 5, request: 'Excluded', answer: { kind: 'text', text: 'Excluded' }, feedback: { rating: 'good', excludedFromTuning: true } },
  ];
  corrected.pins = [{ id: id(), text: 'A pinned fact', source: { role: 'assistant', turnId: corrected.turns[2].id } }];
  const privateChat = chat(3, { useModelMemory: false });
  const forgotten = chat(3);
  const duplicate = chat(0);
  duplicate.turns = [{ ...corrected.turns[1], id: id() }];
  const { records, model } = world({ good: 2, extraChats: [corrected, privateChat, forgotten, duplicate] });
  records['forgottenChat:' + forgotten.id] = { at: 1 };
  const examples = collectExamples(records, model.chatIds);
  const texts = examples.map(example => example.response);
  assert.deepEqual(examples.map(example => example.source).sort(), ['corrected', 'good', 'good', 'good', 'pinned']);
  assert.ok(texts.includes('Short summary') && texts.includes('A pinned fact'));
  assert.equal(examples.find(example => example.source === 'corrected').request, 'Write the summary', 'the correction answers the original request');
  for (const hidden of ['Private', 'Excluded', 'Too long']) assert.equal(texts.includes(hidden), false, hidden + ' is never an example');
  assert.equal(examples.some(example => [privateChat.id, forgotten.id].includes(example.chatId)), false);
  assert.equal(examples.filter(example => example.response === 'Short summary' && example.source === 'good').length, 1, 'same content once');
  for (const example of examples) assert.ok(example.chatId && example.turnId && example.id.length === 32, 'provenance kept');
});

test('split keeps held-out examples apart from training and always adds the fixed checks', () => {
  const { records, model } = world({ good: 20 });
  const examples = collectExamples(records, model.chatIds);
  const split = splitExamples(examples);
  assert.ok(split.heldOut >= 2);
  const trainIds = new Set([...split.train, ...split.valid].map(item => item.id.replace(/^\w+-/, '')));
  for (const item of split.final.filter(item => item.id.startsWith('heldout-'))) assert.equal(trainIds.has(item.id.slice(8)), false);
  for (const check of FIXED_CHECKS) assert.ok(split.final.some(item => item.id === check.id && item.critical));
  assert.deepEqual(splitExamples(examples).final.map(item => item.id), split.final.map(item => item.id), 'stable across runs');
});

test('evaluation gate: promote only when strictly better with every fixed check and nothing lost', () => {
  const final = [{ id: 'h1' }, { id: 'h2' }, { id: 'h3' }, { id: 'fixed-isolation', critical: true }];
  const run = (before, after, weights = 10) => promotionDecision({ baseline: cases(final, before), adapted: { ...cases(final, after), nonzeroLoRABParameters: weights } }, final);
  assert.equal(run([1, 0, 0, 1], [1, 1, 0, 1]).promoted, true);
  const equal = run([1, 0, 0, 1], [1, 0, 0, 1]);
  assert.equal(equal.promoted, false); assert.match(equal.reason, /Not better/);
  const regression = run([1, 0, 0, 1], [0, 1, 1, 1]);
  assert.equal(regression.promoted, false, 'better overall but lost a case the current version passed');
  assert.match(regression.reason, /wrong that the current version got right/);
  const fixed = run([0, 0, 0, 0], [1, 1, 1, 0]);
  assert.equal(fixed.promoted, false); assert.match(fixed.reason, /fixed check/);
  assert.equal(run([0, 0, 0, 1], [1, 1, 1, 1], 0).promoted, false, 'unchanged weights are never promoted');
  assert.throws(() => promotionDecision({ baseline: { score: 1, cases: [] } }, final), /incomplete/);
});

test('gating: pause, examples, interval, idle, power (unknown waits unless allowed) and memory', () => {
  const base = world();
  const gate = (overrides = {}, extra = {}) => improvementGate({ records: base.records, model: base.model, device: emptyDevice, machine: idleMachine, now: NOW, ...overrides, ...extra });
  assert.equal(gate().code, 'ready');
  assert.equal(gate({ machine: { ...idleMachine, power: { source: 'battery' } } }).code, 'power');
  assert.equal(gate({ machine: { ...idleMachine, power: { source: 'unknown' } } }).code, 'power-unknown');
  assert.equal(gate({ machine: { ...idleMachine, power: undefined } }).code, 'power-unknown', 'no reading counts as unknown');
  assert.equal(gate({ records: { ...base.records, improvementSettings: { ...defaultImprovementSettings(), runWhenPowerUnknown: true } }, machine: { ...idleMachine, power: { source: 'unknown' } } }).code, 'ready');
  assert.equal(gate({ records: { ...base.records, improvementSettings: { ...defaultImprovementSettings(), onlyOnPower: false } }, machine: { ...idleMachine, power: { source: 'battery' } } }).code, 'ready');
  assert.equal(gate({ records: { ...base.records, improvementSettings: { ...defaultImprovementSettings(), paused: true } } }).code, 'paused');
  assert.equal(gate({ records: { ...base.records, [recordKey(base.model.id)]: { paused: true } } }).code, 'model-paused');
  assert.equal(gate({ machine: { ...idleMachine, memoryGB: 16 } }).code, 'resources');
  // Interactive work recently or waiting: not idle. Background jobs never count.
  const reply = { id: id(), kind: 'conversation-turn', status: 'ready', finishedAt: NOW - IDLE_MS / 2 };
  assert.equal(gate({ device: { ...emptyDevice, history: [reply] } }).code, 'busy');
  assert.equal(gate({ device: { ...emptyDevice, history: [{ ...reply, finishedAt: NOW - IDLE_MS - 1 }] } }).code, 'ready');
  assert.equal(gate({ device: { ...emptyDevice, queue: [{ ...reply, status: 'queued', finishedAt: 0 }] } }).code, 'busy');
  assert.equal(gate({ device: { ...emptyDevice, history: [{ ...reply, kind: 'chat-summary' }] } }).code, 'ready');
  // Minimum interval since the last run.
  assert.equal(gate({ records: { ...base.records, [recordKey(base.model.id)]: { lastCompletedAt: NOW - MIN_INTERVAL_MS / 2 } } }).code, 'too-soon');
  // Not enough examples, and examples already used.
  const few = world({ good: MIN_TOTAL_EXAMPLES - 1 });
  assert.equal(improvementGate({ records: few.records, model: few.model, device: emptyDevice, machine: idleMachine, now: NOW }).code, 'collecting');
  const examples = collectExamples(base.records, base.model.chatIds);
  const used = { ...base.records, [recordKey(base.model.id)]: { attempts: [{ outcome: 'kept-current', exampleIds: examples.map(item => item.id) }] } };
  assert.equal(gate({ records: used }).code, 'up-to-date');
  // Improve now skips pause, idle, interval and power, but not waiting work.
  assert.equal(gate({ records: { ...used, improvementSettings: { ...defaultImprovementSettings(), paused: true } }, machine: { ...idleMachine, power: { source: 'battery' } } }, { manual: true }).code, 'ready');
  assert.equal(gate({ device: { ...emptyDevice, queue: [{ ...reply, status: 'queued' }] } }, { manual: true }).code, 'busy');
  // Email models and non-MLX chats are not supported.
  const email = world(); email.records['task:' + email.main.id] = { ...email.main, recipeKind: 'email' };
  assert.equal(improvementGate({ records: email.records, model: email.model, machine: idleMachine, now: NOW }).code, 'unsupported');
});

test('Device: model-improve runs last, an interactive request drops a waiting run and stops a running one', async () => {
  const { Device } = await actors();
  const device = new Device();
  device.alarm = { set: async () => {} };
  const job = (kind, at) => ({ id: id(), kind, accountId: 'a', taskId: id(), payload: {}, status: 'queued', createdAt: at, notBefore: 0 });
  await device.enqueue(JSON.stringify(job('model-improve', 1)));
  await device.enqueue(JSON.stringify(job('chat-summary', 2)));
  assert.equal(JSON.parse(await device.reserve('e', 'a1')).kind, 'chat-summary', 'other background work goes before improvement');
  await device.finish('a1', JSON.stringify({ status: 'ready' }));
  const reply = job('conversation-turn', 3);
  await device.enqueue(JSON.stringify(reply));
  let state = JSON.parse(await device.read());
  assert.equal(state.queue.some(item => item.kind === 'model-improve'), false, 'a waiting run is cancelled for a reply');
  assert.equal(state.history.find(item => item.kind === 'model-improve')?.status, 'cancelled');
  assert.equal(JSON.parse(await device.reserve('e', 'a2')).kind, 'conversation-turn');
  await device.finish('a2', JSON.stringify({ status: 'ready' }));
  await device.enqueue(JSON.stringify(job('model-improve', 4)));
  assert.equal(JSON.parse(await device.reserve('e', 'a3')).kind, 'model-improve');
  await device.enqueue(JSON.stringify(job('chat-summary', 5)));
  state = JSON.parse(await device.read());
  assert.equal(state.active.cancel, true, 'even a background summary stops a running improvement');
});

test('a run with a stubbed trainer: promotion, notice, retention journal, then a regression is discarded', async () => {
  const { records, model } = world({ good: 12, settings: { keepVersions: 1 } });
  let clock = NOW;
  const deps = (train) => ({
    read: async () => records, save: async (key, value) => { records[key] = value; }, model: () => model, train, now: () => clock,
    bind: async result => ({ base, adapter: { path: '/x/.local-lab/finetune/' + result.run + '/adapter' } }),
    runArtifact: jobId => 'adapter:' + jobId, writeExamples: async (jobId, examples) => { written.push(examples.length); },
  });
  const written = [];
  const better = async (job, signal, progress, { data }) => ({ run: job.id, adapterBytes: 1000,
    baseline: cases(data.final, data.final.map(item => item.critical)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } });
  const signal = new AbortController().signal, progress = async () => {};
  const first = await runModelImprovement({ id: 'run1', payload: { modelRecordId: model.id } }, signal, progress, deps(better));
  assert.equal(first.promoted, true); assert.equal(first.version, 2);
  assert.equal(written[0], 12, 'examples are written only to the run folder');
  let record = records[recordKey(model.id)];
  assert.equal(record.current, 2); assert.equal(record.notice.number, 2);
  assert.equal(improvedBinding(records, model.id, records['task:' + model.chatIds[0]]).number, 2, 'chats now use v2 on their own base');
  // Two more promotions with keepVersions 1: v2 is freed and journalled.
  clock += MIN_INTERVAL_MS;
  for (const name of ['run2', 'run3']) { clock += 1; await runModelImprovement({ id: name, payload: { modelRecordId: model.id } }, signal, progress, deps(better)); }
  record = records[recordKey(model.id)];
  assert.equal(record.current, 4);
  assert.deepEqual(record.versions.map(item => [item.number, item.status]), [[2, 'removed'], [3, 'kept'], [4, 'kept']]);
  assert.deepEqual(record.release.items.map(item => item.artifactId), ['adapter:run1']);
  // Release frees bytes once; a refusal is retried later.
  let refuse = true;
  const release = async artifactId => refuse ? { released: false } : { released: true, deleted: true, reclaimedBytes: 1000, retainedBy: [] };
  assert.equal((await processReleases(model.id, { read: async () => records, save: deps().save, release })).freedBytes, 0);
  refuse = false;
  assert.equal((await processReleases(model.id, { read: async () => records, save: deps().save, release })).freedBytes, 1000);
  assert.equal((await processReleases(model.id, { read: async () => records, save: deps().save, release })).freedBytes, 0, 'never released twice');
  assert.equal(records[recordKey(model.id)].versions.find(item => item.number === 2).freedBytes, 1000);
  // A worse candidate is discarded with its reason; the current version stays.
  const worse = async (job, signal, progress, { data }) => ({ run: job.id, baseline: cases(data.final, data.final.map(() => true)),
    adapted: { ...cases(data.final, data.final.map((item, index) => index !== 0)), nonzeroLoRABParameters: 4 } });
  const discarded = await runModelImprovement({ id: 'run4', payload: { modelRecordId: model.id } }, signal, progress, deps(worse));
  assert.equal(discarded.promoted, false);
  record = records[recordKey(model.id)];
  assert.equal(record.current, 4);
  assert.equal(record.attempts.at(-1).outcome, 'kept-current');
  assert.match(record.attempts.at(-1).reason, /wrong that the current version got right/);
  assert.ok(record.release.items.some(item => item.artifactId === 'adapter:run4' && item.reason === 'discarded'));
  const status = improvementStatus({ records, model, machine: idleMachine, now: clock });
  assert.equal(status.versions[0].label, 'v4'); assert.equal(status.versions[0].status, 'current');
  assert.equal(status.versions.find(item => item.number === 2).canUse, false, 'a freed version can’t be used');
  assert.equal(status.tried[0].outcome, 'kept-current');
});

test('a stop during or after training leaves the current version and queues the partial run for release', async () => {
  const { records, model } = world();
  const controller = new AbortController();
  const deps = { read: async () => records, save: async (key, value) => { records[key] = value; }, model: () => model, runArtifact: jobId => 'adapter:' + jobId,
    bind: async () => { throw Error('never bound'); },
    train: async (job, signal, progress, { data }) => { controller.abort(Error('Stopped for your work')); return {
      baseline: cases(data.final, data.final.map(() => false)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } }; } };
  await assert.rejects(runModelImprovement({ id: 'stopped', payload: { modelRecordId: model.id } }, controller.signal, async () => {}, deps), /Stopped/);
  const record = records[recordKey(model.id)];
  assert.equal(record?.current ?? 1, 1, 'still the original version');
  assert.equal(record?.versions?.length ?? 0, 0);
  const failing = new AbortController();
  deps.train = async () => { failing.abort(Error('Stopped for your work')); throw Error('Stopped for your work'); };
  await assert.rejects(runModelImprovement({ id: 'mid', payload: { modelRecordId: model.id } }, failing.signal, async () => {}, deps));
  const after = records[recordKey(model.id)];
  assert.equal(after.attempts.at(-1).outcome, 'stopped');
  assert.ok(after.release.items.some(item => item.artifactId === 'adapter:mid'));
  assert.equal(after.lastCompletedAt, undefined, 'a stopped run does not count against the interval');
});

test('rollback: use any kept version or v1; a freed version is refused; a running run is stopped first', async () => {
  const { records, model } = world({ improvement: { current: 3, versions: [
    { number: 2, status: 'kept', binding: { base, adapter: { path: '/a2' } } },
    { number: 3, status: 'kept', binding: { base, adapter: { path: '/a3' } } },
    { number: 4, status: 'removed', binding: null }] , notice: { number: 3 } } });
  const stopped = [];
  const deps = { read: async () => records, save: async (key, value) => { records[key] = value; },
    stopBackground: async (match, reason) => stopped.push([match({ kind: 'model-improve', payload: { modelRecordId: model.id } }), reason]) };
  await useVersion(model.id, 2, deps);
  assert.equal(records[recordKey(model.id)].current, 2);
  assert.equal(records[recordKey(model.id)].notice, null, 'the notice is cleared');
  assert.deepEqual(stopped[0], [true, 'You chose another version.']);
  assert.equal(improvedBinding(records, model.id, records['task:' + model.chatIds[0]]).binding.adapter.path, '/a2');
  await useVersion(model.id, 1, deps);
  assert.equal(improvedBinding(records, model.id, records['task:' + model.chatIds[0]]), null, 'v1 is the original weights');
  await assert.rejects(useVersion(model.id, 4, deps), error => error.status === 404 && /no longer on this Mac/.test(error.message));
  await assert.rejects(useVersion(model.id, 9, deps), /no longer/);
  // A different base never gets this adapter.
  await useVersion(model.id, 3, deps);
  const other = { ...records['task:' + model.chatIds[0]], prepared: { binding: { base: { ...base, fingerprint: 'other' } } } };
  assert.equal(improvedBinding(records, model.id, other), null);
});

test('settings validate; storage counts kept versions and the model owns its improvement record', () => {
  assert.deepEqual(checkedSettings({ keepVersions: 3, paused: true }, defaultImprovementSettings()), { ...defaultImprovementSettings(), keepVersions: 3, paused: true });
  assert.throws(() => checkedSettings({ keepVersions: 9 }, defaultImprovementSettings()), /1 to 5/);
  assert.throws(() => checkedSettings({ paused: 'yes' }, defaultImprovementSettings()), /on or off/);
  assert.throws(() => checkedSettings({ cloud: true }, defaultImprovementSettings()), /Choose/);
  const { records } = world();
  const tuned = Object.values(records).find(item => item.kind === 'conversation');
  tuned.prepared = { selected: 'adapter', binding: { base, adapter: { path: '/x/.local-lab/finetune/seed/adapter', files: { 'adapters.safetensors': { sha256: 'seed' } } } } };
  const { models } = deriveModels(records, { root: '/x/.local-lab', artifactsOf: () => [] });
  const model = models.find(item => item.chatIds.includes(tuned.id));
  records[recordKey(model.id)] = { modelId: model.id, current: 2, versions: [{ number: 2, status: 'kept', binding: { base, adapter: { path: '/x/.local-lab/finetune/run-v2/adapter' } } }] };
  records['job:run-v2'] = { id: 'run-v2', kind: 'model-improve', status: 'ready', payload: { modelRecordId: model.id } };
  const again = deriveModels(records, { root: '/x/.local-lab', artifactsOf: () => [] }).models.find(item => item.id === model.id);
  assert.ok(again.sources.has('improvement:' + model.id) && again.sources.has('job:run-v2'), 'versions and runs belong to the model');
  records[recordKey(model.id)].versions.push({ number: 3, status: 'removed', binding: null });
  const refs = recordArtifacts('improvement:' + model.id, records[recordKey(model.id)], records, '/x/.local-lab');
  assert.equal(refs.filter(item => item.kind === 'adapter').length, 1, 'a kept version holds its weights; a freed one holds nothing');
});

test('power source: pmset on macOS, power_supply on Linux, unknown otherwise', async () => {
  let now = Date.now() + 10 * DAY;
  const next = () => (now += 60000);
  const mac = text => powerSource({ platform: 'darwin', now: next(), run: async () => ({ stdout: text }) });
  assert.equal((await mac("Now drawing from 'AC Power'\n")).source, 'ac');
  assert.equal((await mac("Now drawing from 'Battery Power'\n")).source, 'battery');
  assert.equal((await mac('nothing')).source, 'unknown');
  assert.equal((await powerSource({ platform: 'darwin', now: next(), run: async () => { throw Error('no pmset'); } })).source, 'unknown');
  const files = { 'AC/type': 'Mains', 'AC/online': '1', 'BAT0/type': 'Battery' };
  const linux = online => powerSource({ platform: 'linux', now: next(), readDir: async () => ['AC', 'BAT0'],
    readText: async file => { const key = file.split('/').slice(-2).join('/'); if (key === 'AC/online') return online; if (!(key in files)) throw Error('missing'); return files[key]; } });
  assert.equal((await linux('1')).source, 'ac');
  assert.equal((await linux('0')).source, 'battery');
  assert.equal((await powerSource({ platform: 'win32', now: next() })).source, 'unknown');
});

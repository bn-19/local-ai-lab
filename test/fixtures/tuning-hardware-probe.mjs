import assert from 'node:assert/strict';
import { mock } from 'node:test';
import realOs from 'node:os';
import * as fs from 'node:fs/promises';
import * as child from 'node:child_process';
import path from 'node:path';
import { MINIMUM_PEAK_BYTES, IDLE_SYSTEM_GIB, TUNING_BASE, headroomBytes, minimumPeakBytes, planTuning, smallestPeakBytes, tuningTier } from '../../lib/tuning-tiers.mjs';

const GiB = 2 ** 30, GB = 1e9, page = 16_384;
let total, available, disk, haveRuntime = true;
let useVM = false, sameAccount = true, cachedRuntime = true;
const records = {};
const invocations = [];
let measured = { selected: 'baseline', baseline: { score: 2 } };

mock.module('node:os', { defaultExport: { ...realOs, platform: () => 'darwin', arch: () => 'arm64',
  totalmem: () => total, freemem: () => available, cpus: () => [{ model: 'Synthetic Mac' }] } });
mock.module('node:fs/promises', { namedExports: { ...fs, statfs: async () => ({ bavail: disk, bsize: 1 }) } });
mock.module('node:child_process', { namedExports: { ...child, execFile: (file, args, options, callback) => {
  if (typeof options === 'function') callback = options;
  if (file === 'vm_stat' && !useVM) return callback(Error('Simulated unavailable vm_stat'));
  const stdout = {
    vm_stat: 'Mach Virtual Memory Statistics: (page size of ' + page + ' bytes)\nPages free: ' + available / page + '.\nPages inactive: 0.\nPages speculative: 0.',
    pmset: "Now drawing from 'AC Power'",
    system_profiler: '{"SPHardwareDataType":[{"chip_type":"Synthetic"}]}',
  }[file];
  assert.ok(stdout, file);
  callback(null, { stdout });
} } });
mock.module('../../lib/actors.mjs', { namedExports: { device: { read: async () => '{}' }, state: async () => sameAccount ? records : {}, save: async (key, value) => { records[key] = value; } } });
mock.module('../../lib/model.mjs', { namedExports: { models: async () => [], version: async () => 'synthetic', catalog: [], generate: assert.fail } });
mock.module('../../lib/relay.mjs', { namedExports: { relayStatus: {} } });
mock.module('../../lib/documents.mjs', { namedExports: { documentReaders: async () => ({}) } });
mock.module('../../lib/model-check-results.mjs', { namedExports: { applyMeasuredSelection: setup => setup, checkIdentity: async () => null, readMeasurement: assert.fail } });
mock.module('../../lib/tool-setup.mjs', { namedExports: { setupAvailability: async () => ({ ...setup, runtimeReady: cachedRuntime }), prepareTraining: assert.fail } });
const trainingModel = { repository: 'mlx-community/Qwen3-4B-4bit', revision: '4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25', downloadGB: 2.3 };
const smallTrainingModel = { repository: 'Qwen/Qwen3-1.7B-MLX-4bit', revision: '21457c6f51ed54a7c16e988c0844db973815c137', downloadGB: 0.95 };
mock.module('../../lib/tool-artifacts.mjs', { namedExports: {
  trainingModel, smallTrainingModel,
  mlxBaseFor: model => [trainingModel, smallTrainingModel].find(base => base.repository === (model?.repository ?? model?.id)) ?? null,
  reviewedBase: model => model, trainingBaseFor: model => model,
  bindToolArtifacts: assert.fail, verifyToolArtifacts: assert.fail, writeTrainingModelRecord: async () => {},
} });
mock.module('../../lib/account-workspace.mjs', { namedExports: { workspaceJobChange: work => work() } });
mock.module('../../lib/managed-python.mjs', { namedExports: {
  managedRuntimeStatus: assert.fail,
  trainingPython: async ({ allowLegacy }) => {
    assert.equal(allowLegacy, false);
    if (!haveRuntime) throw Error('Download the local learning setup before using this tool');
    return 'stub-python';
  },
  isolatedPythonEnv: env => env, localPythonCommand: (command, args) => ({ command, args }),
} });
mock.module('../../lib/local-process.mjs', { namedExports: { runLocalProcess: async (command, args, options) => {
  assert.equal(command, 'stub-python');
  // The launch guard rechecks resources and sources, then stages the run's files.
  if (options.guardLaunch) await options.guardLaunch(async () => {});
  assert.deepEqual(args.slice(0, 4), ['-I', '-u', 'scripts/finetune-worker.py', 'run']);
  assert.equal(options.env.HF_HUB_OFFLINE, '1');
  const run = args.at(-1);
  const read = async file => JSON.parse(await fs.readFile(path.join(run, file), 'utf8'));
  invocations.push({ config: await read('config.json'), manifest: await read('manifest.json') });
  await fs.writeFile(path.join(run, 'result.json'), JSON.stringify(measured));
} } });

const { selectTextSetup } = await import('../../lib/conversation-model.mjs');
const { tuneConversation } = await import('../../lib/task-tuning.mjs');
const { conversationPlan, queueConversation } = await import('../../lib/conversations.mjs');
const { improvementTuningTier } = await import('../../lib/improvement-runtime.mjs');
const examples = Array.from({ length: 6 }, (_, i) => ({ request: 'Synthetic question ' + i, response: 'Synthetic answer ' + i }));
const model = { id: trainingModel.repository, revision: trainingModel.revision, runtime: 'mlx' };
// A chat is set up with the base this Mac's idle memory can tune: the 1.7B on the smallest Macs.
const modelFor = machine => tuningTier(machine).base?.id === smallTrainingModel.repository
  ? { id: smallTrainingModel.repository, revision: smallTrainingModel.revision, runtime: 'mlx' } : model;
const prepared = { binding: { base: { fingerprint: 'base' } } };
const setup = { modelCached: true, runtimeReady: true, setupDownloadBytes: 0 };
const signal = new AbortController().signal;
const tune = machine => {
  const task = { id: crypto.randomUUID(), kind: 'conversation', model: modelFor(machine), turns: [] };
  records['task:' + task.id] = task;
  return tuneConversation({ id: crypto.randomUUID(), payload: { examples } }, task, prepared,
    'Synthetic instructions', signal, async () => {}, { machine });
};
let serial = 0;
async function probe(bytes, tier, ready) {
  [total, available, disk] = bytes;
  const { machineFacts, health } = await import('../../lib/health.mjs?hardware=' + serial++);
  const facts = await machineFacts(), environment = await health();
  for (const machine of [facts, environment.machine]) {
    assert.deepEqual([machine.memoryBytes, machine.availableMemoryBytes, machine.freeDiskBytes], bytes);
    assert.deepEqual([tuningTier(machine).tier, tuningTier(machine).ready], [tier, ready], String(bytes));
  }
  for (const bound of [undefined, modelFor(environment.machine)]) {
    const planned = selectTextSetup('general', 'Tune a local model for short labels.', bound, environment, setup);
    assert.equal(planned.tuning.tier, tier);
    assert.equal(!planned.error, ready);
  }
  const before = invocations.length;
  if (!ready) {
    assert.throws(() => improvementTuningTier(facts), { message: tuningTier(facts).reason });
    await assert.rejects(tune(environment.machine), { message: tuningTier(facts).reason });
    assert.equal(invocations.length, before);
  } else {
    assert.equal(improvementTuningTier(facts).tier, tier);
    const result = await tune(environment.machine);
    assert.equal(result.prepared.tuning.tier, tier, 'the saved chat retains the fitted settings');
    const { config, manifest } = invocations.at(-1);
    assert.equal(invocations.length, before + 1);
    const plan = tuningTier(facts).recipe;
    assert.equal(manifest.tuning.label, plan.label);
    assert.equal(manifest.tuning.budgetBytes, plan.budgetBytes);
    assert.deepEqual(manifest.exampleSources.final.map(item => item.source), ['user-written', 'user-written']);
    assert.deepEqual([config.num_layers, config.lora_parameters.rank, config.max_seq_length, config.iters],
      [plan.numLayers, plan.rank, plan.maxSeqLength, 40]);
  }
}

const previous = process.cwd();
const scratch = await fs.mkdtemp(path.join(realOs.tmpdir(), 'tuning-hardware-'));
try {
  process.chdir(scratch);
  await fs.mkdir('.local-lab/finetune', { recursive: true });
  await fs.writeFile('.local-lab/finetune/model.json', JSON.stringify({ repository: model.id, revision: model.revision, path: 'base' }));
  // The boundaries come from the estimate, not from a Mac size: the least
  // total memory that can tune when idle, the least free memory on a 32 GB
  // Mac, and the free disk.
  const idleBoundary = Math.ceil(MINIMUM_PEAK_BYTES + IDLE_SYSTEM_GIB * GiB + headroomBytes(10 * GiB));
  // A 32 GB Mac tunes the 4B, so its free-memory boundary is the 4B's.
  const freeBoundary = Math.ceil(minimumPeakBytes(TUNING_BASE) + headroomBytes(32 * GiB));
  for (const offset of [-1, 0, 1]) {
    await probe([idleBoundary + offset, 8 * GiB, 8 * GB], offset < 0 ? 'none' : 'fitted', offset >= 0);
    await probe([32 * GiB, freeBoundary + offset, 8 * GB], 'fitted', offset >= 0);
    await probe([32 * GiB, 16 * GiB, 8 * GB + offset], 'fitted', offset >= 0);
  }
  useVM = true;
  // vm_stat counts whole pages: the last page below the boundary, then the first at or above it.
  const firstPage = Math.ceil(freeBoundary / page) * page;
  await probe([32 * GiB, firstPage - page, 8 * GB], 'fitted', false);
  await probe([32 * GiB, firstPage, 8 * GB], 'fitted', true);
  useVM = false;
  const legacy = { platform: 'darwin', arch: 'arm64', memoryGB: 24, availableMemoryGB: 8, freeDiskGB: 8 };
  assert.equal(tuningTier(legacy).ready, false);
  for (const field of ['memoryBytes', 'availableMemoryBytes', 'freeDiskBytes']) {
    assert.equal(tuningTier({ ...legacy, memoryBytes: 24 * GiB, availableMemoryBytes: 8 * GiB, freeDiskBytes: 8 * GB, [field]: undefined }).ready, false);
  }
  // The answer names the settings the run trained with: the worker's
  // step-down when it took one.
  measured = { selected: 'baseline', baseline: { score: 1 }, adapted: { score: 1, nonzeroLoRABParameters: 4 } };
  const finished = { ...legacy, availableMemoryBytes: 8 * GiB, freeDiskBytes: 8 * GB };
  const planned = await tune({ ...finished, memoryBytes: 16 * GiB });
  const plan = tuningTier({ ...finished, memoryBytes: 16 * GiB }).recipe;
  assert.equal(planned.prepared.tuning.settings, plan.label);
  assert.match(planned.answer.text, new RegExp('Training used ' + plan.label + ', fitted to this Mac’s free memory'));
  measured = { ...measured, tuning: { used: { label: plan.fallbacks[0].label } } };
  const steppedDown = await tune({ ...finished, memoryBytes: 16 * GiB });
  assert.equal(steppedDown.prepared.tuning.settings, plan.fallbacks[0].label);
  measured = { selected: 'baseline', baseline: { score: 1 }, adapted: { score: 1, nonzeroLoRABParameters: 4 } };
  haveRuntime = false;
  const before = invocations.length;
  await assert.rejects(tune({ ...legacy, memoryBytes: 24 * GiB, availableMemoryBytes: 8 * GiB, freeDiskBytes: 8 * GB }), /Download the local learning setup/);
  assert.equal(invocations.length, before);
  console.log('raw tuning boundaries passed');

  // The launch check (PR 44) reads this Mac again with the same budget rule.
  // It keeps the planned settings, and refuses only when the memory free now
  // can't hold even the smallest settings the worker could step down to.
  {
    const { checkWeightTuningResources } = await import('../../lib/health.mjs?launch=' + serial++);
    [total, available, disk] = [32 * GiB, 20 * GiB, 100 * GB];
    const first = await checkWeightTuningResources('changed');
    const recipe = first.recipe;
    const smallest = Math.ceil(smallestPeakBytes(recipe) + headroomBytes(total));
    available = smallest;
    const later = await checkWeightTuningResources('changed', recipe);
    assert.ok(later.budget.budgetBytes < recipe.estimatedPeakBytes, 'less is free than planned, but the worker can step down');
    available = smallest - 1;
    await assert.rejects(checkWeightTuningResources('Less memory is free than planned', recipe), /Less memory is free than planned/);
    available = freeBoundary - 1;
    await assert.rejects(checkWeightTuningResources('changed', recipe), /Tuning needs about .* GB of free memory/);
    console.log('launch check uses the same budget');
  }

  // The failed chat retains the original setup brief and exact model. An
  // ordinary continuation needs chat resources, even when the brief says tune.
  const trainingRequest = 'Tune a local model for short labels';
  const ordinaryRequest = 'Write a note asking when the room is available.';
  const id = crypto.randomUUID(), parent = crypto.randomUUID();
  records['task:' + id] = { id, kind: 'conversation', recipeKind: 'general', request: trainingRequest, modelRequest: trainingRequest,
    model, status: 'failed', taskPlan: { key: 'old' }, prepared, turns: [{ id: parent, request: 'Write a reminder.' }] };
  // Enough free memory to chat, not enough to tune (an estimate).
  [total, available, disk] = [32 * GiB, 6 * GiB - 1, 8 * GB];
  const turn = { kind: 'general', mode: 'respond', allowSetup: false, turnId: crypto.randomUUID(), parent, request: ordinaryRequest };
  const queued = [];
  const enqueue = async (kind, taskId, payload) => {
    const job = { id: crypto.randomUUID(), kind, taskId, payload, status: 'queued' };
    queued.push(job);
    return job;
  };
  const explicit = await conversationPlan({ taskId: id, request: trainingRequest });
  assert.match(explicit.error, /free memory/);
  await assert.rejects(queueConversation(id, { ...turn, request: trainingRequest }, enqueue), /free memory/);
  await assert.rejects(queueConversation(id, { ...turn, mode: 'tune', examples }, enqueue), /free memory/);

  sameAccount = false;
  await assert.rejects(conversationPlan({ taskId: id, request: ordinaryRequest }), /Reopen the conversation/);
  await assert.rejects(queueConversation(id, turn, enqueue), /This conversation changed/);
  sameAccount = true;

  cachedRuntime = false;
  await assert.rejects(queueConversation(id, turn, enqueue), /Approve the local download/);
  cachedRuntime = true;
  available = 4 * GiB;
  assert.match((await conversationPlan({ taskId: id, request: ordinaryRequest })).error, /5 GB available/);
  await assert.rejects(queueConversation(id, turn, enqueue), /5 GB available/);
  assert.equal(queued.length, 0);

  available = 6 * GiB - 1;
  const ordinary = await conversationPlan({ taskId: id, request: ordinaryRequest });
  assert.equal(ordinary.error, null);
  assert.equal(ordinary.tuning, undefined);
  assert.equal(ordinary.model.id, model.id);
  assert.equal(ordinary.model.revision, model.revision);
  assert.equal(ordinary.modelCached, true);
  assert.equal(ordinary.runtimeReady, true);
  const reply = await queueConversation(id, { ...turn, planKey: ordinary.plan.key }, enqueue);
  assert.equal(queued.length, 1);
  assert.equal(reply.payload.request, ordinaryRequest);
  assert.equal(reply.payload.mode, 'respond');
  assert.equal(reply.payload.allowSetup, false);
  assert.equal(records['task:' + id].modelRequest, trainingRequest);
  console.log('saved training intent does not block an ordinary cached reply');
} finally {
  process.chdir(previous);
  await fs.rm(scratch, { recursive: true, force: true });
}

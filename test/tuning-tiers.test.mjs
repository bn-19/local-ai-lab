// Tuning on the Macs most people own: which recipe each Mac gets and what
// every gate tells the person, checked against simulated machines (no real
// hardware is read, nothing trains).
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { TUNING_RECIPES, TUNING_REQUIREMENTS, RECIPE_PEAK_GB, publicTuningTier, recipeFor, tuningTier } from '../lib/tuning-tiers.mjs';
import { tuningNeeds, TUNING_MEMORY_SHARE } from '../lib/mac-capability.mjs';
import { conversationTuningTier, tuneConversation } from '../lib/task-tuning.mjs';
import { selectTextSetup } from '../lib/conversation-model.mjs';
import { improvementTuningTier } from '../lib/improvement-runtime.mjs';
import { ALL_PROFILES, EDGE_PROFILES, MAC_PROFILES, macFacts } from './fixtures/mac-profiles.mjs';

test('each simulated Mac gets the expected tier, recipe and requirements', () => {
  for (const { name, machine, tier, ready, reason } of ALL_PROFILES) {
    const result = tuningTier(machine);
    assert.equal(result.tier, tier, name);
    assert.equal(result.ready, ready, name);
    assert.equal(typeof result.summary, 'string', name);
    if (tier === 'none') {
      assert.equal(result.recipe, null, name);
      assert.equal(result.requirements, null, name);
      assert.match(result.summary, /You can still chat with local models/, name + ' says chatting still works');
    } else {
      assert.equal(result.recipe, TUNING_RECIPES[tier], name);
      assert.equal(result.requirements, TUNING_REQUIREMENTS[tier], name);
      assert.match(result.summary, new RegExp('^Your ' + machine.memoryGB + ' GB Mac uses ' + (tier === 'compact' ? 'a lighter' : 'the full') + ' tuning recipe'), name);
      assert.doesNotMatch(result.summary, /\bfits?\b|will (finish|succeed|work)|measured on/i, name);
      if (tier === 'compact') assert.match(result.summary, /an estimate; it hasn’t been measured yet/, name);
    }
    if (ready) assert.equal(result.reason, null, name);
    else {
      assert.equal(typeof result.reason, 'string', name);
      assert.ok(result.need && result.need.length < 40, name + ' has a short status line');
    }
    if (reason) assert.match(result.reason, reason, name);
  }
});

test('the compact recipe is strictly lighter than the standard one and asks less of the Mac', () => {
  const { standard, compact } = TUNING_RECIPES;
  for (const key of ['numLayers', 'rank', 'maxSeqLength', 'iterations', 'mlxMemoryLimitGB']) assert.ok(compact[key] < standard[key], key);
  for (const key of ['batchSize', 'scale', 'dropout', 'learningRate']) assert.equal(compact[key], standard[key], key);
  assert.ok(TUNING_REQUIREMENTS.compact.availableMemoryGB < TUNING_REQUIREMENTS.standard.availableMemoryGB);
  assert.ok(TUNING_REQUIREMENTS.compact.memoryGB < TUNING_REQUIREMENTS.standard.memoryGB);
  // The MLX allocator setting never exceeds the free memory a tier asks for.
  for (const tier of ['standard', 'compact']) assert.ok(TUNING_RECIPES[tier].mlxMemoryLimitGB <= TUNING_REQUIREMENTS[tier].availableMemoryGB, tier);
  // The standard recipe is the one the app ran before tiers existed.
  assert.deepEqual({ ...standard, tier: undefined, label: undefined },
    { tier: undefined, label: undefined, numLayers: 8, rank: 8, scale: 16, dropout: 0, batchSize: 1, maxSeqLength: 1024, iterations: 40, learningRate: 0.0001, mlxMemoryLimitGB: 8 });
  assert.throws(() => recipeFor('none'), /Unreviewed/);
  assert.throws(() => recipeFor('__proto__'), /Unreviewed/);
  assert.ok(Object.isFrozen(standard) && Object.isFrozen(TUNING_RECIPES));
});

test('recipe boundaries come from each recipe’s estimated peak, not fixed memory lines; missing or odd readings never tune', () => {
  const mac = memoryGB => macFacts(memoryGB, 12, 50);
  // Peak within the tuning share of memory: 6 GB / 0.375 = 16 GB, 8 GB / 0.375 = 21.3, rounded up to 22 GB.
  assert.deepEqual(RECIPE_PEAK_GB, { standard: 8, compact: 6 });
  for (const tier of ['standard', 'compact']) {
    assert.deepEqual(TUNING_REQUIREMENTS[tier], tuningNeeds(RECIPE_PEAK_GB[tier]), tier);
    assert.ok(RECIPE_PEAK_GB[tier] <= TUNING_REQUIREMENTS[tier].memoryGB * TUNING_MEMORY_SHARE, tier);
  }
  assert.deepEqual(TUNING_REQUIREMENTS.compact, { memoryGB: 16, availableMemoryGB: 6, freeDiskGB: 8 });
  assert.deepEqual(TUNING_REQUIREMENTS.standard, { memoryGB: 22, availableMemoryGB: 8, freeDiskGB: 8 });
  assert.equal(tuningTier(mac(15)).tier, 'none');
  assert.equal(tuningTier(mac(16)).tier, 'compact');
  assert.equal(tuningTier(mac(21)).tier, 'compact');
  assert.equal(tuningTier(mac(22)).tier, 'standard');
  assert.equal(tuningTier(mac(24)).tier, 'standard');
  // A rounded memoryGB reading alone never decides: only exact bytes do.
  assert.equal(tuningTier({ platform: 'darwin', arch: 'arm64', memoryGB: 64, availableMemoryBytes: 32 * 2 ** 30, freeDiskBytes: 1e11 }).tier, 'none');
  for (const machine of [undefined, null, {}, { platform: 'darwin', arch: 'arm64' }, { ...mac(32), memoryBytes: NaN }, { ...mac(32), memoryBytes: '34359738368' }])
    assert.equal(tuningTier(machine).ready, false);
  assert.match(tuningTier({ ...mac(24), freeDiskBytes: null }).reason, /didn’t report its free disk/);
  assert.deepEqual(Object.keys(publicTuningTier(mac(16))).sort(), ['ready', 'reason', 'requirements', 'summary', 'tier']);
});

test('Tune with examples: the gate on each simulated Mac, before any training starts', async () => {
  const job = { id: 'job', payload: { examples: [] } };
  const task = { model: { runtime: 'mlx' } };
  const prepared = { binding: { base: { repository: 'test' } } };
  const signal = new AbortController().signal;
  for (const { name, machine, tier, ready, reason } of ALL_PROFILES) {
    if (ready) {
      assert.equal(conversationTuningTier(machine).tier, tier, name);
      // The hardware-probe fixture exercises ready runs with a stubbed account and trainer.
    } else {
      assert.throws(() => conversationTuningTier(machine), reason ?? /./, name);
      await assert.rejects(tuneConversation(job, task, prepared, 'System', signal, async () => {}, { machine }), error => error.message === tuningTier(machine).reason, name);
    }
  }
  await assert.rejects(tuneConversation(job, { model: { runtime: 'ollama' } }, prepared, 'System', signal, async () => {}, { machine: MAC_PROFILES[1].machine }), /local MLX model/);
});

test('a training request: the setup each simulated Mac is offered', () => {
  const cached = { modelCached: true, runtimeReady: true, setupDownloadBytes: 0 };
  const request = 'Tune a local model for short labels.';
  for (const { name, machine, tier, ready } of ALL_PROFILES) {
    const setup = selectTextSetup('general', request, null, { machine, runtimes: { ollama: { ready: true } }, models: [] }, cached);
    const appleSilicon = machine.platform === 'darwin' && machine.arch === 'arm64';
    const smallMac = machine.memoryGB < 8 || machine.availableMemoryGB < 5;
    const expected = tuningTier(machine);
    if (!appleSilicon || smallMac) assert.ok(setup.error, name + ' cannot run the MLX model at all');
    else assert.equal(setup.error, ready ? null : expected.reason, name);
    assert.equal(setup.model.runtime, 'mlx', name);
    assert.equal(setup.tuning.tier, tier, name);
    const needs = expected.requirements ?? TUNING_REQUIREMENTS.compact;
    assert.deepEqual(setup.hardware, { memoryGB: needs.memoryGB, availableGB: needs.availableMemoryGB, diskGB: needs.freeDiskGB }, name);
    if (tier === 'compact') assert.match(setup.selectionBasis, /lighter tuning recipe/, name);
  }
  const sixteen = selectTextSetup('general', request, null, { machine: MAC_PROFILES[1].machine, runtimes: { ollama: { ready: true } }, models: [] }, cached);
  assert.equal(sixteen.error, null, 'a 16 GB Mac can start a training request');
  assert.deepEqual(sixteen.hardware, { memoryGB: 16, availableGB: 6, diskGB: 8 });
});

test('background improvement: the check inside each run on each simulated Mac', () => {
  for (const { name, machine, tier, ready } of ALL_PROFILES) {
    if (ready) assert.equal(improvementTuningTier(machine).tier, tier, name);
    else assert.throws(() => improvementTuningTier(machine), error => error.message === tuningTier(machine).reason, name);
  }
  // Edge profiles that could tune once memory or disk frees up say how.
  for (const { name, machine, tier, ready } of EDGE_PROFILES.filter(profile => profile.tier !== 'none' && !profile.ready))
    assert.throws(() => improvementTuningTier(machine), /free memory|free disk/, name + ' (' + tier + ', ready ' + ready + ')');
});

test('finetune hands the worker the tier’s LoRA settings and records the tier', () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', 'test/fixtures/tuning-recipes.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('the training worker reads the tier’s MLX allocator setting and refuses unreviewed limits', () => {
  const script = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("worker", "scripts/finetune-worker.py")',
    'worker = importlib.util.module_from_spec(spec); spec.loader.exec_module(worker)',
    'out = []',
    'for manifest in json.loads(sys.stdin.read()):',
    '    try: out.append(worker._memory_limit_gb(manifest))',
    '    except ValueError as error: out.append(str(error))',
    'print(json.dumps(out))',
  ].join('\n');
  const manifests = [
    { requireCriticalGate: true, tuning: { tier: 'standard', mlxMemoryLimitGB: 8 } },
    { requireCriticalGate: true, tuning: { tier: 'compact', mlxMemoryLimitGB: 6 } },
    { requireCriticalGate: true, tuning: null },
    { requireCriticalGate: false },
    { tuning: { mlxMemoryLimitGB: 64 } },
    { tuning: { mlxMemoryLimitGB: 6.5 } },
    { tuning: 'compact' },
  ];
  const result = spawnSync('python3', ['-I', '-c', script], { encoding: 'utf8', input: JSON.stringify(manifests) });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [8, 6, 8, 16, 'Unreviewed tuning memory limit', 'Unreviewed tuning memory limit', 'Unreviewed tuning memory limit']);
});

test('raw hardware bytes reach setup, manual tuning and the offline runner', () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', 'test/fixtures/tuning-hardware-probe.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /raw tuning boundaries passed/);
});

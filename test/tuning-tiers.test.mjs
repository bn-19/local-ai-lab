// Tuning sized to each Mac's own readings: what each simulated Mac gets and
// what every gate tells the person. No real hardware is read and nothing
// trains. There are no memory brackets to test: the properties below hold for
// every Mac size, from 8 GB to the 512 GB Mac Studio.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  MINIMUM_PEAK_BYTES, PERSONAL_PROFILE_RECIPE, SMALL_TUNING_BASE, TUNING_BASE, TUNING_BASES, checkedRecipe, minimumPeakBytes, estimatePeakBytes, headroomBytes, minimumMemoryGB,
  minimumRequirements, planTuning, publicTuningTier, smallestPeakBytes, tuningBudget, tuningTier,
} from '../lib/tuning-tiers.mjs';
import { conversationTuningTier, tuneConversation } from '../lib/task-tuning.mjs';
import { selectTextSetup } from '../lib/conversation-model.mjs';
import { improvementTuningTier } from '../lib/improvement-runtime.mjs';
import { ALL_PROFILES, EDGE_PROFILES, MAC_PROFILES, macFacts } from './fixtures/mac-profiles.mjs';

const GiB = 2 ** 30;
// How the rule ranks settings: room for a full example first, then tuned layers, then sequence length.
const strength = recipe => [recipe.maxSeqLength >= 768 ? 1 : 0, recipe.numLayers, recipe.maxSeqLength];
const atLeast = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true; };

test('each simulated Mac can or can’t tune as expected, with a reason when it can’t', () => {
  for (const { name, machine, tier, ready, reason } of ALL_PROFILES) {
    const result = tuningTier(machine);
    assert.equal(result.tier, tier, name);
    assert.equal(result.ready, ready, name);
    if (tier === 'none') {
      assert.equal(result.recipe, null, name);
      assert.match(result.summary, /You can still chat with local models/, name + ' says chatting still works');
    } else {
      assert.equal(result.recipe, checkedRecipe(result.recipe), name);
      assert.match(result.summary, /sized to the memory free when it starts/, name);
      assert.match(result.summary, /an estimate until a short trial run measures it/, name);
      assert.match(result.summary, new RegExp(result.recipe.label), name);
    }
    if (ready) assert.equal(result.reason, null, name);
    else {
      assert.equal(typeof result.reason, 'string', name);
      assert.ok(result.need && result.need.length < 40, name + ' has a short status line');
    }
    if (reason) assert.match(result.reason, reason, name);
  }
});

test('no Mac size is written into the rule: the settings follow the budget, not the model of Mac', () => {
  const source = readFileSync('lib/tuning-tiers.mjs', 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '');
  assert.doesNotMatch(source, /\b(16|18|24|32|36|48|64|96|128)\s*\*\s*GiB|memoryGB\s*[<>]=?|memoryBytes\s*[<>]=?\s*\d/, 'no memory brackets in code');
  // Two Macs with the same budget get the same settings, whatever their size.
  for (const budgetGiB of [4.2, 4.5, 4.8, 5.1, 6, 40]) {
    const plans = [16, 24, 32, 64, 512].map(memoryGB => {
      const memoryBytes = memoryGB * GiB;
      return tuningTier({ platform: 'darwin', arch: 'arm64', memoryBytes, freeDiskBytes: 100e9,
        availableMemoryBytes: Math.ceil(budgetGiB * GiB + headroomBytes(memoryBytes)) }).recipe;
    });
    for (const plan of plans) assert.deepEqual(strength(plan), strength(plans[0]), budgetGiB + ' GiB budget');
  }
});

test('more free memory never gives weaker settings, and every plan fits its budget', () => {
  for (const tuned of TUNING_BASES) {
  let previous = null;
  for (let budget = 2 * GiB; budget <= 64 * GiB; budget += GiB / 32) {
    const plan = planTuning(budget, tuned);
    if (!plan) { assert.ok(budget < minimumPeakBytes(tuned), String(budget)); continue; }
    assert.deepEqual(plan.base, { id: tuned.id, revision: tuned.revision, name: tuned.name });
    assert.match(plan.label, new RegExp(' of ' + tuned.layers + ' layers'));
    assert.ok(plan.estimatedPeakBytes <= budget, 'fits');
    assert.ok(plan.mlxMemoryLimitGB >= Math.ceil(plan.estimatedPeakBytes / GiB) && plan.mlxMemoryLimitGB <= 16, 'allocator guideline');
    assert.ok(plan.rank >= 4 && plan.batchSize === 1 && plan.maxSeqLength >= 640, 'sane settings');
    let last = plan.estimatedPeakBytes;
    for (const step of plan.fallbacks) {
      assert.ok(step.estimatedPeakBytes < last, 'each step-down uses less memory');
      assert.ok(step.numLayers <= plan.numLayers && step.maxSeqLength <= plan.maxSeqLength, 'step-downs are smaller');
      last = step.estimatedPeakBytes;
    }
    if (previous) assert.ok(atLeast(strength(plan), strength(previous)), 'not weaker at ' + budget);
    previous = plan;
  }
  assert.equal(planTuning(minimumPeakBytes(tuned) - 1, tuned), null);
  assert.ok(planTuning(minimumPeakBytes(tuned), tuned));
  }
  // The smaller base needs less memory for the same settings, so it is the overall minimum.
  assert.equal(MINIMUM_PEAK_BYTES, minimumPeakBytes(SMALL_TUNING_BASE));
  assert.ok(minimumPeakBytes(SMALL_TUNING_BASE) < minimumPeakBytes(TUNING_BASE));
  assert.equal(planTuning(8 * GiB, { ...TUNING_BASE }), null, 'only reviewed bases are planned');
  // The estimate grows with every setting it depends on.
  const base = { numLayers: 8, rank: 8, maxSeqLength: 768 };
  for (const [key, value] of [['numLayers', 12], ['rank', 16], ['maxSeqLength', 1024], ['batchSize', 2]])
    assert.ok(estimatePeakBytes({ ...base, [key]: value }) > estimatePeakBytes(base), key);
  assert.ok(estimatePeakBytes(base) > (TUNING_BASE.weightsGiB + TUNING_BASE.runtimeGiB) * GiB);
});

test('the least memory to tune, and what a busy Mac needs free, are derived from the estimate', () => {
  for (const tuned of TUNING_BASES) {
    const least = minimumMemoryGB(minimumPeakBytes(tuned));
    const idle = memoryGB => planTuning(tuningBudget({ memoryBytes: memoryGB * GiB }).bestCaseBytes, tuned);
    assert.ok(idle(least), least + ' GB can tune ' + tuned.name + ' when idle');
    assert.equal(idle(least - 1), null, (least - 1) + ' GB cannot');
  }
  // Each Mac gets the strongest base its idle budget holds: the 1.7B from 8 GB, the 4B from 9 GB.
  const minimum = minimumMemoryGB();
  assert.equal(minimum, 8);
  assert.equal(tuningTier(macFacts(8, 6, 100)).base, SMALL_TUNING_BASE);
  assert.equal(tuningTier(macFacts(16, 8, 100)).base, TUNING_BASE);
  assert.equal(tuningTier(macFacts(minimumMemoryGB(minimumPeakBytes(TUNING_BASE)), 8, 100)).base, TUNING_BASE);
  // A chat keeps the base it was made with: a 4B chat on an 8 GB Mac says a new chat can tune the 1.7B.
  const bound = tuningTier(macFacts(8, 6, 100), { base: { repository: TUNING_BASE.id } });
  assert.equal(bound.tier, 'none');
  assert.match(bound.reason, /Tuning Qwen3 4B needs about 4\.2 GB .*about 9 GB in all.*A new chat can tune Qwen3 1\.7B on this Mac/);
  assert.equal(tuningTier(macFacts(32, 16, 100), { base: { repository: SMALL_TUNING_BASE.id } }).base, SMALL_TUNING_BASE, 'a 1.7B chat stays on the 1.7B');
  assert.deepEqual(minimumRequirements(), { memoryGB: minimum, availableMemoryGB: Math.ceil((MINIMUM_PEAK_BYTES + 1.5 * GiB) / GiB * 10) / 10, freeDiskGB: 8 });
  // The free memory a Mac needs grows with its headroom, not a bracket.
  const free = memoryGB => tuningTier(macFacts(memoryGB, 1, 100)).requirements.availableMemoryGB;
  assert.ok(free(64) > free(32) && free(32) > free(16));
});

test('missing or odd readings never tune', () => {
  const mac = macFacts(32, 12, 50);
  for (const machine of [undefined, null, {}, { platform: 'darwin', arch: 'arm64' }, { ...mac, memoryBytes: NaN }, { ...mac, memoryBytes: '34359738368' },
    { ...mac, availableMemoryBytes: 1.5 }, { ...mac, freeDiskBytes: -1 }])
    assert.equal(tuningTier(machine).ready, false);
  // Rounded display values never establish eligibility.
  assert.equal(tuningTier({ platform: 'darwin', arch: 'arm64', memoryGB: 32, availableMemoryGB: 16, freeDiskGB: 100 }).ready, false);
  assert.match(tuningTier({ ...mac, freeDiskBytes: null }).reason, /didn’t report its free disk/);
  const shown = publicTuningTier(mac);
  assert.deepEqual(Object.keys(shown).sort(), ['model', 'ready', 'reason', 'requirements', 'settings', 'summary', 'tier']);
  assert.deepEqual(shown.model, { id: TUNING_BASE.id, revision: TUNING_BASE.revision, name: 'Qwen3 4B' });
  assert.deepEqual(Object.keys(shown.settings).sort(), ['budgetGB', 'estimatedPeakGB', 'forNow', 'label', 'maxSeqLength', 'numLayers', 'rank']);
  assert.equal(publicTuningTier(macFacts(8, 4, 100)).settings.forNow, false, 'a busy 8 GB Mac only sees its idle settings');
  assert.equal(publicTuningTier(macFacts(6, 3, 100)).settings, null);
});

test('unreviewed settings are refused before the worker sees them', () => {
  const plan = planTuning(8 * GiB);
  assert.equal(checkedRecipe(plan), plan);
  assert.equal(checkedRecipe(PERSONAL_PROFILE_RECIPE), PERSONAL_PROFILE_RECIPE);
  for (const bad of [null, 'standard', { ...plan, numLayers: 99 }, { ...plan, rank: 0 }, { ...plan, maxSeqLength: 64 }, { ...plan, mlxMemoryLimitGB: 64 },
    { ...plan, mlxMemoryLimitGB: 6.5 }, { ...plan, learningRate: 1 }, { ...plan, scale: 99 }, { ...plan, dropout: 0.5 }, { ...plan, budgetBytes: -1 },
    { ...plan, fallbacks: 'x' }, { ...plan, fallbacks: [{ numLayers: 99, rank: 4, maxSeqLength: 640, label: 'x' }] },
    { ...plan, fallbacks: [{ numLayers: 2, rank: 4, maxSeqLength: 640 }] }])
    assert.throws(() => checkedRecipe(bad), /Unreviewed tuning settings/);
  assert.equal(smallestPeakBytes(plan), plan.fallbacks.at(-1).estimatedPeakBytes);
  assert.equal(smallestPeakBytes(PERSONAL_PROFILE_RECIPE), undefined);
});

test('Tune with examples: the gate on each simulated Mac, before any training starts', async () => {
  const job = { id: 'job', payload: { examples: [] } };
  // A chat set up on this Mac is bound to the base its idle memory can tune.
  const chatOn = machine => ({ model: { runtime: 'mlx', id: tuningTier(machine).base?.id ?? TUNING_BASE.id } });
  const prepared = { binding: { base: { repository: 'test' } } };
  const signal = new AbortController().signal;
  for (const { name, machine, tier, ready, reason } of ALL_PROFILES) {
    if (ready) {
      const planned = conversationTuningTier(machine);
      assert.equal(planned.tier, tier, name);
      assert.ok(planned.recipe.estimatedPeakBytes <= planned.budget.budgetBytes, name + ' fits its own budget');
    } else {
      assert.throws(() => conversationTuningTier(machine), reason ?? /./, name);
      await assert.rejects(tuneConversation(job, chatOn(machine), prepared, 'System', signal, async () => {}, { machine }), error => error.message === tuningTier(machine).reason, name);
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
    const expected = tuningTier(machine);
    // The 1.7B needs about 3 GB free to chat, the 4B about 5 GB (estimates).
    const smallMac = machine.memoryGB < 8 || machine.availableMemoryGB < (expected.base === SMALL_TUNING_BASE ? 3 : 5);
    assert.equal(setup.model.id, expected.base?.id ?? TUNING_BASE.id, name + ' is set up with the base its memory can tune');
    if (!appleSilicon || smallMac) assert.ok(setup.error, name + ' cannot run the MLX model at all');
    else assert.equal(setup.error, ready ? null : expected.reason, name);
    assert.equal(setup.model.runtime, 'mlx', name);
    assert.equal(setup.tuning.tier, tier, name);
    const needs = expected.requirements ?? minimumRequirements();
    assert.deepEqual(setup.hardware, { memoryGB: needs.memoryGB, availableGB: needs.availableMemoryGB, diskGB: needs.freeDiskGB }, name);
    if (tier !== 'none') assert.match(setup.selectionBasis, /sized to the memory free when it starts/, name);
  }
  const sixteen = selectTextSetup('general', request, null, { machine: MAC_PROFILES[1].machine, runtimes: { ollama: { ready: true } }, models: [] }, cached);
  assert.equal(sixteen.error, null, 'a 16 GB Mac can start a training request');
  assert.equal(sixteen.hardware.memoryGB, minimumMemoryGB(minimumPeakBytes(TUNING_BASE)));
  const eight = selectTextSetup('general', request, null, { machine: macFacts(8, 5, 100), runtimes: { ollama: { ready: true } }, models: [] },
    { ...cached, smallModelCached: true });
  assert.equal(eight.error, null, 'an 8 GB M1 with about 5 GB free can start a training request');
  assert.equal(eight.model.id, SMALL_TUNING_BASE.id);
  assert.match(eight.selectionBasis, /smaller reviewed 4-bit MLX model \(Qwen3 1\.7B\)/);
});

test('background improvement: the check inside each run on each simulated Mac', () => {
  for (const { name, machine, tier, ready } of ALL_PROFILES) {
    if (ready) assert.equal(improvementTuningTier(machine).tier, tier, name);
    else assert.throws(() => improvementTuningTier(machine), error => error.message === tuningTier(machine).reason, name);
  }
  // Edge profiles that could tune once memory or disk frees up say how.
  for (const { name, machine } of EDGE_PROFILES.filter(profile => profile.tier !== 'none' && !profile.ready))
    assert.throws(() => improvementTuningTier(machine), /free memory|free disk/, name);
});

test('finetune hands the worker the fitted LoRA settings and records them', () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', 'test/fixtures/tuning-recipes.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

const worker = (body, input) => spawnSync('python3', ['-I', '-c', [
  'import importlib.util, json, sys, subprocess, pathlib, tempfile',
  'spec = importlib.util.spec_from_file_location("worker", "scripts/finetune-worker.py")',
  'worker = importlib.util.module_from_spec(spec); spec.loader.exec_module(worker)',
  'worker._announce = lambda message: None',
  body,
].join('\n')], { encoding: 'utf8', input: JSON.stringify(input) });

test('the training worker reads the MLX allocator setting and refuses unreviewed limits', () => {
  const manifests = [
    { requireCriticalGate: true, tuning: { tier: 'fitted', mlxMemoryLimitGB: 7 } },
    { requireCriticalGate: true, tuning: { tier: 'fitted', mlxMemoryLimitGB: 5 } },
    { requireCriticalGate: true, tuning: null },
    { requireCriticalGate: false },
    { tuning: { mlxMemoryLimitGB: 64 } },
    { tuning: { mlxMemoryLimitGB: 6.5 } },
    { tuning: 'compact' },
  ];
  const result = worker([
    'out = []',
    'for manifest in json.loads(sys.stdin.read()):',
    '    try: out.append(worker._memory_limit_gb(manifest))',
    '    except ValueError as error: out.append(str(error))',
    'print(json.dumps(out))',
  ].join('\n'), manifests);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [7, 5, 8, 16, 'Unreviewed tuning memory limit', 'Unreviewed tuning memory limit', 'Unreviewed tuning memory limit']);
});

// The worker's trial run and step-down, with each subprocess simulated: a
// scenario lists what each trial or training attempt does.
const fitScript = `
cases = json.loads(sys.stdin.read())
out = []
for case in cases:
    run = pathlib.Path(tempfile.mkdtemp())
    worker._write_json(run / 'config.json', {'num_layers': 0, 'max_seq_length': 0, 'iters': 40, 'lora_parameters': {'rank': 0, 'dropout': 0, 'scale': 16}})
    script = list(case['script'])
    calls = []
    def phase(name, run, started, capture=False):
        calls.append([name, worker._json_load(run / ('trial-config.json' if name == 'trial' else 'config.json'))['num_layers']])
        step = script.pop(0)
        if step.get('peak') is not None:
            worker._write_json(run / 'trial.json', {'peakMemoryBytes': step['peak'], 'seconds': 1})
        return subprocess.CompletedProcess([name], step.get('code', 0), stderr=step.get('stderr', '').encode())
    worker._phase = phase
    result = {'calls': calls}
    try:
        fit = worker._fit_settings(run, case['manifest'], 0)
        if fit is not None and case.get('train'):
            worker._train_with_step_down(run, 0, fit)
        result['fit'] = fit and {k: fit[k] for k in ('used', 'trials', 'stepDowns')}
        result['config'] = worker._json_load(run / 'config.json')
        result['tuning'] = worker._tuning_result(case['manifest'], fit)
    except Exception as error:
        result['error'] = type(error).__name__ + ': ' + str(error)
    out.append(result)
print(json.dumps(out))
`;

test('the worker measures a short trial run and steps down before and during training', () => {
  const plan = planTuning(5.2 * GiB);
  assert.ok(plan.fallbacks.length >= 3);
  const manifest = { tuning: { tier: plan.tier, label: plan.label, mlxMemoryLimitGB: plan.mlxMemoryLimitGB, estimatedPeakBytes: plan.estimatedPeakBytes,
    settings: { numLayers: plan.numLayers, rank: plan.rank, maxSeqLength: plan.maxSeqLength }, budgetBytes: plan.budgetBytes, fallbacks: plan.fallbacks } };
  const budget = plan.budgetBytes;
  const [first, second] = plan.fallbacks;
  const cases = [
    { manifest, script: [{ peak: Math.floor(budget * 0.6) }] },
    { manifest, script: [{ peak: Math.floor(budget * 0.95) }, { peak: Math.floor(budget * 0.7) }] },
    { manifest, script: [{ code: -9 }, { code: 1, stderr: '[metal::malloc] Unable to allocate 2147483648 bytes' }, { peak: Math.floor(budget * 0.5) }] },
    { manifest, script: [{ code: -9 }, { code: -9 }, { code: -9 }] },
    { manifest, script: [{ code: 1, stderr: 'ValueError: An example is too long for local tuning. Shorten it and retry.' }, { code: 1, stderr: 'An example is too long for local tuning. Shorten it and retry.' }, { code: 1, stderr: 'An example is too long for local tuning. Shorten it and retry.' }] },
    { manifest, script: [{ code: 1, stderr: 'Traceback: KeyError' }] },
    { manifest, train: true, script: [{ peak: Math.floor(budget * 0.6) }, { code: -9 }, { code: 0 }] },
    { manifest, train: true, script: [{ peak: Math.floor(budget * 0.6) }, { code: 1, stderr: 'boom' }] },
    { manifest: { tuning: { tier: 'personal', label: 'Personal profile recipe', mlxMemoryLimitGB: 8 } }, script: [] },
    { manifest: { tuning: { ...manifest.tuning, fallbacks: [{ numLayers: 2 }] } }, script: [] },
  ];
  const result = worker(fitScript, cases);
  assert.equal(result.status, 0, result.stderr);
  const [fits, nearLimit, outOfMemory, neverFits, tooLong, otherFailure, trainingStepDown, trainingFailure, personal, unreviewed] = JSON.parse(result.stdout);
  // The planned settings fit with room to spare: training uses them.
  assert.deepEqual(fits.calls, [['trial', plan.numLayers]]);
  assert.equal(fits.fit.used.label, plan.label);
  assert.equal(fits.fit.used.measuredPeakBytes, Math.floor(budget * 0.6));
  assert.deepEqual([fits.config.num_layers, fits.config.lora_parameters.rank, fits.config.max_seq_length, fits.config.iters], [plan.numLayers, plan.rank, plan.maxSeqLength, 40]);
  assert.deepEqual(fits.tuning.used.label, plan.label);
  assert.deepEqual(fits.tuning.stepDowns, []);
  // Within a tenth of the budget: one step smaller.
  assert.deepEqual(nearLimit.calls.map(([, layers]) => layers), [plan.numLayers, first.numLayers]);
  assert.equal(nearLimit.fit.used.label, first.label);
  assert.deepEqual(nearLimit.fit.trials.map(trial => trial.fits), [false, true]);
  assert.deepEqual([nearLimit.config.num_layers, nearLimit.config.max_seq_length], [first.numLayers, first.maxSeqLength]);
  // Killed or out of memory: smaller again.
  assert.equal(outOfMemory.fit.used.label, second.label);
  assert.deepEqual(outOfMemory.fit.trials.map(trial => trial.failed ?? 'fit'), ['memory', 'memory', 'fit']);
  assert.match(neverFits.error, /RuntimeError: This Mac doesn’t have enough free memory to tune right now/);
  assert.equal(neverFits.calls.length, 3, 'at most three trials');
  assert.match(tooLong.error, /ValueError: An example is too long/);
  assert.match(otherFailure.error, /CalledProcessError/, 'other failures are not mistaken for memory');
  // Out of memory during training: the next smaller settings, recorded.
  assert.deepEqual(trainingStepDown.calls.map(([name]) => name), ['trial', 'train', 'train']);
  assert.deepEqual(trainingStepDown.fit.stepDowns, [{ from: plan.label, to: first.label }]);
  assert.equal(trainingStepDown.config.num_layers, first.numLayers);
  assert.equal(trainingStepDown.tuning.used.label, first.label);
  assert.equal(trainingStepDown.tuning.used.measuredPeakBytes, null);
  assert.match(trainingFailure.error, /CalledProcessError/);
  // Settings that weren't fitted (personal profiles) skip the trial.
  assert.deepEqual([personal.calls, personal.fit], [[], null]);
  assert.match(unreviewed.error, /Unreviewed tuning settings/);
});

test('raw hardware bytes reach setup, manual tuning, the launch check and the offline runner', () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', 'test/fixtures/tuning-hardware-probe.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /raw tuning boundaries passed/);
  assert.match(result.stdout, /launch check uses the same budget/);
});

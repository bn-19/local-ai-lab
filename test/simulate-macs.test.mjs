import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { simulatedMacs } from './fixtures/simulated-macs.mjs';

const script = fileURLToPath(new URL('../scripts/simulate-macs.mjs', import.meta.url));
const offline = 'data:text/javascript,' + encodeURIComponent(`
  import { syncBuiltinESMExports } from 'node:module';
  import processes from 'node:child_process';
  const unexpected = () => { throw Error('Simulator attempted network access or to start a process'); };
  globalThis.fetch = unexpected;
  for (const name of ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawn', 'spawnSync']) {
    processes[name] = unexpected;
  }
  syncBuiltinESMExports();
`);

function run(args, options = {}) {
  const result = spawnSync(process.execPath, ['--import', offline, script, ...args], {
    encoding: 'utf8', timeout: 10000, ...options,
  });
  assert.ifError(result.error);
  return result;
}

test('simulator outputs current setup and tuning decisions for declared inputs', async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'simulated-macs-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const result = run(['--json'], {
    cwd, env: { ...process.env, LOCAL_LAB_DEVELOPMENT_PORT_PROFILE: 'invalid-fixture-profile' },
  });
  assert.equal(result.status, 0, result.stderr);
  const { simulated, disclaimer, rows } = JSON.parse(result.stdout);
  assert.equal(simulated, true);
  assert.match(disclaimer, /does not measure hardware/);
  assert.deepEqual(rows.map(({ name, machine }) => ({ name, machine })),
    simulatedMacs.map(({ name, machine }) => ({ name, machine })));
  const byName = Object.fromEntries(rows.map(row => [row.name, row]));

  const fresh = byName['8 GB, fresh setup'];
  assert.deepEqual(fresh.welcome, { action: 'review-download', runtime: 'ollama',
    modelId: 'qwen2.5-coder:1.5b', downloadGB: 0.986062089 });
  assert.equal(fresh.catalog.find(({ id }) => id === 'qwen3:4b').fit, 'too-big');
  assert.equal(fresh.codeRecommendation.modelId, 'qwen2.5-coder:1.5b');
  for (const [name, runtime, model] of [
    ['8 GB, cached MLX', 'mlx', 'mlx-community/Qwen3-4B-4bit'],
    ['8 GB, cached Ollama', 'ollama', 'qwen2.5-coder:1.5b'],
  ]) {
    assert.deepEqual(byName[name].welcome, { action: 'ready', runtime, modelId: model, downloadGB: 0 });
  }
  // Settings come from each Mac's own budget, not a size bracket. Every
  // settings estimate fits that Mac's budget, from 16 GB to the 512 GB Studio.
  // The least memory to tune is derived per base model, so it is the same
  // number on every Mac that tunes the same model.
  const minimum = byName['16 GB, half available'].weightTuning.requirements.memoryGB;
  const smallMinimum = byName['8 GB M1, 5 GB free, small model cached'].weightTuning.requirements.memoryGB;
  assert.ok(smallMinimum < minimum, 'the smaller base needs less memory');
  for (const row of rows.filter(row => row.weightTuning.action === 'review-examples')) {
    const { settings, requirements, model } = row.weightTuning;
    assert.ok(settings.estimatedPeakGB <= settings.budgetGB, row.name + ' fits its budget');
    assert.equal(requirements.memoryGB, model === 'Qwen/Qwen3-1.7B-MLX-4bit' ? smallMinimum : minimum,
      row.name + ' the least memory to tune is the same derived number for its model');
    assert.equal(requirements.diskGB, 8);
  }
  // An 8 GB M1: the same budget picks the smaller reviewed base (Qwen3 1.7B).
  // With about half its memory free it waits; with 5 GB free it gets settings.
  // Every figure here is an estimate until a trial run measures it on a Mac.
  const halfFree = byName['8 GB M1, half free'].weightTuning;
  assert.equal(halfFree.action, 'unavailable');
  assert.equal(halfFree.model, 'Qwen/Qwen3-1.7B-MLX-4bit');
  assert.match(halfFree.reason, /about 4\.2 GB of free memory; about 4 GB is free now/);
  assert.equal(halfFree.settings, null);
  assert.equal(byName['8 GB M1, 5 GB free'].weightTuning.action, 'review-download', 'the small model is downloaded after review');
  const m1 = byName['8 GB M1, 5 GB free, small model cached'].weightTuning;
  assert.equal(m1.action, 'review-examples');
  assert.equal(m1.model, 'Qwen/Qwen3-1.7B-MLX-4bit');
  assert.deepEqual(m1.settings, { label: '16 of 28 layers, rank 16, up to 768 tokens', estimatedPeakGB: 3.3, budgetGB: 3.5 });
  assert.equal(byName['16 GB, half available'].weightTuning.model, 'mlx-community/Qwen3-4B-4bit', '16 GB keeps the 4B');
  // One base model is verified for tuning, so Macs with room to spare all get
  // its strongest settings; a busier Mac gets smaller ones.
  const roomy = [16, 18, 24, 32, 36, 48, 64, 96, 128, 192, 256, 512].map(size => byName[size + ' GB, half available'].weightTuning.settings.label);
  assert.equal(new Set(roomy).size, 1);
  assert.match(roomy[0], /^16 of 36 layers, rank 16, up to 1024 tokens$/);
  for (const name of ['16 GB, 6 GB free', '32 GB, 8 GB free']) {
    assert.equal(byName[name].weightTuning.action, 'review-examples', name);
    assert.notEqual(byName[name].weightTuning.settings.label, roomy[0], name + ' gets smaller settings');
  }
  assert.equal(byName['24 GB, little memory free'].weightTuning.action, 'unavailable');
  assert.match(byName['24 GB, little memory free'].weightTuning.reason, /about 6\.6 GB of free memory; about 6 GB is free now/);
  assert.equal(byName['24 GB, little memory free'].weightTuning.settings, null, 'no settings until memory frees up');
  assert.equal(byName['8 GB, fresh setup'].weightTuning.settings, null, 'an 8 GB Mac with about 4 GB free gets no settings yet');
  assert.equal(byName['24 GB, disk below minimum'].weightTuning.action, 'unavailable');
  assert.match(byName['24 GB, disk below minimum'].weightTuning.reason, /8 GB of free disk/);
  // Real configurations, from the MacBook Neo to a 512 GB Mac Studio: the
  // same derived rule for each, with no upper or lower bracket.
  assert.equal(byName['MacBook Neo (A18 Pro), 8 GB'].weightTuning.action, 'unavailable');
  for (const name of ['MacBook Air (M4), 16 GB', 'Mac Studio (M3 Ultra), 512 GB']) {
    const { action, requirements, settings } = byName[name].weightTuning;
    assert.equal(action, 'review-examples', name);
    assert.equal(requirements.memoryGB, minimum, name);
    assert.equal(settings.label, roomy[0], name);
  }
  const uncached = byName['24 GB, MLX download needed'];
  assert.equal(uncached.welcome.action, 'review-download');
  assert.equal(uncached.welcome.runtime, 'mlx');
  assert.ok(uncached.welcome.downloadGB > 0);
  assert.equal(uncached.weightTuning.action, 'review-download');
  assert.equal(byName['24 GB, MLX runtime unavailable'].codeRecommendation.setupRequired, true);
  for (const name of ['24 GB, MLX runtime unavailable', '8 GB, neither runtime usable', '32 GB, Intel Mac', '32 GB, ARM64 Linux']) {
    assert.equal(byName[name].welcome.action, 'unavailable', name);
    assert.equal(byName[name].weightTuning.action, 'unavailable', name);
    assert.ok(byName[name].welcome.reason);
  }
});

test('simulator table separates Welcome, catalog fit and tuning, and rejects unknown options', () => {
  const result = run([]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Welcome action +Catalog fit +Code recommendation \(Ollama\) +Weight tuning setup/);
  const fresh = result.stdout.split('\n').find(line => line.startsWith('8 GB, fresh setup'));
  assert.match(fresh, /Review 0\.99 GB: qwen2\.5-coder:1\.5b \(ollama\) +qwen3:4b too-big/);
  const invalid = run(['--candidates']);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /Usage:/);
});

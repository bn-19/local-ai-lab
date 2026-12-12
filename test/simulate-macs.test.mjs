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
  // Tuning eligibility comes from the Mac's memory: the lighter recipe from
  // 16 GB, the full recipe from 22 GB, and none below 16 GB.
  const compact = { memoryGB: 16, availableGB: 6, diskGB: 8 };
  const standard = { memoryGB: 22, availableGB: 8, diskGB: 8 };
  for (const name of ['16 GB, half available', '18 GB, half available', '21 GB, just below the full recipe']) {
    assert.deepEqual(byName[name].weightTuning, { action: 'review-examples', requirements: compact }, name);
  }
  assert.deepEqual(byName['24 GB, exact tuning minimum'].weightTuning, {
    action: 'review-examples', requirements: standard,
  });
  assert.equal(byName['15 GB, just below the lighter recipe'].weightTuning.action, 'unavailable');
  assert.match(byName['15 GB, just below the lighter recipe'].weightTuning.reason, /at least 16 GB of memory/);
  assert.match(byName['24 GB, available below minimum'].weightTuning.reason, /about 8 GB of free memory/);
  assert.match(byName['24 GB, disk below minimum'].weightTuning.reason, /8 GB of free disk/);
  for (const name of ['24 GB, available below minimum', '24 GB, disk below minimum']) {
    assert.equal(byName[name].weightTuning.action, 'unavailable', name);
  }
  // Real configurations, from the MacBook Neo to a 512 GB Mac Studio.
  assert.equal(byName['MacBook Neo (A18 Pro), 8 GB'].weightTuning.action, 'unavailable');
  assert.deepEqual(byName['MacBook Air (M4), 16 GB'].weightTuning.requirements, compact);
  assert.deepEqual(byName['Mac Studio (M3 Ultra), 512 GB'].weightTuning,
    { action: 'review-examples', requirements: standard });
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

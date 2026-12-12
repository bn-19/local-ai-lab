// lib/finetune.mjs with every process stubbed: the config and manifest a run
// would hand the training worker, for each recipe and fitted settings. Runs
// in a temporary folder; nothing trains and no Python starts.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const runs = [];
mock.module('../../lib/actors.mjs', { namedExports: { save: async () => {} } });
mock.module('../../lib/managed-python.mjs', { namedExports: {
  trainingPython: async () => 'python3', isolatedPythonEnv: env => env,
  localPythonCommand: (command, args) => ({ command, args }),
} });
mock.module('../../lib/account-workspace.mjs', { namedExports: { workspaceJobChange: work => work() } });
mock.module('../../lib/health.mjs', { namedExports: { checkWeightTuningDisk: () => {} } });
mock.module('../../lib/local-process.mjs', { namedExports: { runLocalProcess: async (_command, args, options) => {
  if (options.guardLaunch) await options.guardLaunch(async () => {});
  const run = args.at(-1);
  const read = async name => JSON.parse(await readFile(path.join(run, name), 'utf8'));
  runs.push({ config: await read('config.json'), manifest: await read('manifest.json') });
  await writeFile(path.join(run, 'result.json'), JSON.stringify({ selected: 'baseline' }));
} } });
const { runFineTune } = await import('../../lib/finetune.mjs');
const { PERSONAL_PROFILE_RECIPE, planTuning } = await import('../../lib/tuning-tiers.mjs');

const GiB = 2 ** 30;
const home = process.cwd();
const scratch = await mkdtemp(path.join(os.tmpdir(), 'tuning-recipes-'));
try {
  process.chdir(scratch);
  await mkdir('.local-lab/finetune', { recursive: true });
  await writeFile('.local-lab/finetune/model.json', JSON.stringify({ repository: 'test/model', revision: 'r1', path: '.local-lab/models/test' }));
  const item = (id, extra = {}) => ({ id, request: 'Request ' + id, expected: { text: 'Answer ' + id }, ...extra });
  const data = { train: [item('t1'), item('t2')], valid: [item('v1')], final: [item('f1', { critical: true })] };
  let n = 0;
  const run = async options => { await runFineTune({ id: 'job-' + ++n, payload: {} }, new AbortController().signal, async () => {}, options); return runs.at(-1); };
  const conversation = (tuningRecipe, extra = {}) => run({ recipe: 'conversation-examples', data, system: 'System', requireCriticalGate: true, ...(tuningRecipe ? { tuningRecipe } : {}), ...extra });

  for (const budgetGiB of [4.2, 4.6, 5.2, 40]) {
    const recipe = planTuning(budgetGiB * GiB);
    for (const result of [await conversation(recipe),
      await run({ recipe: 'model-improvement', data, system: 'System', requireCriticalGate: true, tuningRecipe: recipe })]) {
      const { config, manifest } = result;
      const name = budgetGiB + ' GiB budget';
      assert.equal(config.num_layers, recipe.numLayers, name + ' layers');
      assert.deepEqual(config.lora_parameters, { rank: recipe.rank, dropout: 0, scale: 16 }, name + ' LoRA');
      assert.equal(config.max_seq_length, recipe.maxSeqLength, name + ' sequence length');
      assert.equal(config.iters, 40, name + ' iterations');
      assert.equal(config.save_every, 40, name + ' saves its final adapter');
      assert.equal(config.batch_size, 1);
      assert.equal(config.grad_checkpoint, true);
      assert.deepEqual(manifest.tuning, { tier: 'fitted', label: recipe.label, mlxMemoryLimitGB: recipe.mlxMemoryLimitGB,
        settings: { numLayers: recipe.numLayers, rank: recipe.rank, maxSeqLength: recipe.maxSeqLength },
        estimatedPeakBytes: recipe.estimatedPeakBytes, budgetBytes: recipe.budgetBytes, fallbacks: recipe.fallbacks }, name + ' recorded in the manifest');
    }
  }
  // The launch check reads the Mac again: the worker compares its trial with
  // the smaller of the planned budget and the one read at launch.
  const planned = planTuning(8 * GiB);
  const checkSources = async () => {};
  const lessNow = await conversation(planned, { checkSources, checkResources: async () => ({ budget: { budgetBytes: 5 * GiB } }) });
  assert.equal(lessNow.manifest.tuning.budgetBytes, 5 * GiB);
  const moreNow = await conversation(planned, { checkSources, checkResources: async () => ({ budget: { budgetBytes: 20 * GiB } }) });
  assert.equal(moreNow.manifest.tuning.budgetBytes, planned.budgetBytes);
  assert.equal(moreNow.config.num_layers, planned.numLayers, 'a launch check never switches the planned settings');
  // Personal profiles keep their own gate and the settings they always used.
  const personal = await run({ recipe: 'personal-profile', data, system: 'System', iterations: 40, requireCriticalGate: true });
  assert.deepEqual(personal.manifest.tuning, { tier: 'personal', label: PERSONAL_PROFILE_RECIPE.label, mlxMemoryLimitGB: 8 });
  assert.deepEqual([personal.config.num_layers, personal.config.max_seq_length, personal.config.lora_parameters.rank], [8, 1024, 8]);
  // The reviewed email and retail recipes are unchanged and record no settings.
  const email = await run({ recipe: 'email-reply-v1', data, system: 'System' });
  assert.equal(email.manifest.tuning, null);
  assert.deepEqual([email.config.num_layers, email.config.batch_size, email.config.max_seq_length, email.config.iters, email.config.lora_parameters],
    [8, 2, 512, 120, { rank: 8, dropout: 0, scale: 16 }]);
  const retail = await run({ data, system: 'System', iterations: 60 });
  assert.equal(retail.manifest.tuning, null);
  assert.deepEqual([retail.config.num_layers, retail.config.batch_size, retail.config.max_seq_length, retail.config.iters],
    [8, 2, 768, 60]);
  // Anything unreviewed is refused before a run folder is written.
  const before = runs.length;
  await assert.rejects(conversation(null), /Fitted tuning settings are required/);
  await assert.rejects(conversation('standard'), /Unreviewed tuning settings/);
  await assert.rejects(conversation({ ...planned, numLayers: 99 }), /Unreviewed tuning settings/);
  await assert.rejects(conversation({ ...planned, mlxMemoryLimitGB: 64 }), /Unreviewed tuning settings/);
  await assert.rejects(run({ recipe: 'email-reply-v1', data, system: 'System', tuningRecipe: planned }), /takes no fitted tuning settings/);
  assert.equal(runs.length, before);
  console.log('tuning recipes ok:', runs.length, 'runs');
} finally {
  process.chdir(home);
  await rm(scratch, { recursive: true, force: true });
}

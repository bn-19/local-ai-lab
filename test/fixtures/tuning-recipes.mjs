// lib/finetune.mjs with every process stubbed: the config and manifest a run
// would hand the training worker, for each recipe and tuning tier. Runs in a
// temporary folder; nothing trains and no Python starts.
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
mock.module('../../lib/local-process.mjs', { namedExports: { runLocalProcess: async (_command, args) => {
  const run = args.at(-1);
  const read = async name => JSON.parse(await readFile(path.join(run, name), 'utf8'));
  runs.push({ config: await read('config.json'), manifest: await read('manifest.json') });
  await writeFile(path.join(run, 'result.json'), JSON.stringify({ selected: 'baseline' }));
} } });
const { runFineTune } = await import('../../lib/finetune.mjs');
const { TUNING_RECIPES } = await import('../../lib/tuning-tiers.mjs');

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
  const conversation = tier => run({ recipe: 'conversation-examples', data, system: 'System', requireCriticalGate: true, ...(tier ? { tuningTier: tier } : {}) });

  for (const tier of ['standard', 'compact']) {
    const recipe = TUNING_RECIPES[tier];
    for (const result of [await conversation(tier),
      await run({ recipe: 'model-improvement', data, system: 'System', requireCriticalGate: true, tuningTier: tier })]) {
      const { config, manifest } = result;
      assert.equal(config.num_layers, recipe.numLayers, tier + ' layers');
      assert.deepEqual(config.lora_parameters, { rank: recipe.rank, dropout: recipe.dropout, scale: recipe.scale }, tier + ' LoRA');
      assert.equal(config.max_seq_length, recipe.maxSeqLength, tier + ' sequence length');
      assert.equal(config.iters, recipe.iterations, tier + ' iterations');
      assert.equal(config.save_every, recipe.iterations, tier + ' saves its final adapter');
      assert.equal(config.batch_size, 1);
      assert.equal(config.grad_checkpoint, true);
      assert.deepEqual(manifest.tuning, { tier, label: recipe.label, mlxMemoryLimitGB: recipe.mlxMemoryLimitGB }, tier + ' recorded in the manifest');
    }
  }
  // The standard recipe is exactly the conversation recipe used before tiers.
  const standard = await conversation(null);
  assert.equal(standard.manifest.tuning.tier, 'standard', 'no tier given means the standard recipe');
  for (const [key, value] of Object.entries({ num_layers: 8, max_seq_length: 1024, iters: 40, batch_size: 1, val_batches: 1, steps_per_eval: 40, learning_rate: 0.0001 }))
    assert.equal(standard.config[key], value, 'standard ' + key);
  assert.deepEqual(standard.config.lora_parameters, { rank: 8, dropout: 0, scale: 16 });
  // Personal profiles keep their 24 GB gate and the standard recipe.
  const personal = await run({ recipe: 'personal-profile', data, system: 'System', iterations: 40, requireCriticalGate: true });
  assert.equal(personal.manifest.tuning.tier, 'standard');
  assert.equal(personal.config.num_layers, 8);
  // The reviewed email and retail recipes are unchanged and record no tier.
  const email = await run({ recipe: 'email-reply-v1', data, system: 'System' });
  assert.equal(email.manifest.tuning, null);
  assert.deepEqual([email.config.num_layers, email.config.batch_size, email.config.max_seq_length, email.config.iters, email.config.lora_parameters],
    [8, 2, 512, 120, { rank: 8, dropout: 0, scale: 16 }]);
  const retail = await run({ data, system: 'System', iterations: 60 });
  assert.equal(retail.manifest.tuning, null);
  assert.deepEqual([retail.config.num_layers, retail.config.batch_size, retail.config.max_seq_length, retail.config.iters],
    [8, 2, 768, 60]);
  // Anything unreviewed is refused before a run folder is written.
  await assert.rejects(conversation('huge'), /Unreviewed tuning tier/);
  await assert.rejects(conversation('none'), /Unreviewed tuning tier/);
  await assert.rejects(run({ recipe: 'email-reply-v1', data, system: 'System', tuningTier: 'compact' }), /no tuning tiers/);
  console.log('tuning recipes ok:', runs.length, 'runs');
} finally {
  process.chdir(home);
  await rm(scratch, { recursive: true, force: true });
}

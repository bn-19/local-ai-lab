import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyMeasuredSelection, readMeasurement, storeMeasurement } from '../lib/model-check-results.mjs';
import { modelQualificationProbes, runModelQualification } from '../lib/model-qualification.mjs';

const capability = 'code';
const setup = id => ({ model: { runtime: 'ollama', id, digest: 'sha256-' + id }, modelCached: true, runtimeReady: true });
const first = setup('smaller'), second = setup('larger');
async function scored(candidate, miss = []) {
  const model = { ...candidate.model, harnessId: 'test-runtime-1' };
  const suite = modelQualificationProbes(capability);
  return runModelQualification({ capability, model, generate: ({ probeId, turnIndex }) => {
    const probe = suite.find(p => p.id === probeId);
    return miss.includes(probeId) ? 'incorrect' : JSON.stringify(probe.turns[turnIndex].expected);
  } });
}

test('the best measured compatible candidate is chosen in a new chat while existing chats retain their binding', async () => {
  const weak = { setup: first, measurement: await scored(first, ['python-trace']) };
  const strong = { setup: second, measurement: await scored(second) };
  const selected = applyMeasuredSelection(first, [weak, strong], capability);
  assert.equal(selected.model.id, 'larger');
  assert.deepEqual(selected.modelCheck.scores.map(s => s.passed), [3, 4]);
  assert.equal(selected.modelCheck.pending, false);
  assert.equal(applyMeasuredSelection(first, [weak, strong], capability, true).model.id, 'smaller');
  assert.equal(applyMeasuredSelection(first, [{ ...weak, measurement: null }, strong], capability).model.id, 'larger');
  const tie = { setup: first, measurement: await scored(first) };
  assert.equal(applyMeasuredSelection(first, [strong, tie], capability).model.id, 'smaller');
  const untested = applyMeasuredSelection(first, [{ ...weak, measurement: null }], capability);
  assert.equal(untested.modelCheck.pending, true);
  assert.deepEqual(untested.modelCheck.scores, []);
});

test('negative measurements persist, are verified on read, and expire when weights, capability or runtime change', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'local-lab-model-scores-'));
  const previous = process.cwd();
  process.chdir(directory);
  t.after(async () => { process.chdir(previous); await rm(directory, { recursive: true, force: true }); });
  const model = { ...first.model, harnessId: 'test-runtime-1' };
  const measured = await scored(first, ['boundary-repair']);
  // The coding probes have identical answers in v2. Even that internally
  // consistent historical record cannot enter selection after a criteria change.
  const version = 'general-capabilities-v2';
  const oldKey = createHash('sha256').update(JSON.stringify({ version, capability, identity: measured.identity })).digest('hex');
  assert.notEqual(measured.cacheKey, oldKey);
  await storeMeasurement(capability, model, measured);
  assert.equal((await readMeasurement(capability, model)).passed, 3);
  const file = path.join('.local-lab/model-checks', measured.cacheKey + '.json');
  const old = JSON.stringify({ ...measured, version, cacheKey: oldKey });
  await rm(file);
  await writeFile(path.join('.local-lab/model-checks', oldKey + '.json'), old);
  assert.equal(await readMeasurement(capability, model), null);
  await writeFile(file, old);
  assert.equal(await readMeasurement(capability, model), null);
  await storeMeasurement(capability, model, measured);
  assert.equal(await readMeasurement('general-text', model), null);
  assert.equal(await readMeasurement(capability, { ...model, digest: 'another-revision' }), null);
  assert.equal(await readMeasurement(capability, { ...model, harnessId: 'another-runtime' }), null);
  const changed = { ...measured, score: 1, passed: 4, status: 'qualified' };
  await assert.rejects(storeMeasurement(capability, model, changed), /did not finish/);
  await writeFile(file, JSON.stringify(changed));
  assert.equal(await readMeasurement(capability, model), null);
});

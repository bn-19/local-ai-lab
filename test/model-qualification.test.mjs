import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODEL_QUALIFICATION_VERSION,
  MODEL_QUALIFICATION_CAPABILITIES,
  modelQualificationProbes,
  extractQualificationOutput,
  normalizeQualificationOutput,
  scoreQualificationOutput,
  modelQualificationCacheKey,
  runModelQualification,
  isCompleteModelQualificationMeasurement,
  isReusableModelQualification,
} from '../lib/model-qualification.mjs';

const model = { runtime: 'ollama', id: 'synthetic-small:4b', digest: 'sha256:immutable-weights', harnessId: 'runtime-worker-1' };
// Separate hand-calculated oracles: tests do not copy expected values out of the
// module under test. No model, subprocess, browser or generated code is run.
const answers = {
  'general-text': {
    capacity: ['10'],
    'structured-extraction': ['["tea","pears"]'],
    'missing-evidence': ['{"room":null,"day":"Friday"}'],
    'corrected-context': ['The guide walks to the blue pier.', 'The guide walks to the north pier.'],
    'shared-time': ['09:30', '10:00'],
    'pantry-adjustment': ['{"oranges":2,"lemons":3}', '{"oranges":2,"lemons":1}'],
    'shorten-sign': ['Return all maps to the green tray.', 'Return all atlases to the red tray.'],
    'bundle-choice': ['["Moss"]'],
  },
  code: {
    'javascript-trace': ['["oak","elm","ash"]'],
    'boundary-repair': ['"age < 13"'],
    'python-trace': ['[8,5,4]'],
    'corrected-code-requirement': ['["notes.txt"]', '["notes.txt","PHOTO.TXT"]'],
  },
};
const generate = async ({ capability, probeId, turnIndex }) => ({ value: answers[capability][probeId][turnIndex], finishReason: 'stop' });
const run = (options = {}) => runModelQualification({ model, capability: 'general-text', generate, ...options });

test('extracts final text only from explicitly supported transport wrappers', () => {
  for (const value of ['10', { value: '10', reasoning: '11' }, { text: '10' }, { message: { content: '10' } }]) assert.equal(extractQualificationOutput(value), '10');
  for (const value of [null, undefined, 10, { reasoning: '10' }, { value: { number: 10 } }, { choices: [{ text: '10' }] }]) assert.equal(extractQualificationOutput(value), null);
  assert.equal(normalizeQualificationOutput(' \r\n10\r\n '), '10');
  assert.equal(normalizeQualificationOutput(null), null);
});

test('strict validators reject explanations, wrong types, extra keys, rounding and malformed output', () => {
  const numeric = { validator: 'number', expected: 10 };
  for (const value of ['10', ' 10\n', '1e1', '10.0']) assert.equal(scoreQualificationOutput(value, numeric).passed, true);
  for (const value of ['"10"', '10 seats', 'Answer: 10', '```json\n10\n```', '9.999999999', 'NaN', 'Infinity', '<think>10</think>10', '', ' '.repeat(17000) + '10']) assert.equal(scoreQualificationOutput(value, numeric).passed, false);
  const object = { validator: 'json', expected: { day: 'Friday', room: null } };
  assert.equal(scoreQualificationOutput('{"room":null,"day":"Friday"}', object).passed, true);
  for (const value of ['{"day":"Friday"}', '{"day":"Friday","room":"unknown"}', '{"day":"Friday","room":null,"extra":1}', '{"day":"friday","room":null}', 'The result is {"day":"Friday","room":null}']) assert.equal(scoreQualificationOutput(value, object).passed, false);
  assert.equal(scoreQualificationOutput('A', { validator: 'exact', expected: 'A' }).passed, true);
  assert.equal(scoreQualificationOutput('A.', { validator: 'exact', expected: 'A' }).passed, false);
  assert.throws(() => scoreQualificationOutput('10', { validator: 'unsupported' }), /validator/);
});

test('immutable capability suites cover distinct synthetic tasks and actual multi-turn revisions', () => {
  assert.deepEqual(MODEL_QUALIFICATION_CAPABILITIES, ['general-text', 'code']);
  for (const capability of MODEL_QUALIFICATION_CAPABILITIES) {
    const suite = modelQualificationProbes(capability);
    assert.equal(suite.length, capability === 'general-text' ? 8 : 4);
    assert.equal(suite.reduce((total, probe) => total + probe.turns.length, 0), capability === 'general-text' ? 12 : 5);
    assert.equal(new Set(suite.map(probe => probe.id)).size, suite.length);
    assert.throws(() => suite[0].turns[0].request = 'changed', TypeError);
  }
  assert.throws(() => modelQualificationProbes('image'), /Unsupported/);
});

test('all independently answered probes qualify both capabilities and preserve measured records', async () => {
  for (const capability of MODEL_QUALIFICATION_CAPABILITIES) {
    let tick = Date.parse('2026-12-07T12:00:00Z');
    const result = await run({ capability, now: () => tick += 7 });
    assert.equal(result.version, MODEL_QUALIFICATION_VERSION);
    assert.equal(result.status, 'qualified');
    assert.equal(result.passed, Object.keys(answers[capability]).length);
    assert.equal(result.total, result.passed);
    assert.equal(result.score, 1);
    assert.equal(result.criteria.requiredTurnFraction, 1);
    assert.ok(Date.parse(result.completedAt) > Date.parse(result.startedAt));
    assert.ok(result.probes.flatMap(probe => probe.turns).every(turn => turn.durationMs === 7 && turn.reason === null && turn.output));
    assert.equal(isReusableModelQualification(result, { model, capability }), true);
  }
});

test('generator sees real assistant history and correction while independent probes reset context', async () => {
  const observations = [];
  const controller = new AbortController();
  await run({ signal: controller.signal, generate: async input => {
    observations.push(structuredClone(input.messages));
    assert.equal(input.signal, controller.signal);
    if (input.turnIndex === 1) {
      assert.deepEqual(input.messages.map(message => message.role), ['system', 'user', 'assistant', 'user']);
      assert.equal(input.messages[2].content, answers[input.capability][input.probeId][0]);
      if (input.probeId === 'corrected-context') assert.match(input.messages.at(-1).content, /north/);
    } else assert.equal(input.messages.length, 2);
    // A transport must not be able to mutate the runner's retained context.
    const answer = await generate(input);
    input.messages[0].content = 'transport mutation';
    return answer;
  } });
  assert.equal(observations.length, 12);
  assert.ok(observations.every(messages => !messages[0].content.includes('transport mutation')));
});

test('wrong answers are completed measurements; unfinished output and missing transport content are not', async () => {
  const wrong = await run({ generate: async input => input.probeId === 'capacity' ? { value: '9' } : generate(input) });
  assert.equal(wrong.status, 'failed');
  assert.equal(wrong.passed, 7);
  assert.equal(wrong.score, 7 / 8);
  assert.equal(isCompleteModelQualificationMeasurement(wrong, { model, capability: 'general-text' }), true);
  assert.equal(isReusableModelQualification(wrong, { model, capability: 'general-text' }), false);
  const incomplete = await run({ generate: async input => ({ ...await generate(input), finishReason: 'length' }) });
  assert.equal(incomplete.passed, 0);
  assert.equal(incomplete.probes[0].turns[0].reason, 'Generation did not finish');
  assert.equal(isCompleteModelQualificationMeasurement(incomplete, { model, capability: 'general-text' }), false);
  const missing = await run({ generate: async () => ({ reasoning: 'not final text' }) });
  assert.equal(isCompleteModelQualificationMeasurement(missing, { model, capability: 'general-text' }), false);
  const oversized = await run({ generate: async () => 'x'.repeat(17000) });
  assert.equal(isCompleteModelQualificationMeasurement(oversized, { model, capability: 'general-text' }), false);
});

test('all runtime errors propagate unchanged and cannot become cached model-quality failures', async () => {
  for (const message of ['inference failed', 'process cleanup failed', 'model binding changed', 'runtime unavailable']) {
    const failure = Error(message);
    let called = 0;
    await assert.rejects(run({ generate: async () => { called++; throw failure; } }), error => error === failure);
    assert.equal(called, 1);
  }
});

test('an incorrect first turn remains visible to the correction and cannot qualify a probe', async () => {
  const result = await run({ generate: async input => {
    if (input.probeId === 'corrected-context' && input.turnIndex === 0) return 'The guides walks to the blue pier.';
    if (input.probeId === 'corrected-context' && input.turnIndex === 1) assert.match(input.messages[2].content, /guides walks/);
    return generate(input);
  } });
  assert.equal(result.status, 'failed');
  assert.equal(result.probes[3].passed, false);
  assert.deepEqual(result.probes[3].turns.map(turn => turn.passed), [false, true]);
});

test('stable cache identity changes with capability, weights, runtime and harness and requires an artifact', async () => {
  const key = modelQualificationCacheKey({ model, capability: 'general-text' });
  assert.equal(key, modelQualificationCacheKey({ model: { artifactId: model.digest, runtime: model.runtime, modelId: model.id, harnessId: model.harnessId }, capability: 'general-text' }));
  assert.equal(key, modelQualificationCacheKey({ model: { ...model, irrelevantDownloadBytes: 1000 }, capability: 'general-text' }));
  for (const options of [
    { model, capability: 'code' },
    { model: { ...model, digest: 'changed-weights' }, capability: 'general-text' },
    { model: { ...model, runtime: 'mlx' }, capability: 'general-text' },
    { model: { ...model, harnessId: 'worker-2' }, capability: 'general-text' },
  ]) assert.notEqual(modelQualificationCacheKey(options), key);
  assert.throws(() => modelQualificationCacheKey({ model: { runtime: 'ollama', id: 'tag-only' }, capability: 'code' }), /artifactId/);
  assert.equal(modelQualificationCacheKey({ model: { runtime: 'mlx', id: 'pinned-model', revision: 'immutable-revision' }, capability: 'code' }).length, 64);
  const good = await run();
  for (const mutate of [
    value => value.version = 'old-suite',
    value => value.criteria.requiredProbeFraction = 0.5,
    value => value.probes[0].turns[0].output = '11',
    value => value.probes[0].turns[0].reason = 'Generation did not finish',
    value => value.probes[3].turns.pop(),
    value => value.probes.reverse(),
    value => value.identity.artifactId = 'other',
    value => value.passed = 0,
    value => value.probes[0].turns[0].completed = false,
    value => value.probes[0].turns[0].durationMs = -1,
    value => value.probes[0].turns[0].turnIndex = 4,
    value => value.completedAt = 'not a date',
  ]) {
    const changed = structuredClone(good);
    mutate(changed);
    assert.equal(isReusableModelQualification(changed, { model, capability: 'general-text' }), false);
    assert.equal(isCompleteModelQualificationMeasurement(changed, { model, capability: 'general-text' }), false);
  }
  assert.equal(isReusableModelQualification(null, { model, capability: 'general-text' }), false);
});

test('abort propagates before generation, after generation, through thrown cancellation and before later probes', async () => {
  const before = new AbortController(); before.abort();
  let called = 0;
  await assert.rejects(run({ signal: before.signal, generate: async () => { called++; } }), /abort/i);
  assert.equal(called, 0);
  const during = new AbortController();
  const reason = Error('user cancelled');
  await assert.rejects(run({ signal: during.signal, generate: async () => { called++; during.abort(reason); return '10'; } }), error => error === reason);
  assert.equal(called, 1);
  const runtimeAbort = new DOMException('runtime cancelled', 'AbortError');
  await assert.rejects(run({ generate: async () => { throw runtimeAbort; } }), error => error === runtimeAbort);
  const failureAbort = new AbortController();
  await assert.rejects(run({ signal: failureAbort.signal, generate: async () => { failureAbort.abort(reason); throw Error('wrapper error'); } }), error => error === reason);
});

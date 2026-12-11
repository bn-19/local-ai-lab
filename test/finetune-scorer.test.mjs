// The worker's scorer input bounds. Kept apart from model-improvement.test.mjs,
// which imports the job queue (and its local database): this only runs Python.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('the scorer bounds its input: long texts are capped, oversized or mistyped payloads fail with a clear error', () => {
  const raw = input => spawnSync('python3', ['-I', 'scripts/finetune-worker.py', 'score'], { input, encoding: 'utf8', timeout: 20000 });
  // Two long, different texts: capped before SequenceMatcher, so it returns promptly.
  const long = 'alpha beta gamma '.repeat(1500), other = 'delta epsilon zeta '.repeat(1500);
  const started = Date.now();
  const capped = raw(JSON.stringify({ case: { match: 'similar', expected: { text: long } }, plan: { text: other } }));
  assert.equal(capped.status, 0, capped.stderr);
  assert.equal(JSON.parse(capped.stdout).passed, false);
  assert.ok(Date.now() - started < 15000);
  const oversized = raw(JSON.stringify({ case: { expected: { text: 'x'.repeat(300 * 1024) } }, plan: null }));
  assert.equal(oversized.status, 2); assert.match(oversized.stderr, /score: Input is larger than/);
  for (const [input, message] of [
    ['[1,2]', /Input must be a JSON object/],
    ['{"case": "nope"}', /case must be an object/],
    [JSON.stringify({ case: { expected: { text: 5 } }, plan: null }), /case\.expected\.text must be a string/],
    [JSON.stringify({ case: { expected: { text: 'a' } }, plan: ['a'] }), /plan must be an object/],
    ['{not json', /Input is not valid JSON/],
  ]) {
    const result = raw(input);
    assert.equal(result.status, 2, input);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /Traceback/);
  }
});

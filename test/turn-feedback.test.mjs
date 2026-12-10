import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('reply feedback is validated, idempotent, clearable and survives a concurrent reply save', () => {
  const result = spawnSync(process.execPath,
    ['--experimental-test-module-mocks', fileURLToPath(new URL('./fixtures/turn-feedback.mjs', import.meta.url))],
    { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

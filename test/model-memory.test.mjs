import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('model memory requires consent for the exact weights and stays out of fresh and public-source chats', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--experimental-test-module-mocks',
      fileURLToPath(new URL('./fixtures/model-memory.mjs', import.meta.url)),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

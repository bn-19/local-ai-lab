import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('email model selection, first-result gate, review retry and saved-thread continuity', () => {
  const fixture = fileURLToPath(new URL('./fixtures/email-conversation.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', fixture], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

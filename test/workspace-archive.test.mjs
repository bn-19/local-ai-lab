import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { archiveLimit, sealWorkspace } from '../lib/workspace-archive.mjs';

test('aggregate size including framing is checked before reading any attachment or adapter', async () => {
  let opened = 0;
  const entry = { size: archiveLimit / 2, read() { opened++; throw Error('Source opened before preflight'); } };
  await assert.rejects(sealWorkspace({}, new Map([['csv:one', entry], ['weight:two', entry]]), 'private fixture phrase'), /1 GiB/);
  assert.equal(opened, 0);
});

test('encrypted workspace archives preserve instant chats, attachments, and verified ordinary memory scopes', () => {
  const fixture = fileURLToPath(new URL('./fixtures/workspace-instant-restore.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', fixture], {
    encoding:'utf8', timeout:15000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

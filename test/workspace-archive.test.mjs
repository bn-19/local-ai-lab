import assert from 'node:assert/strict';
import test from 'node:test';
import { archiveLimit, sealWorkspace } from '../lib/workspace-archive.mjs';

test('aggregate size including framing is checked before reading any attachment or adapter', async () => {
  let opened = 0;
  const entry = { size: archiveLimit / 2, read() { opened++; throw Error('Source opened before preflight'); } };
  await assert.rejects(sealWorkspace({}, new Map([['csv:one', entry], ['weight:two', entry]]), 'private fixture phrase'), /1 GiB/);
  assert.equal(opened, 0);
});

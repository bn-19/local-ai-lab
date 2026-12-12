import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { mock } from 'node:test';

const input = JSON.parse(process.argv[2]);
const { platform = 'darwin', arch = 'arm64', available = 5 * 2 ** 30, disk = 6e9 } = input;
const page = 16384;
Object.defineProperty(process, 'arch', { value: arch });
Object.defineProperty(process, 'platform', { value: platform });

const require = createRequire(import.meta.url);
const os = { ...require('node:os'), totalmem: () => 8 * 2 ** 30 };
mock.module('node:os', { defaultExport: os, namedExports: os });
mock.module('node:child_process', { namedExports: {
  spawn: () => assert.fail('No runtime subprocess in the prefetch fixture'),
  execFile: (command, args, options, callback) => {
    assert.equal(command, '/usr/bin/vm_stat');
    assert.deepEqual(args, []);
    assert.ok(options.timeout > 0);
    if (input.noMemoryProbe) return callback(Error('Synthetic vm_stat failure'));
    const stdout = ['Mach Virtual Memory Statistics: (page size of ' + page + ' bytes)',
      'Pages free: ' + available / page + '.', input.partialMemory ? '' : 'Pages inactive: 0.',
      'Pages speculative: 0.'].join('\n');
    callback(null, { stdout });
  },
} });
const fs = require('node:fs/promises');
mock.module('node:fs/promises', { namedExports: { ...fs, statfs: async () => {
  if (input.noDiskProbe) throw Error('Synthetic statfs failure');
  return { bavail: disk, bsize: 1 };
} } });

const download = await import('../../lib/verified-download.mjs');
const transfers = [];
mock.module(new URL('../../lib/verified-download.mjs', import.meta.url), { namedExports: {
  ...download, verifiedWeights: async (pin, target) => {
    transfers.push({ pin, target });
    if (input.transferFails) throw Error('Synthetic transfer failure');
  },
} });
globalThis.fetch = async () => assert.fail('Model downloads are stubbed');

if (input.runtimeBlocked) {
  const { trainingRuntimeSpec } = await import('../../lib/managed-python.mjs');
  await mkdir((await trainingRuntimeSpec()).root, { recursive: true });
}

await import('../../installer/prefetch-chat.mjs');
const marker = await readFile('.local-lab/installer/prepare-chat', 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
console.log(JSON.stringify({ marker, transfers }));

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { trainingModel } from '../lib/tool-artifacts.mjs';

const exec = promisify(execFile);
const fixture = fileURLToPath(new URL('./fixtures/installer-prefetch.mjs', import.meta.url));
const GiB = 2 ** 30;

for (const [name, input, eligible] of [
  ['4 GiB available', { available: 4 * GiB }, false],
  ['one page below 5 GiB', { available: 5 * GiB - 16384 }, false],
  ['memory probe reports more than total RAM', { available: 9 * GiB }, false],
  ['vm_stat omits a required page count', { partialMemory: true }, false],
  ['vm_stat fails', { noMemoryProbe: true }, false],
  ['disk probe fails', { noDiskProbe: true }, false],
  ['one byte below 6 GB of disk', { disk: 6e9 - 1 }, false],
  ['unverified runtime directory', { runtimeBlocked: true }, false],
  ['Intel Mac', { arch: 'x64' }, false],
  ['non-Mac', { platform: 'linux' }, false],
  ['exactly 5 GiB available and 6 GB of disk', {}, true],
  ['eligible prefetch interrupted by a transfer failure', { transferFails: true }, true],
]) {
  test('installer prefetch · ' + name, async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'local-lab-prefetch-test-'));
    try {
      await mkdir(path.join(cwd, '.local-lab/installer'), { recursive: true });
      const { stdout, stderr } = await exec(process.execPath, ['--experimental-test-module-mocks', fixture, JSON.stringify(input)],
        { cwd, timeout: 10000, env: { PATH: process.env.PATH } });
      const report = JSON.parse(stdout.trim().split('\n').at(-1));
      assert.equal(report.marker, eligible ? trainingModel.revision : null);
      assert.equal(report.transfers.length, eligible ? 1 : 0);
      if (eligible) {
        const [{ pin, target }] = report.transfers;
        assert.equal(target, path.join(trainingModel.path, 'model.safetensors'));
        assert.equal(pin.sha256, trainingModel.files['model.safetensors'].sha256);
        assert.ok(pin.url.includes(trainingModel.revision));
      }
      if (input.transferFails) assert.match(stderr, /Early chat download will retry in the workspace/);
      if (!eligible) assert.match(stdout, /Review model setup in Welcome/);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
}

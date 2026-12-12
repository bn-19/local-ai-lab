import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { statfs, writeFile } from 'node:fs/promises';
import { downloadChatWeights, setupAvailability } from '../lib/tool-setup.mjs';
import { readReclaimableMemoryBytes } from '../lib/mac-memory.mjs';
import { mlxChatFit } from '../lib/mlx-chat-fit.mjs';
import { trainingModel } from '../lib/tool-artifacts.mjs';

// The installer owns this staging directory exclusively. At handoff it stops
// and joins this process before moving the tree or starting the Device worker.
const controller = new AbortController();
for (const signal of ['SIGTERM','SIGINT','SIGHUP']) process.once(signal, () => controller.abort());
async function canPrefetch() {
  const { arch, platform } = process;
  if (platform !== 'darwin' || arch !== 'arm64') return false;
  try {
    const available = await readReclaimableMemoryBytes(promisify(execFile), { strict: true });
    const total = os.totalmem();
    const disk = await statfs('.');
    const free = disk.bavail * disk.bsize;
    if (!Number.isSafeInteger(available) || !Number.isSafeInteger(total) || available > total ||
        !Number.isSafeInteger(free) || disk.bavail < 0 || disk.bsize <= 0) return false;
    const machine = { arch, platform, memoryGB: total / 2**30, availableMemoryGB: available / 2**30, freeDiskGB: free / 1e9 };
    return !mlxChatFit(machine, await setupAvailability()).error;
  } catch {
    return false;
  }
}

const eligible = await canPrefetch();
if (!controller.signal.aborted && eligible) {
  await writeFile('.local-lab/installer/prepare-chat', trainingModel.revision, {mode:0o600,flag:'wx'});
  try {
    await downloadChatWeights(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) console.error('Early chat download will retry in the workspace:', error.message);
  }
} else if (!controller.signal.aborted) {
  console.log('Qwen3 4B preparation skipped. Review model setup in Welcome.');
}

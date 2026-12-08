import os from 'node:os';
import { statfs, writeFile } from 'node:fs/promises';
import { downloadChatWeights } from '../lib/tool-setup.mjs';
import { trainingModel } from '../lib/tool-artifacts.mjs';

// The installer owns this staging directory exclusively. At handoff it stops
// and joins this process before moving the tree or starting the Device worker.
const controller = new AbortController();
for (const signal of ['SIGTERM','SIGINT','SIGHUP']) process.once(signal, () => controller.abort());
const disk = await statfs('.');
if (process.arch === 'arm64' && process.platform === 'darwin' && os.totalmem() >= 8 * 2**30 && disk.bavail * disk.bsize >= 6e9) {
  await writeFile('.local-lab/installer/prepare-chat', trainingModel.revision, {mode:0o600,flag:'wx'});
  try {
    await downloadChatWeights(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) console.error('Early chat download will retry in the workspace:', error.message);
  }
}

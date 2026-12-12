import { smallTrainingModel } from './tool-artifacts.mjs';

// Shared hardware requirements for a reviewed MLX chat model. The smaller
// tuning base (Qwen3 1.7B, about 0.9 GB of weights) needs less memory to chat
// than the 4B (about 2.3 GB); the 1.7B's figures are estimates until measured
// on a Mac.
export function mlxChatFit(machine, setup, base = null) {
  const small = base?.repository === smallTrainingModel.repository;
  const cached = small ? setup.smallModelCached : setup.modelCached;
  const hardware = { memoryGB: small ? 6 : 8, availableGB: small ? 3 : 5, diskGB: cached && setup.runtimeReady ? 0.5 : small ? 4 : 6 };
  const error = setup.setupError || (machine.arch !== 'arm64' || machine.platform !== 'darwin' ||
    machine.memoryGB < hardware.memoryGB || machine.availableMemoryGB < hardware.availableGB || machine.freeDiskGB < hardware.diskGB
    ? `The local text model needs Apple Silicon, ${hardware.memoryGB} GB of memory, ${hardware.availableGB} GB available and ${hardware.diskGB} GB free on disk.` : null);
  return { hardware, error };
}

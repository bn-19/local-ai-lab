// Shared hardware requirements for the reviewed MLX chat model.
export function mlxChatFit(machine, setup) {
  const hardware = { memoryGB: 8, availableGB: 5, diskGB: setup.modelCached && setup.runtimeReady ? 0.5 : 6 };
  const error = setup.setupError || (machine.arch !== 'arm64' || machine.platform !== 'darwin' ||
    machine.memoryGB < hardware.memoryGB || machine.availableMemoryGB < hardware.availableGB || machine.freeDiskGB < hardware.diskGB
    ? `The local text model needs Apple Silicon, ${hardware.memoryGB} GB of memory, ${hardware.availableGB} GB available and ${hardware.diskGB} GB free on disk.` : null);
  return { hardware, error };
}

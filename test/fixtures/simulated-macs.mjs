// Adapted from PR #38's declared Mac profiles. These are synthetic facts,
// including the runtime and cache state. Names describe the inputs only.
// Memory and disk are also given in exact bytes, as lib/health.mjs reports
// them, because tuning eligibility reads the unrounded values.
import { REAL_MACS } from './mac-profiles.mjs';

const bytes = (size, unit) => Math.round(size * unit);

const profile = (name, memoryGB, {
  availableMemoryGB = memoryGB / 2, freeDiskGB = 100, platform = 'darwin', arch = 'arm64',
  ollamaReady = true, ollamaModelIds = [], modelCached = true, runtimeReady = true, setupError = null,
  smallModelCached = false,
} = {}) => ({
  name,
  machine: { platform, arch, memoryGB, availableMemoryGB, freeDiskGB,
    memoryBytes: bytes(memoryGB, 2 ** 30), availableMemoryBytes: bytes(availableMemoryGB, 2 ** 30), freeDiskBytes: bytes(freeDiskGB, 1e9) },
  ollama: { ready: ollamaReady, modelIds: ollamaModelIds },
  mlx: { modelCached, smallModelCached, runtimeReady, setupError },
});

export const simulatedMacs = [
  profile('8 GB, fresh setup', 8, { freeDiskGB: 4, modelCached: false, runtimeReady: false }),
  profile('8 GB, cached MLX', 8, { availableMemoryGB: 5, freeDiskGB: 0.5, ollamaReady: false }),
  profile('8 GB, cached Ollama', 8, { freeDiskGB: 0.5, modelCached: false, runtimeReady: false,
    ollamaModelIds: ['qwen2.5-coder:1.5b'] }),
  ...[16, 18, 24, 32, 36, 48, 64, 96, 128, 192, 256, 512].map(size => profile(size + ' GB, half available', size)),
  profile('16 GB, 6 GB free', 16, { availableMemoryGB: 6 }),
  profile('32 GB, 8 GB free', 32, { availableMemoryGB: 8 }),
  profile('24 GB, 8 GB free and 8 GB disk', 24, { availableMemoryGB: 8, freeDiskGB: 8 }),
  profile('24 GB, little memory free', 24, { availableMemoryGB: 6, freeDiskGB: 8 }),
  profile('24 GB, disk below minimum', 24, { availableMemoryGB: 8, freeDiskGB: 7.9 }),
  profile('24 GB, MLX download needed', 24, { modelCached: false, runtimeReady: false, ollamaReady: false }),
  profile('24 GB, MLX runtime unavailable', 24, { runtimeReady: false, ollamaReady: false,
    setupError: 'The local MLX runtime is unavailable in this fixture.' }),
  // An 8 GB M1 tunes the smaller reviewed base (Qwen3 1.7B) once enough memory is free.
  profile('8 GB M1, half free', 8),
  profile('8 GB M1, 5 GB free', 8, { availableMemoryGB: 5 }),
  profile('8 GB M1, 5 GB free, small model cached', 8, { availableMemoryGB: 5, smallModelCached: true }),
  profile('8 GB, neither runtime usable', 8, { availableMemoryGB: 2, modelCached: false, runtimeReady: false, ollamaReady: false }),
  profile('32 GB, Intel Mac', 32, { arch: 'x64' }),
  profile('32 GB, ARM64 Linux', 32, { platform: 'linux' }),
  // Apple silicon Macs as sold, from the MacBook Neo to a 512 GB Mac Studio.
  ...REAL_MACS.map(({ name, memoryGB }) => profile(name, memoryGB)),
];

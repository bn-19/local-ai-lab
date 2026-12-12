// Simulated Macs for the tuning-tier tests. Nothing reads the real machine:
// each profile is the machine facts lib/health.mjs would report.
const appleSilicon = { platform: 'darwin', arch: 'arm64' };

export function macFacts(memoryGB, availableMemoryGB, freeDiskGB, platform = appleSilicon) {
  return { ...platform, memoryGB, availableMemoryGB, freeDiskGB,
    memoryBytes: memoryGB === undefined ? undefined : memoryGB * 2 ** 30,
    availableMemoryBytes: availableMemoryGB === undefined ? undefined : availableMemoryGB * 2 ** 30,
    freeDiskBytes: freeDiskGB === undefined ? undefined : freeDiskGB * 1e9 };
}

// Apple silicon Macs as sold, each with about half its memory free and room on disk.
export const MAC_PROFILES = [
  [8, 'none'], [16, 'compact'], [18, 'compact'], [24, 'standard'], [32, 'standard'],
  [36, 'standard'], [48, 'standard'], [64, 'standard'], [96, 'standard'], [128, 'standard'],
].map(([memoryGB, tier]) => ({
  name: memoryGB + ' GB Apple silicon Mac', tier, ready: tier !== 'none',
  machine: macFacts(memoryGB, memoryGB / 2, 100),
}));

// The edges: busy or full Macs that could tune but can't right now, and
// computers that can't tune at all.
export const EDGE_PROFILES = [
  { name: '16 GB Mac with 5 GB free', tier: 'compact', ready: false, reason: /needs about 6 GB of free memory; about 5 GB is free now/,
    machine: macFacts(16, 5, 100) },
  { name: '16 GB Mac with exactly 6 GB free', tier: 'compact', ready: true,
    machine: macFacts(16, 6, 100) },
  { name: '32 GB Mac with 7 GB free', tier: 'standard', ready: false, reason: /needs about 8 GB of free memory; about 7 GB is free now/,
    machine: macFacts(32, 7, 100) },
  { name: '16 GB Mac with 7 GB of disk', tier: 'compact', ready: false, reason: /needs 8 GB of free disk; about 7 GB is free now/,
    machine: macFacts(16, 8, 7) },
  { name: '64 GB Mac with 3 GB of disk', tier: 'standard', ready: false, reason: /needs 8 GB of free disk; about 3 GB is free now/,
    machine: macFacts(64, 40, 3) },
  { name: '18 GB Mac without a free-memory reading', tier: 'compact', ready: false, reason: /didn’t report its free memory/,
    machine: macFacts(18, undefined, 100) },
  { name: 'Intel Mac with 32 GB', tier: 'none', ready: false, reason: /Apple silicon/,
    machine: macFacts(32, 16, 100, { platform: 'darwin', arch: 'x64' }) },
  { name: 'Linux arm64 with 64 GB', tier: 'none', ready: false, reason: /Apple silicon/,
    machine: macFacts(64, 32, 100, { platform: 'linux', arch: 'arm64' }) },
  { name: '8 GB Apple silicon Mac', tier: 'none', ready: false, reason: /at least 16 GB of memory; this Mac has 8 GB\. You can still chat/,
    machine: macFacts(8, 4, 100) },
];

export const ALL_PROFILES = [...MAC_PROFILES, ...EDGE_PROFILES];

// Real Mac configurations as sold, from the MacBook Neo up to the largest
// Mac Studio. Only memory and Apple silicon matter to the capability rule
// (lib/mac-capability.mjs); the chip is named to say which Mac this is, not
// because anything gates on its speed. Each is simulated with about half its
// memory free and 100 GB free on disk, the way a Mac with a few apps open
// might look. These are simulated facts, not measurements of these Macs.
export const REAL_MACS = [
  ['MacBook Neo (A18 Pro)', 8],
  ['MacBook Air (M1)', 8], ['MacBook Air (M1)', 16],
  ['MacBook Air (M2)', 8], ['MacBook Air (M2)', 16], ['MacBook Air (M2)', 24],
  ['MacBook Air (M3)', 16], ['MacBook Air (M3)', 24],
  ['MacBook Air (M4)', 16], ['MacBook Air (M4)', 24], ['MacBook Air (M4)', 32],
  ['MacBook Pro (M3 Pro)', 18], ['MacBook Pro (M3 Pro)', 36],
  ['MacBook Pro (M4 Pro)', 24], ['MacBook Pro (M4 Pro)', 48],
  ['MacBook Pro (M4 Max)', 36], ['MacBook Pro (M4 Max)', 64], ['MacBook Pro (M4 Max)', 128],
  ['MacBook Pro (M5)', 16], ['MacBook Pro (M5)', 24], ['MacBook Pro (M5)', 32],
  ['Mac Studio (M3 Ultra)', 96], ['Mac Studio (M3 Ultra)', 256], ['Mac Studio (M3 Ultra)', 512],
].map(([model, memoryGB]) => ({ name: `${model}, ${memoryGB} GB`, model, memoryGB, machine: macFacts(memoryGB, memoryGB / 2, 100) }));

// Planning numbers standing in for what verification on a Mac would fill in
// for the bigger placeholder models. None of these are measurements.
export const CANDIDATE_FIXTURES = {
  'qwen3:8b': { downloadGB: 5.2, memoryBudgetGB: 10, diskBudgetGB: 10, minSystemMemoryGB: 16 },
  'qwen3:14b': { downloadGB: 9.3, memoryBudgetGB: 14, diskBudgetGB: 14, minSystemMemoryGB: 24 },
  'qwen2.5-coder:7b': { downloadGB: 4.7, memoryBudgetGB: 9, diskBudgetGB: 9, minSystemMemoryGB: 16 },
  'qwen3:30b-a3b': { downloadGB: 19, memoryBudgetGB: 24, diskBudgetGB: 24, minSystemMemoryGB: 48 },
};

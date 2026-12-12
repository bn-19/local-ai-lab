// Simulated Macs for the tuning tests. Nothing reads the real machine: each
// profile is the machine facts lib/health.mjs would report. The settings each
// Mac gets come from its own readings (lib/tuning-tiers.mjs); these profiles
// only say whether it can tune and, for the edges, why not.
const appleSilicon = { platform: 'darwin', arch: 'arm64' };
const bytes = (size, unit) => size === undefined ? undefined : Math.round(size * unit);

export function macFacts(memoryGB, availableMemoryGB, freeDiskGB, platform = appleSilicon) {
  return { ...platform, memoryGB, availableMemoryGB, freeDiskGB,
    memoryBytes: bytes(memoryGB, 2 ** 30), availableMemoryBytes: bytes(availableMemoryGB, 2 ** 30), freeDiskBytes: bytes(freeDiskGB, 1e9) };
}

// Apple silicon Macs as sold, each with about half its memory free and room on disk.
// An 8 GB Mac tunes the smaller base (Qwen3 1.7B), but half its memory free
// (4 GB) is a little short of the about 4.2 GB that needs (an estimate).
export const MAC_PROFILES = [8, 16, 18, 24, 32, 36, 48, 64, 96, 128, 192, 256, 512].map(memoryGB => ({
  name: memoryGB + ' GB Apple silicon Mac', tier: 'fitted', ready: memoryGB !== 8,
  machine: macFacts(memoryGB, memoryGB / 2, 100),
}));

// The edges: busy or full Macs that could tune but can't right now, and
// computers that can't tune at all.
export const EDGE_PROFILES = [
  { name: '16 GB Mac with 5 GB free', tier: 'fitted', ready: false, reason: /needs about 5\.8 GB of free memory; about 5 GB is free now/,
    machine: macFacts(16, 5, 100) },
  { name: '16 GB Mac with 6 GB free', tier: 'fitted', ready: true,
    machine: macFacts(16, 6, 100) },
  { name: '32 GB Mac with 7 GB free', tier: 'fitted', ready: false, reason: /needs about 7\.4 GB of free memory; about 7 GB is free now/,
    machine: macFacts(32, 7, 100) },
  { name: '32 GB Mac with 8 GB free', tier: 'fitted', ready: true,
    machine: macFacts(32, 8, 100) },
  { name: '16 GB Mac with 7 GB of disk', tier: 'fitted', ready: false, reason: /needs 8 GB of free disk; about 7 GB is free now/,
    machine: macFacts(16, 8, 7) },
  { name: '64 GB Mac with 3 GB of disk', tier: 'fitted', ready: false, reason: /needs 8 GB of free disk; about 3 GB is free now/,
    machine: macFacts(64, 40, 3) },
  { name: '18 GB Mac without a free-memory reading', tier: 'fitted', ready: false, reason: /didn’t report its free memory/,
    machine: macFacts(18, undefined, 100) },
  { name: 'Intel Mac with 32 GB', tier: 'none', ready: false, reason: /Apple silicon/,
    machine: macFacts(32, 16, 100, { platform: 'darwin', arch: 'x64' }) },
  { name: 'Linux arm64 with 64 GB', tier: 'none', ready: false, reason: /Apple silicon/,
    machine: macFacts(64, 32, 100, { platform: 'linux', arch: 'arm64' }) },
  { name: '8 GB Apple silicon Mac', tier: 'fitted', ready: false, reason: /needs about 4\.2 GB of free memory; about 4 GB is free now/,
    machine: macFacts(8, 4, 100) },
  { name: '8 GB M1 with 5 GB free', tier: 'fitted', ready: true,
    machine: macFacts(8, 5, 100) },
  { name: '6 GB Apple silicon computer', tier: 'none', ready: false, reason: /about 8 GB in all \(an estimate\)\. This Mac has 6 GB\. You can still chat/,
    machine: macFacts(6, 3, 100) },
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

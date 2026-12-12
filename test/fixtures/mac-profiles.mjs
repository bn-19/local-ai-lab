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

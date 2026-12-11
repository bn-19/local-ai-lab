// Simulated Macs for the tuning-tier tests. Nothing reads the real machine:
// each profile is the machine facts lib/health.mjs would report.
const appleSilicon = { platform: 'darwin', arch: 'arm64' };

// Apple silicon Macs as sold, each with about half its memory free and room on disk.
export const MAC_PROFILES = [
  [8, 'none'], [16, 'compact'], [18, 'compact'], [24, 'standard'], [32, 'standard'],
  [36, 'standard'], [48, 'standard'], [64, 'standard'], [96, 'standard'], [128, 'standard'],
].map(([memoryGB, tier]) => ({
  name: memoryGB + ' GB Apple silicon Mac', tier, ready: tier !== 'none',
  machine: { ...appleSilicon, memoryGB, availableMemoryGB: memoryGB / 2, freeDiskGB: 100 },
}));

// The edges: busy or full Macs that could tune but can't right now, and
// computers that can't tune at all.
export const EDGE_PROFILES = [
  { name: '16 GB Mac with 5 GB free', tier: 'compact', ready: false, reason: /needs about 6 GB of free memory; about 5 GB is free now/,
    machine: { ...appleSilicon, memoryGB: 16, availableMemoryGB: 5, freeDiskGB: 100 } },
  { name: '16 GB Mac with exactly 6 GB free', tier: 'compact', ready: true,
    machine: { ...appleSilicon, memoryGB: 16, availableMemoryGB: 6, freeDiskGB: 100 } },
  { name: '32 GB Mac with 7 GB free', tier: 'standard', ready: false, reason: /needs about 8 GB of free memory; about 7 GB is free now/,
    machine: { ...appleSilicon, memoryGB: 32, availableMemoryGB: 7, freeDiskGB: 100 } },
  { name: '16 GB Mac with 7 GB of disk', tier: 'compact', ready: false, reason: /needs 8 GB of free disk; 7 GB is free now/,
    machine: { ...appleSilicon, memoryGB: 16, availableMemoryGB: 8, freeDiskGB: 7 } },
  { name: '64 GB Mac with 3 GB of disk', tier: 'standard', ready: false, reason: /needs 8 GB of free disk; 3 GB is free now/,
    machine: { ...appleSilicon, memoryGB: 64, availableMemoryGB: 40, freeDiskGB: 3 } },
  { name: '18 GB Mac without a free-memory reading', tier: 'compact', ready: false, reason: /didn’t report its free memory/,
    machine: { ...appleSilicon, memoryGB: 18, freeDiskGB: 100 } },
  { name: 'Intel Mac with 32 GB', tier: 'none', ready: false, reason: /Apple silicon/,
    machine: { platform: 'darwin', arch: 'x64', memoryGB: 32, availableMemoryGB: 16, freeDiskGB: 100 } },
  { name: 'Linux arm64 with 64 GB', tier: 'none', ready: false, reason: /Apple silicon/,
    machine: { platform: 'linux', arch: 'arm64', memoryGB: 64, availableMemoryGB: 32, freeDiskGB: 100 } },
  { name: '8 GB Apple silicon Mac', tier: 'none', ready: false, reason: /at least 16 GB of memory; this Mac has 8 GB\. You can still chat/,
    machine: { ...appleSilicon, memoryGB: 8, availableMemoryGB: 4, freeDiskGB: 100 } },
];

export const ALL_PROFILES = [...MAC_PROFILES, ...EDGE_PROFILES];

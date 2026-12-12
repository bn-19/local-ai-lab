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
export const MAC_PROFILES = [8, 16, 18, 24, 32, 36, 48, 64, 96, 128, 192, 256, 512].map(memoryGB => ({
  name: memoryGB + ' GB Apple silicon Mac', tier: memoryGB === 8 ? 'none' : 'fitted', ready: memoryGB !== 8,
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
  { name: '8 GB Apple silicon Mac', tier: 'none', ready: false, reason: /about 9 GB in all \(an estimate\)\. This Mac has 8 GB\. You can still chat/,
    machine: macFacts(8, 4, 100) },
];

export const ALL_PROFILES = [...MAC_PROFILES, ...EDGE_PROFILES];

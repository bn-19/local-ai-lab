// macOS reclaimable memory is an estimate of free, inactive and speculative pages.
export async function readReclaimableMemoryBytes(run, { strict = false } = {}) {
  try {
    const { stdout } = await run(strict ? '/usr/bin/vm_stat' : 'vm_stat', [], { timeout: 2000 });
    const page = Number(strict
      ? stdout.match(/^Mach Virtual Memory Statistics: \(page size of (\d+) bytes\)$/m)?.[1]
      : stdout.match(/page size of (\d+) bytes/)?.[1] ?? 4096);
    const count = label => Number(strict
      ? stdout.match(new RegExp('^' + label + ': +([0-9]+)\\. *$', 'm'))?.[1]
      : stdout.match(new RegExp(label + ':\\s+(\\d+)'))?.[1] ?? 0);
    const bytes = (count('Pages free') + count('Pages inactive') + count('Pages speculative')) * page;
    return Number.isSafeInteger(bytes) && page > 0 ? bytes : null;
  } catch { return null; }
}

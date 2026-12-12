// What a Mac can do with local models, from its own specs.
//
// One rule for every Mac, from a MacBook Neo with 8 GB to a Mac with hundreds
// of GB: there is no fixed "16 GB works, 8 GB doesn't" line. Each reviewed
// model or recipe declares what it needs, and each Mac is checked against
// that with the same arithmetic:
//
//  - Chip: local models run on Apple silicon only (MLX and Ollama's Metal
//    build). Any Apple silicon chip counts; chip speed is not gated, because
//    nothing here has measured it.
//  - Chat: a reviewed model is offered when the Mac has at least the model's
//    minSystemMemoryGB. It is preferred (the starter pick and the bigger-Mac
//    preference) only when its working-memory budget fits within
//    CHAT_MEMORY_SHARE of the Mac's memory, so macOS and open apps keep the rest.
//  - Tuning: a recipe or base is allowed when its estimated training peak fits
//    within TUNING_MEMORY_SHARE of the Mac's memory, with that peak free at the
//    start of a run and MIN_TUNING_DISK_GB free on disk. Training also keeps
//    gradients and activations, so it gets a smaller share than chat.
//
// Both shares are estimates, not measurements. They reproduce the limits the
// app already used on the Macs it was reviewed on (a 4B model and the full
// tuning recipe from 24 GB, the lighter recipe from 16 GB), and they should
// be revised once memory is measured on real Macs
// (docs/bigger-models-verification.md). Pure functions over declared machine
// facts: no probes, no downloads, no inference. Every check fails closed.

/** Share of a Mac's memory a chat model's working budget may use and still be preferred. Estimate. */
export const CHAT_MEMORY_SHARE = 0.625;
/** Share of a Mac's memory a tuning run's estimated peak may use. Estimate. */
export const TUNING_MEMORY_SHARE = 0.375;
/** Free disk a tuning run asks for: the first run may still download the base and runtime (about 6 GB). */
export const MIN_TUNING_DISK_GB = 8;
/** Until a Mac reports its memory, plan for the smallest Mac Local Lab supports. */
export const SMALLEST_MAC_GB = 8;

const GiB = 2 ** 30;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const knownBytes = value => Number.isSafeInteger(value) && value > 0;

/** Apple silicon macOS: the only machines Local Lab runs models on. */
export function isAppleSilicon(machine) {
  return machine?.platform === 'darwin' && machine?.arch === 'arm64';
}

/**
 * The Mac's memory in GB (GiB, as macOS reports it), from the exact byte
 * reading when there is one. null when the Mac has not reported it.
 */
export function memoryGBOf(machine) {
  if (knownBytes(machine?.memoryBytes)) return machine.memoryBytes / GiB;
  return finite(machine?.memoryGB) && machine.memoryGB > 0 ? machine.memoryGB : null;
}

/** Largest chat working-memory budget this Mac prefers, in GB (an estimate). */
export function chatBudgetGB(machine) {
  return (memoryGBOf(machine) ?? SMALLEST_MAC_GB) * CHAT_MEMORY_SHARE;
}

/**
 * Whether a model with this minimum memory runs on this Mac at all. A Mac that
 * has not reported its memory is planned as the smallest supported Mac.
 */
export function meetsChatMinimum(minSystemMemoryGB, machine) {
  return finite(minSystemMemoryGB) && minSystemMemoryGB > 0 && (memoryGBOf(machine) ?? SMALLEST_MAC_GB) >= minSystemMemoryGB;
}

/** Whether a chat model's working budget is within the share this Mac prefers. */
export function comfortableForChat(memoryBudgetGB, machine) {
  return finite(memoryBudgetGB) && memoryBudgetGB > 0 && memoryBudgetGB <= chatBudgetGB(machine);
}

/**
 * What a tuning run with this estimated peak asks of a Mac: total memory
 * (the peak over the tuning share, rounded up to a whole GB), the peak free at
 * the start, and free disk. All estimates until measured.
 */
export function tuningNeeds(peakGB) {
  if (!finite(peakGB) || peakGB <= 0) return null;
  return Object.freeze({memoryGB: Math.ceil(peakGB / TUNING_MEMORY_SHARE - 1e-9), availableMemoryGB: peakGB, freeDiskGB: MIN_TUNING_DISK_GB});
}

/** Whether this Mac's chip and total memory allow a tuning run with this estimated peak. */
export function canTune(peakGB, machine) {
  const needs = tuningNeeds(peakGB), memory = memoryGBOf(machine);
  return Boolean(needs) && isAppleSilicon(machine) && memory !== null && memory >= needs.memoryGB;
}

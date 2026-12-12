// Weight-tuning settings sized to this Mac's own readings, in one place.
//
// No Mac sizes are written here: there is no "16 GB" or "24 GB" line. Every
// gate that decides whether a conversation can be tuned (Tune with examples,
// a "train a model" request, background improvement, the launch check just
// before training) and the LoRA settings the training worker receives come
// from tuningTier(). It is pure: pass the machine facts (lib/health.mjs
// health().machine, machineFacts() or a fresh launch sample), never read the
// real machine here, so tests and the Mac simulator can try any Mac.
//
// How the settings are chosen:
// 1. Read the Mac: total memory, memory free right now (macOS reclaimable
//    pages from vm_stat), free disk and the chip (Apple silicon or not).
// 2. Set a budget: memory free now, minus headroom kept for macOS and other
//    apps (TUNING_HEADROOM). A chat model that is loaded is already counted as
//    used, and no chat runs during training (the Device reservation).
// 3. Fit the settings: estimate the memory each combination would use
//    (estimatePeakBytes: model weights, runtime, sequence length, batch size,
//    tuned layers and LoRA rank) and take the strongest one that fits the
//    budget. If nothing fits, say why.
// 4. The training worker measures before it trusts the estimate: a short
//    trial run records the real peak and steps down to smaller settings when
//    it comes close to the budget, and an out-of-memory failure mid-training
//    retries with the next smaller settings (scripts/finetune-worker.py).
//
// What is fixed below describes the model and the safety margin, not the
// Mac: the base model's size, the headroom rule, and how much macOS and the
// app use when idle. All of them are estimates until a trial run measures a
// real peak; the first real check is planned on an M5 MacBook Pro with 32 GB.
//
// Two base models are reviewed for tuning (lib/tool-artifacts.mjs): Qwen3 4B
// (about 2.3 GB of weights) and, for Macs whose memory can't fit it even when
// idle, Qwen3 1.7B (about 0.9 GB). A Mac gets the strongest base its idle
// budget can hold, by the same arithmetic, so no Mac size picks the model
// either. A conversation keeps the base it was set up with: its tuned versions
// are adapters for that base. A large Mac gets the strongest settings for the
// 4B rather than a bigger model; bigger bases can join TUNING_BASES once each
// is verified on a Mac.

const APPLE_SILICON = 'Tuning a model needs a Mac with Apple silicon.';
const CHAT_STILL_WORKS = 'You can still chat with local models on this Mac.';
const GiB = 2 ** 30;
const GB = 1e9;

/** The reviewed base models' footprints, strongest first. Estimates, until a trial run measures them. */
export const TUNING_BASE = Object.freeze({
  id: 'mlx-community/Qwen3-4B-4bit', revision: '4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25', name: 'Qwen3 4B',
  layers: 36, hidden: 2560, attentionHeads: 32, vocabulary: 151936, weightsGiB: 2.3, runtimeGiB: 1.0,
});
export const SMALL_TUNING_BASE = Object.freeze({
  id: 'Qwen/Qwen3-1.7B-MLX-4bit', revision: '21457c6f51ed54a7c16e988c0844db973815c137', name: 'Qwen3 1.7B',
  layers: 28, hidden: 2048, attentionHeads: 16, vocabulary: 151936, weightsGiB: 0.9, runtimeGiB: 1.0,
});
export const TUNING_BASES = Object.freeze([TUNING_BASE, SMALL_TUNING_BASE]);
/**
 * The tuning base for a model ({id|repository}), or null. Sizing goes by the
 * repository; lib/tool-artifacts.mjs checks the pinned revision and files.
 */
export function tuningBaseFor(model) {
  const id = model?.repository ?? model?.id;
  return TUNING_BASES.find(base => base.id === id) ?? null;
}

/** Kept free for macOS and other apps while training: the larger of the two. */
export const TUNING_HEADROOM = Object.freeze({ minimumGiB: 1.5, shareOfMemory: 0.1 });
/** What macOS and Local Lab use when idle. Only says whether a Mac could ever tune. Estimate. */
export const IDLE_SYSTEM_GIB = 3;
/** Free disk a run asks for: the first run may still download the base and runtime (about 6 GB). */
export const TUNING_DISK_GB = 8;
/** A trial peak above this share of the budget steps down to smaller settings (scripts/finetune-worker.py). */
export const TRIAL_PEAK_SHARE = 0.9;

// The settings tried, strongest first. A run has at most nine training
// examples, so the batch stays at one. More tuned layers (with a matching
// rank) learn more, so they come first. A full example (instructions, a
// 600-character request and a 500-character answer) is roughly 450 to 600
// tokens, so 640 is tried only after every layer count fails at 768 or more;
// the worker still refuses any example longer than the chosen length.
const SEQUENCE_LENGTHS = Object.freeze([1024, 896, 768]);
const SHORTEST_SEQUENCE = 640;
const LAYER_COUNTS = Object.freeze([16, 12, 8, 6, 4, 2]);
const BATCH_SIZE = 1;
const ITERATIONS = 40;
const LEARNING_RATE = 0.0001;
const SCALE = 16;
const rankFor = layers => Math.min(16, Math.max(4, layers));

/**
 * Estimated peak memory of a LoRA training run, in bytes. An estimate: the
 * worker's trial run measures the real one.
 * settings: { numLayers, rank, maxSeqLength, batchSize }
 */
export function estimatePeakBytes({ numLayers, rank, maxSeqLength, batchSize = BATCH_SIZE }, base = TUNING_BASE) {
  const tokens = batchSize * maxSeqLength;
  const fixed = (base.weightsGiB + base.runtimeGiB) * GiB;
  // Output logits and their gradient in float32: the largest single buffer.
  const logits = tokens * base.vocabulary * 4 * 2;
  // Activations kept for each tuned layer (gradient checkpointing), bfloat16.
  const activations = tokens * numLayers * base.hidden * 2 * 8;
  // One layer's attention scores at a time, recomputed under checkpointing.
  const attention = batchSize * base.attentionHeads * maxSeqLength ** 2 * 4;
  // LoRA weights, gradients and optimizer state on seven projections per layer.
  const lora = numLayers * 7 * rank * base.hidden * 2 * 4 * 4;
  return Math.ceil(fixed + logits + activations + attention + lora);
}

const labelFor = ({ numLayers, rank, maxSeqLength }, base = TUNING_BASE) => `${numLayers} of ${base.layers} layers, rank ${rank}, up to ${maxSeqLength} tokens`;
const settingsFor = (maxSeqLength, numLayers) => ({ numLayers, rank: rankFor(numLayers), maxSeqLength, batchSize: BATCH_SIZE });
/** Every combination, strongest first: the most tuned layers, then the longest sequence. */
const CHOICES = Object.freeze([
  ...LAYER_COUNTS.flatMap(layers => SEQUENCE_LENGTHS.map(length => settingsFor(length, layers))),
  ...LAYER_COUNTS.map(layers => settingsFor(SHORTEST_SEQUENCE, layers)),
]);
/** A base's smallest settings' estimated peak: below this, none of its settings fit. */
export const minimumPeakBytes = (base = TUNING_BASE) => estimatePeakBytes(CHOICES.at(-1), base);
/** The smallest settings' estimated peak on the smallest reviewed base: below this, no Mac can tune. */
export const MINIMUM_PEAK_BYTES = Math.min(...TUNING_BASES.map(minimumPeakBytes));

const knownBytes = value => Number.isSafeInteger(value) && value >= 0;
const shown = (bytes, unit) => Math.floor(bytes / unit * 10) / 10;
const roundUp = (bytes, unit) => Math.ceil(bytes / unit * 10 - 1e-9) / 10;

/** Room kept for macOS and other apps on a Mac with this much memory. */
export const headroomBytes = memoryBytes => Math.max(TUNING_HEADROOM.minimumGiB * GiB, TUNING_HEADROOM.shareOfMemory * memoryBytes);

/**
 * The memory a run may use: free memory now minus headroom (budgetBytes, null
 * without a reading), and the most this Mac could offer when idle
 * (bestCaseBytes).
 */
export function tuningBudget({ memoryBytes, availableMemoryBytes } = {}) {
  const headroom = headroomBytes(memoryBytes);
  return {
    headroomBytes: Math.round(headroom),
    bestCaseBytes: Math.max(0, Math.floor(memoryBytes - IDLE_SYSTEM_GIB * GiB - headroom)),
    budgetBytes: knownBytes(availableMemoryBytes) ? Math.max(0, Math.floor(availableMemoryBytes - headroom)) : null,
  };
}

/** The smallest total memory whose idle budget fits the smallest settings. Derived, rounded up to a whole GB. */
/**
 * The least total memory (whole GB) whose idle budget fits a training peak of
 * peakBytes: the peak plus macOS at idle plus headroom. Derived, an estimate.
 */
export function minimumMemoryGB(peakBytes = MINIMUM_PEAK_BYTES) {
  const needed = peakBytes / GiB + IDLE_SYSTEM_GIB;
  return Math.ceil(Math.max(needed + TUNING_HEADROOM.minimumGiB, needed / (1 - TUNING_HEADROOM.shareOfMemory)) - 1e-9);
}

/** What a run with this estimated peak asks of a Mac: derived from the same budget, never a fixed bracket. */
export function requirementsFor(peakBytes) {
  if (!Number.isFinite(peakBytes) || peakBytes <= 0) return null;
  return Object.freeze({ memoryGB: minimumMemoryGB(peakBytes), availableMemoryGB: roundUp(peakBytes + TUNING_HEADROOM.minimumGiB * GiB, GiB), freeDiskGB: TUNING_DISK_GB });
}

/** What the smallest settings ask of a Mac, for one that can't tune. */
export function minimumRequirements() {
  return requirementsFor(MINIMUM_PEAK_BYTES);
}

/** The MLX allocator guideline for a run: some room above the estimate, never past the budget. Whole GiB, 2 to 16. */
function memoryLimitGB(peakBytes, budgetBytes) {
  const peak = Math.ceil(peakBytes / GiB), roomy = Math.ceil(peakBytes * 1.25 / GiB), budget = Math.floor(budgetBytes / GiB);
  return Math.min(16, Math.max(2, peak, Math.min(roomy, budget)));
}

/**
 * The strongest settings whose estimated peak fits budgetBytes, with the
 * smaller ones the worker may step down to, or null when none fit.
 */
export function planTuning(budgetBytes, base = TUNING_BASE) {
  if (!Number.isFinite(budgetBytes) || !TUNING_BASES.includes(base)) return null;
  const index = CHOICES.findIndex(choice => estimatePeakBytes(choice, base) <= budgetBytes);
  if (index < 0) return null;
  const chosen = CHOICES[index], peak = estimatePeakBytes(chosen, base);
  // Smaller settings for the worker's trial and back-off: no more layers and
  // no longer sequences than planned, each using clearly less memory than the
  // one before (at least a tenth of a GiB), at most four.
  const fallbacks = [];
  let last = peak;
  for (const choice of CHOICES.slice(index + 1)) {
    const estimate = estimatePeakBytes(choice, base);
    if (estimate > last - GiB / 10 || choice.numLayers > chosen.numLayers || choice.maxSeqLength > chosen.maxSeqLength) continue;
    fallbacks.push(Object.freeze({ label: labelFor(choice, base), numLayers: choice.numLayers, rank: choice.rank, maxSeqLength: choice.maxSeqLength, estimatedPeakBytes: estimate }));
    last = estimate;
    if (fallbacks.length === 4) break;
  }
  return Object.freeze({
    tier: 'fitted', label: labelFor(chosen, base), base: Object.freeze({ id: base.id, revision: base.revision, name: base.name }),
    numLayers: chosen.numLayers, rank: chosen.rank, scale: SCALE, dropout: 0, batchSize: chosen.batchSize,
    maxSeqLength: chosen.maxSeqLength, iterations: ITERATIONS, learningRate: LEARNING_RATE,
    estimatedPeakBytes: peak, budgetBytes: Math.floor(budgetBytes), mlxMemoryLimitGB: memoryLimitGB(peak, budgetBytes),
    fallbacks: Object.freeze(fallbacks),
  });
}

/** The least memory a recipe can still run in, after the worker steps down as far as it can. */
export const smallestPeakBytes = recipe => recipe.fallbacks?.at(-1)?.estimatedPeakBytes ?? recipe.estimatedPeakBytes;

/**
 * Whether and how this Mac can tune, from its own readings.
 * machine: { memoryBytes, availableMemoryBytes, freeDiskBytes, platform, arch }
 * options.base: the base a conversation is already set up with ({id,
 *   revision}); without it, the strongest base this Mac's idle budget holds.
 * Rounded readings (memoryGB) are display values and never decide.
 * Returns { tier: 'fitted' | 'none', base, recipe, requirements, budget, ready,
 *   summary, reason, need }:
 *   recipe: the settings for a run now (or, when memory is busy, the ones
 *     this Mac would get when idle: forNow is false); null for 'none';
 *   requirements: { memoryGB, availableMemoryGB, freeDiskGB } for display,
 *     all derived from the estimate and this Mac's headroom;
 *   ready says whether a run may start right now (memory and disk free);
 *   reason is why a run can't start now (null when ready); need is the same
 *   in a few words, for a status line.
 */
export function tuningTier(machine = {}, { base: bound = null } = {}) {
  const facts = machine && typeof machine === 'object' ? machine : {};
  const { memoryBytes, availableMemoryBytes, freeDiskBytes } = facts;
  const none = (reason, need, base = null) => ({ tier: 'none', base, recipe: null, forNow: false, requirements: null, budget: null, ready: false, summary: reason, reason, need });
  if (facts.platform !== 'darwin' || facts.arch !== 'arm64') return none(APPLE_SILICON + ' ' + CHAT_STILL_WORKS, 'Needs a Mac with Apple silicon');
  // Before the smaller base, every MLX chat used the 4B; the setup and the
  // artifact checks refuse any other model before tuning reaches here.
  const pinned = bound == null ? null : tuningBaseFor(bound) ?? TUNING_BASE;
  if (!knownBytes(memoryBytes) || memoryBytes === 0)
    return none('This Mac didn’t report its memory, so tuning is unavailable. ' + CHAT_STILL_WORKS, 'Needs this Mac’s memory reading', pinned);
  const budget = tuningBudget(facts);
  const memoryGB = shown(memoryBytes, GiB);
  // The strongest base this Mac could tune when idle, or the conversation's own.
  const base = pinned ?? TUNING_BASES.find(candidate => planTuning(budget.bestCaseBytes, candidate)) ?? TUNING_BASES.at(-1);
  const idle = planTuning(budget.bestCaseBytes, base);
  const floor = minimumPeakBytes(base), minimum = minimumMemoryGB(floor);
  if (!idle) {
    const which = pinned && pinned !== TUNING_BASES.at(-1) ? `Tuning ${base.name}` : 'Tuning';
    // A chat saved with a bigger base can't switch, but a new chat can use one that fits.
    const fits = pinned && TUNING_BASES.find(candidate => planTuning(budget.bestCaseBytes, candidate));
    const instead = fits ? ` A new chat can tune ${fits.name} on this Mac.` : '';
    return none(`${which} needs about ${roundUp(floor, GiB)} GB of memory for training on top of macOS and the app, about ${minimum} GB in all (an estimate). This Mac has ${memoryGB} GB.${instead} ${CHAT_STILL_WORKS}`,
      `Needs about ${minimum} GB of memory`, base);
  }
  const now = budget.budgetBytes === null ? null : planTuning(budget.budgetBytes, base);
  const recipe = now ?? idle;
  const requirements = Object.freeze({ memoryGB: minimum, availableMemoryGB: roundUp(floor + budget.headroomBytes, GiB), freeDiskGB: TUNING_DISK_GB });
  const summary = `Tuning ${base.name} on this ${memoryGB} GB Mac is sized to the memory free when it starts: now that’s ${recipe.label}, using about ${roundUp(recipe.estimatedPeakBytes, GiB)} GB. That’s an estimate until a short trial run measures it.`;
  let reason = null, need = null;
  if (budget.budgetBytes === null) {
    reason = 'This Mac didn’t report its free memory, so tuning waits. Try again in a moment.';
    need = 'Waiting for a free-memory reading';
  } else if (!now) {
    reason = `Tuning needs about ${requirements.availableMemoryGB} GB of free memory; about ${shown(availableMemoryBytes, GiB)} GB is free now. Close other apps and try again.`;
    need = `Needs ${requirements.availableMemoryGB} GB free memory`;
  } else if (!knownBytes(freeDiskBytes)) {
    reason = 'This Mac didn’t report its free disk space, so tuning waits. Try again in a moment.';
    need = 'Waiting for a free-disk reading';
  } else if (freeDiskBytes < TUNING_DISK_GB * GB) {
    reason = `Tuning needs ${TUNING_DISK_GB} GB of free disk; about ${shown(freeDiskBytes, GB)} GB is free now.`;
    need = `Needs ${TUNING_DISK_GB} GB free disk`;
  }
  return { tier: 'fitted', base, recipe, forNow: Boolean(now), requirements, budget, ready: reason === null, summary, reason, need };
}

/** What the app shows (health, setup plans): the settings label and estimate, no internals. */
export function publicTuningTier(machine, options) {
  const { tier, ready, summary, reason, requirements, recipe, forNow, base } = tuningTier(machine, options);
  const tenth = bytes => Math.round(bytes / GiB * 10) / 10;
  return { tier, ready, summary, reason, requirements, model: base ? { id: base.id, revision: base.revision, name: base.name } : null,
    settings: recipe ? { label: recipe.label, numLayers: recipe.numLayers, rank: recipe.rank, maxSeqLength: recipe.maxSeqLength,
      estimatedPeakGB: tenth(recipe.estimatedPeakBytes), budgetGB: tenth(recipe.budgetBytes), forNow } : null };
}

/**
 * Personal profiles keep their own reviewed gate (lib/personal-profiles.mjs)
 * and the settings the app always used for them.
 */
export const PERSONAL_PROFILE_RECIPE = Object.freeze({
  tier: 'personal', label: 'Personal profile recipe', numLayers: 8, rank: 8, scale: SCALE, dropout: 0, batchSize: 1,
  maxSeqLength: 1024, iterations: ITERATIONS, learningRate: LEARNING_RATE, mlxMemoryLimitGB: 8, fallbacks: Object.freeze([]),
});

const whole = (value, low, high) => Number.isSafeInteger(value) && value >= low && value <= high;
/** A recipe from planTuning, checked field by field before the worker sees it; anything else is refused. */
export function checkedRecipe(recipe) {
  const bad = () => Error('Unreviewed tuning settings');
  if (!recipe || typeof recipe !== 'object') throw bad();
  const { numLayers, rank, scale, dropout, batchSize, maxSeqLength, iterations, learningRate, mlxMemoryLimitGB, fallbacks = [] } = recipe;
  // A fitted recipe names its reviewed base; personal profiles use the 4B.
  const base = recipe.base === undefined ? TUNING_BASE : tuningBaseFor(recipe.base);
  if (!base || (recipe.base !== undefined && recipe.base.revision !== base.revision)) throw bad();
  if (!whole(numLayers, 1, base.layers) || !whole(rank, 1, 64) || !whole(batchSize, 1, 8) || !whole(maxSeqLength, 256, 4096) ||
      !whole(iterations, 1, 200) || !whole(mlxMemoryLimitGB, 2, 16) || scale !== SCALE || dropout !== 0 || learningRate !== LEARNING_RATE)
    throw bad();
  if (recipe.budgetBytes !== undefined && !whole(recipe.budgetBytes, 1, Number.MAX_SAFE_INTEGER)) throw bad();
  if (!Array.isArray(fallbacks) || fallbacks.length > 8 ||
      !fallbacks.every(step => step && typeof step.label === 'string' && step.label.length <= 120 && whole(step.numLayers, 1, numLayers) && whole(step.rank, 1, Math.max(rank, 4)) && whole(step.maxSeqLength, 256, maxSeqLength)))
    throw bad();
  return recipe;
}

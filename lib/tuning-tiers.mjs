// Which weight-tuning recipe this Mac can run, in one place.
//
// Every gate that decides whether a conversation can be tuned (Tune with
// examples, a "train a model" request, background improvement) and the LoRA
// settings the training worker receives come from tuningTier(). It is pure:
// pass the machine facts (lib/health.mjs health().machine or machineFacts()),
// never read the real machine here, so tests can simulate any Mac.
//
// The base model is mlx-community/Qwen3-4B-4bit (about 2.3 GB of weights,
// lib/tool-artifacts.mjs). Training runs mlx_lm LoRA with gradient
// checkpointing and batch size 1, and the worker caps MLX at the tier's
// mlxMemoryLimitGB (scripts/finetune-worker.py).
//
// The memory figures below are estimates, not measurements:
// the peak memory of either recipe has not been measured on a 16 GB Mac.
// Each training result records the peak MLX memory it used
// (baseline.json / adapted.json peakMemoryBytes), so these can be revised
// from real runs.
//
// standard (24 GB or more) — the recipe the app has always used: LoRA on the
//   last 8 layers, rank 8, sequences up to 1024 tokens, 40 iterations, an
//   8 GB MLX limit, so it asks for 8 GB of available memory.
// compact (16 to 23 GB) — the same model and the same held-out checks, with a
//   smaller footprint:
//   - LoRA on 4 layers at rank 4: a quarter of the trainable parameters, and
//     fewer layers to keep activations and gradients for.
//   - Sequences up to 768 tokens instead of 1024. At batch size 1 the largest
//     single buffer is the output logits (about 151k vocabulary entries per
//     token), so this cuts the biggest allocation by a quarter. 512 would cut
//     more, but a full example (the chat instructions, a 600-character request
//     and a 500-character answer, plus any saved preferences) is roughly 450 to
//     600 tokens, and the worker rejects any example longer than the limit.
//   - 30 iterations instead of 40, so a run on a base chip's smaller GPU stays
//     inside the worker's 15-minute limit (an estimate, not measured).
//   - A 6 GB MLX limit, so it asks for 6 GB of available memory. macOS lets
//     the GPU use only part of a 16 GB Mac's memory (commonly cited as about
//     two-thirds; not measured here), and the app, Ollama and macOS need the
//     rest, so 6 GB leaves headroom on both counts.
//   Free disk stays at 8 GB on both tiers: the run's own files are small, but
//   the first tuning may still download the model and runtime (about 6 GB),
//   and a 16 GB Mac is the likelier of the two to swap under load.
// none (under 16 GB, or not a Mac with Apple silicon) — MLX training needs
//   Apple silicon, and on an 8 GB Mac the model, macOS and the app leave too
//   little room to train safely. Chatting still works.

const APPLE_SILICON = 'Tuning a model needs a Mac with Apple silicon.';
const CHAT_STILL_WORKS = 'You can still chat with local models on this Mac.';

/** The reviewed recipes. Frozen: the training worker receives exactly these. */
export const TUNING_RECIPES = Object.freeze({
  standard: Object.freeze({
    tier: 'standard', label: 'Full recipe',
    numLayers: 8, rank: 8, scale: 16, dropout: 0, batchSize: 1, maxSeqLength: 1024, iterations: 40, learningRate: 0.0001,
    mlxMemoryLimitGB: 8,
  }),
  compact: Object.freeze({
    tier: 'compact', label: 'Lighter recipe for 16 GB Macs',
    numLayers: 4, rank: 4, scale: 16, dropout: 0, batchSize: 1, maxSeqLength: 768, iterations: 30, learningRate: 0.0001,
    mlxMemoryLimitGB: 6,
  }),
});

/** What each tier asks of the Mac before a run starts. */
export const TUNING_REQUIREMENTS = Object.freeze({
  standard: Object.freeze({ memoryGB: 24, availableMemoryGB: 8, freeDiskGB: 8 }),
  compact: Object.freeze({ memoryGB: 16, availableMemoryGB: 6, freeDiskGB: 8 }),
});

const number = value => typeof value === 'number' && Number.isFinite(value);
const gb = value => (Math.round(value * 10) / 10).toString();

/**
 * The tuning tier for a Mac.
 * machine: { memoryGB, availableMemoryGB, freeDiskGB, platform, arch }
 * Returns { tier: 'standard' | 'compact' | 'none', recipe, requirements,
 *   ready, summary, reason, need }:
 *   recipe and requirements are null for 'none';
 *   ready says whether a run may start right now (memory and disk free);
 *   summary says in plain words what this Mac can do;
 *   reason is why a run can't start now (null when ready);
 *   need is the same in a few words, for a status line.
 */
export function tuningTier(machine = {}) {
  const facts = machine && typeof machine === 'object' ? machine : {};
  const memoryGB = facts.memoryGB;
  const appleSilicon = facts.platform === 'darwin' && facts.arch === 'arm64';
  const none = (reason, need) => ({ tier: 'none', recipe: null, requirements: null, ready: false, summary: reason, reason, need });
  if (!appleSilicon) return none(APPLE_SILICON + ' ' + CHAT_STILL_WORKS, 'Needs a Mac with Apple silicon');
  if (!number(memoryGB)) return none('This Mac didn’t report its memory, so tuning is unavailable. ' + CHAT_STILL_WORKS, 'Needs this Mac’s memory reading');
  if (memoryGB < TUNING_REQUIREMENTS.compact.memoryGB)
    return none(`Tuning a model needs at least ${TUNING_REQUIREMENTS.compact.memoryGB} GB of memory; this Mac has ${gb(memoryGB)} GB. ${CHAT_STILL_WORKS}`,
      `Needs at least ${TUNING_REQUIREMENTS.compact.memoryGB} GB of memory`);
  const tier = memoryGB >= TUNING_REQUIREMENTS.standard.memoryGB ? 'standard' : 'compact';
  const recipe = TUNING_RECIPES[tier], requirements = TUNING_REQUIREMENTS[tier];
  const summary = tier === 'standard'
    ? `Your ${gb(memoryGB)} GB Mac uses the full tuning recipe.`
    : `Your ${gb(memoryGB)} GB Mac uses a lighter tuning recipe. It trains fewer layers on shorter examples to use less memory, and it may learn less than on a Mac with ${TUNING_REQUIREMENTS.standard.memoryGB} GB or more. How much memory it needs on a Mac this size is an estimate; it hasn’t been measured yet.`;
  let reason = null, need = null;
  if (!number(facts.availableMemoryGB)) {
    reason = 'This Mac didn’t report its free memory, so tuning waits. Try again in a moment.';
    need = 'Waiting for a free-memory reading';
  } else if (facts.availableMemoryGB < requirements.availableMemoryGB) {
    reason = `Tuning on this ${gb(memoryGB)} GB Mac needs about ${requirements.availableMemoryGB} GB of free memory; about ${gb(facts.availableMemoryGB)} GB is free now. Close other apps and try again.`;
    need = `Needs ${requirements.availableMemoryGB} GB free memory`;
  } else if (!number(facts.freeDiskGB)) {
    reason = 'This Mac didn’t report its free disk space, so tuning waits. Try again in a moment.';
    need = 'Waiting for a free-disk reading';
  } else if (facts.freeDiskGB < requirements.freeDiskGB) {
    reason = `Tuning needs ${requirements.freeDiskGB} GB of free disk; ${gb(facts.freeDiskGB)} GB is free now.`;
    need = `Needs ${requirements.freeDiskGB} GB free disk`;
  }
  return { tier, recipe, requirements, ready: reason === null, summary, reason, need };
}

/** The tier as the app shows it (health, setup plans): no recipe internals. */
export function publicTuningTier(machine) {
  const { tier, ready, summary, reason, requirements } = tuningTier(machine);
  return { tier, ready, summary, reason, requirements };
}

/** The recipe for a tier name, or an error for anything unreviewed. */
export function recipeFor(tier) {
  const recipe = Object.hasOwn(TUNING_RECIPES, tier) ? TUNING_RECIPES[tier] : null;
  if (!recipe) throw Error('Unreviewed tuning tier');
  return recipe;
}

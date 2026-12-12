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
// checkpointing and batch size 1. The worker sets the tier's MLX allocator
// guideline (scripts/finetune-worker.py). It does not cap process memory.
//
// Which recipe a Mac gets is not a fixed memory line: each recipe declares
// its estimated training peak (RECIPE_PEAK_GB), and lib/mac-capability.mjs
// turns that into what the Mac needs (the peak within its tuning share of
// memory, the peak free at the start, and free disk). A Mac gets the fullest
// recipe its specs allow. With today's estimates that works out to the full
// recipe from 22 GB (every 24 GB and larger Mac), the lighter one from 16 GB,
// and none below that. These are estimates: the training peak on a 16 GiB Mac
// is unmeasured, and the reported MLX peaks describe the baseline and adapted
// evaluation subprocesses.
//
// standard (full recipe) — the recipe the app has always used: LoRA on the
//   last 8 layers, rank 8, sequences up to 1024 tokens, 40 iterations, an
//   8 GiB MLX allocator guideline and 8 GiB of available memory.
// compact (lighter recipe) — the same model and the same held-out checks, with a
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
//   - A 6 GiB MLX allocator guideline and 6 GiB of available memory.
//     Actual training memory and system pressure depend on the workload.
//   Free disk stays at 8 GB on both tiers: the run's own files are small, but
//   the first tuning may still download the model and runtime (about 6 GB),
//   and a 16 GB Mac is the likelier of the two to swap under load.
// none (not enough memory for the lighter recipe's estimated peak, or not a
//   Mac with Apple silicon) — MLX training needs Apple silicon, and on an 8 GB
//   Mac the model, macOS and the app leave too little room to train safely.
//   Chatting still works.

import {canTune, tuningNeeds, isAppleSilicon} from './mac-capability.mjs';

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
    tier: 'compact', label: 'Lighter recipe for Macs with less memory',
    numLayers: 4, rank: 4, scale: 16, dropout: 0, batchSize: 1, maxSeqLength: 768, iterations: 30, learningRate: 0.0001,
    mlxMemoryLimitGB: 6,
  }),
});

/**
 * Estimated training peak of each recipe on the reviewed 4B base, in GB: the
 * MLX allocator guideline the worker sets. An estimate, not a measurement.
 */
export const RECIPE_PEAK_GB = Object.freeze({ standard: 8, compact: 6 });

/** The fullest recipe first: a Mac gets the first one its specs allow. */
const RECIPE_ORDER = Object.freeze(['standard', 'compact']);

/** What each recipe asks of the Mac before a run starts, derived from its estimated peak. */
export const TUNING_REQUIREMENTS = Object.freeze(Object.fromEntries(RECIPE_ORDER.map(tier => [tier, tuningNeeds(RECIPE_PEAK_GB[tier])])));

const GiB = 2 ** 30;
const GB = 1e9;
const knownBytes = value => Number.isSafeInteger(value) && value >= 0;
const displayedSize = (bytes, unit) => Math.floor(bytes / unit * 10) / 10;

/**
 * The tuning tier for a Mac.
 * machine: { memoryBytes, availableMemoryBytes, freeDiskBytes, platform, arch }
 * Older rounded readings are display values and cannot establish eligibility.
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
  const { memoryBytes, availableMemoryBytes, freeDiskBytes } = facts;
  const appleSilicon = isAppleSilicon(facts);
  const none = (reason, need) => ({ tier: 'none', recipe: null, requirements: null, ready: false, summary: reason, reason, need });
  if (!appleSilicon) return none(APPLE_SILICON + ' ' + CHAT_STILL_WORKS, 'Needs a Mac with Apple silicon');
  if (!knownBytes(memoryBytes) || memoryBytes === 0)
    return none('This Mac didn’t report its memory, so tuning is unavailable. ' + CHAT_STILL_WORKS, 'Needs this Mac’s memory reading');
  // Exact bytes only: a rounded memoryGB reading never decides eligibility.
  const tier = RECIPE_ORDER.find(name => canTune(RECIPE_PEAK_GB[name], { platform: facts.platform, arch: facts.arch, memoryBytes }));
  const lightest = TUNING_REQUIREMENTS[RECIPE_ORDER.at(-1)];
  if (!tier)
    return none(`Tuning a model needs at least ${lightest.memoryGB} GB of memory; this Mac has ${displayedSize(memoryBytes, GiB)} GB. ${CHAT_STILL_WORKS}`,
      `Needs at least ${lightest.memoryGB} GB of memory`);
  const recipe = TUNING_RECIPES[tier], requirements = TUNING_REQUIREMENTS[tier];
  const memoryGB = displayedSize(memoryBytes, GiB);
  const summary = tier === 'standard'
    ? `Your ${memoryGB} GB Mac uses the full tuning recipe.`
    : `Your ${memoryGB} GB Mac uses a lighter tuning recipe. It trains fewer layers on shorter examples to reduce memory use, and it may learn less than the full recipe. How much memory it needs on a Mac this size is an estimate; it hasn’t been measured yet.`;
  let reason = null, need = null;
  if (!knownBytes(availableMemoryBytes)) {
    reason = 'This Mac didn’t report its free memory, so tuning waits. Try again in a moment.';
    need = 'Waiting for a free-memory reading';
  } else if (availableMemoryBytes < requirements.availableMemoryGB * GiB) {
    reason = `Tuning on this ${memoryGB} GB Mac needs about ${requirements.availableMemoryGB} GB of free memory; about ${displayedSize(availableMemoryBytes, GiB)} GB is free now. Close other apps and try again.`;
    need = `Needs ${requirements.availableMemoryGB} GB free memory`;
  } else if (!knownBytes(freeDiskBytes)) {
    reason = 'This Mac didn’t report its free disk space, so tuning waits. Try again in a moment.';
    need = 'Waiting for a free-disk reading';
  } else if (freeDiskBytes < requirements.freeDiskGB * GB) {
    reason = `Tuning needs ${requirements.freeDiskGB} GB of free disk; about ${displayedSize(freeDiskBytes, GB)} GB is free now.`;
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

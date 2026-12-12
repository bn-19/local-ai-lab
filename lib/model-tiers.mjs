// The verification gate for catalog models and tuning bases, and which of
// them a Mac is offered.
//
// What a Mac can run or tune comes from its own specs and each model's
// declared needs (lib/mac-capability.mjs): there are no fixed memory tiers.
// Pure data and pure functions: no probes, no downloads, no inference.
//
// Larger candidates are listed as placeholders in lib/model-catalog.mjs and
// here (tuning bases). A placeholder is never installed, recommended, picked
// as a starter or downloaded until it is promoted after verification on a
// real Mac: see docs/bigger-models-verification.md. Every check fails closed.

import {trainingModel, smallTrainingModel} from './tool-artifacts.mjs';
import {meetsChatMinimum, isAppleSilicon, canTune} from './mac-capability.mjs';
import {SMALL_TUNING_BASE, TUNING_BASE, minimumPeakBytes} from './tuning-tiers.mjs';

const finite = value => typeof value === 'number' && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;

// Fields a chat catalog entry must carry before it may be installed or offered.
export const REQUIRED_VERIFIED_FIELDS = Object.freeze(['digest', 'downloadGB', 'memoryBudgetGB', 'diskBudgetGB',
  'minSystemMemoryGB', 'paramsB', 'quantization', 'license', 'verifiedOn']);

/**
 * True only for an entry explicitly marked verified with a pinned digest and
 * every planning number filled. Anything else (placeholder, verified missing
 * or false, null digest, missing size) is unverified and excluded everywhere.
 * The reviewed manifest file itself is checked when lib/model-catalog.mjs
 * builds its catalog and again before any download (lib/model-download.mjs).
 */
export function isVerifiedEntry(entry) {
  return Boolean(entry) && typeof entry === 'object' && entry.verified === true && entry.placeholder !== true &&
    typeof entry.id === 'string' && typeof entry.digest === 'string' && HEX64.test(entry.digest) &&
    ['downloadGB', 'memoryBudgetGB', 'diskBudgetGB', 'minSystemMemoryGB', 'paramsB'].every(key => positive(entry[key])) &&
    typeof entry.quantization === 'string' && entry.quantization.length > 0 &&
    typeof entry.license === 'string' && entry.license.length > 0 &&
    typeof entry.verifiedOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.verifiedOn) &&
    Array.isArray(entry.modalities);
}

/** Verified entries only; never throws on malformed input. */
export function verifiedOnly(entries) {
  return Array.isArray(entries) ? entries.filter(isVerifiedEntry) : [];
}

/**
 * Whether this Mac is offered a model for chat: a verified entry whose
 * minimum memory the Mac meets. Unverified entries never are. Whether it is
 * also preferred, and how well it fits right now, is lib/model-fit.mjs.
 */
export function offeredForChat(model, machine) {
  return isVerifiedEntry(model) && meetsChatMinimum(model.minSystemMemoryGB, machine);
}

/**
 * Promote a placeholder once it has been verified on a Mac: returns the entry
 * with the verified values filled in, verified:true and no placeholder flag.
 * Throws if any required value is missing, so a half-filled entry cannot be
 * promoted. The resulting entry still needs its byte-identical manifest in
 * lib/manifests/ (checked when the catalog loads). Use it to check a
 * promotion; the real change is the same edit made to the data in source.
 */
export function promotePlaceholder(placeholder, verifiedFields) {
  const entry = {...placeholder, ...verifiedFields, verified:true};
  delete entry.placeholder;
  delete entry.unverified;
  if (!isVerifiedEntry(entry)) {
    const missing = REQUIRED_VERIFIED_FIELDS.filter(key => entry[key] === null || entry[key] === undefined || entry[key] === '');
    throw Error('Cannot promote ' + placeholder?.id + ': verify and fill ' + (missing.length ? missing.join(', ') : 'valid values') +
      ' (see docs/bigger-models-verification.md)');
  }
  return entry;
}

// ---- Weight-tuning bases (MLX) ----

/**
 * MLX bases for local weight tuning. The reviewed Qwen3 4B and Qwen3 1.7B
 * bases (lib/tool-artifacts.mjs, pinned revisions and file hashes) are
 * verified; the others are placeholders with unknown revisions and memory
 * needs, never offered or downloaded. The 1.7B's files and license were
 * checked at its source; it has not yet been run on a Mac. peakGB is the
 * base's estimated training peak with its smallest settings
 * (minimumPeakBytes in lib/tuning-tiers.mjs: about 4.1 GB for the 4B, 2.7 GB
 * for the 1.7B); a Mac is offered the base when its idle tuning budget holds
 * that peak (lib/mac-capability.mjs). An estimate until measured.
 */
export const tuningBases = Object.freeze([
  Object.freeze({id:trainingModel.repository, revision:trainingModel.revision, paramsB:4, license:trainingModel.license,
    verified:true, verifiedOn:'2026-10-31', peakGB:minimumPeakBytes(TUNING_BASE) / 2 ** 30}),
  Object.freeze({id:smallTrainingModel.repository, revision:smallTrainingModel.revision, paramsB:1.7, license:smallTrainingModel.license,
    verified:true, verifiedOn:'2026-12-12', peakGB:minimumPeakBytes(SMALL_TUNING_BASE) / 2 ** 30}),
  Object.freeze({id:'mlx-community/Qwen3-8B-4bit', revision:null, paramsB:8, license:null,
    verified:false, placeholder:true, verifiedOn:null, peakGB:null}),
  Object.freeze({id:'mlx-community/Qwen3-14B-4bit', revision:null, paramsB:14, license:null,
    verified:false, placeholder:true, verifiedOn:null, peakGB:null}),
]);

export function isVerifiedTuningBase(base) {
  return Boolean(base) && base.verified === true && base.placeholder !== true && typeof base.id === 'string' &&
    typeof base.revision === 'string' && HEX40.test(base.revision) && positive(base.paramsB) &&
    typeof base.license === 'string' && base.license.length > 0 && positive(base.peakGB);
}

/** The reviewed base the app tunes today. */
export const reviewedTuningBase = tuningBases.find(base => base.id === trainingModel.repository && base.revision === trainingModel.revision);

/**
 * The separate sales-conversation recipe's own gate (lib/sales-conversation.mjs).
 * It runs its own training settings, unchanged by this rule.
 */
export const WEIGHT_TUNING_HARDWARE = Object.freeze({memoryGB:24, availableGB:8, diskGB:8});

/** Verified tuning bases whose estimated training peak this Mac's chip and memory allow. */
export function tuningBasesFor(machine, bases = tuningBases) {
  if (!isAppleSilicon(machine)) return [];
  return (Array.isArray(bases) ? bases : []).filter(base => isVerifiedTuningBase(base) && canTune(base.peakGB, machine));
}

// Memory tiers and the verification gate for catalog models.
//
// This is the single source of truth for which model sizes each Mac memory
// tier is offered, for chat and, separately, for weight tuning. Pure data and
// pure functions: no probes, no downloads, no inference.
//
// Larger candidates (for 32 GB and larger Macs) are listed as placeholders in
// lib/model-catalog.mjs and lib/model-tiers.mjs (tuning bases). A placeholder is
// never installed, recommended, picked as a starter or downloaded until it is
// promoted after verification on a real Mac: see
// docs/bigger-models-verification.md. Every check here fails closed.

import {trainingModel} from './tool-artifacts.mjs';

/**
 * Memory tiers, smallest first. A Mac belongs to the largest tier whose
 * minMemoryGB it meets (18 GB is a 16 GB Mac, 36 GB a 32 GB Mac, 96 and 128 GB
 * are 64 GB+ Macs).
 *  chat.maxParamsB   largest model size class (billions of parameters, total
 *                    for mixture-of-experts) offered for chat on this tier.
 *  chat.maxBudgetGB  largest catalog memoryBudgetGB offered first (starter pick
 *                    and the bigger-Mac preference).
 *  tune.maxParamsB   largest base offered for local weight tuning; 0 = none.
 * The 8–24 GB rows match what the app offers today (4B chat, 4B tuning from
 * 24 GB). The 32 GB+ rows are planning limits for the unverified bigger
 * candidates; confirm them on a Mac before promoting any candidate.
 */
export const MEMORY_TIERS = Object.freeze([
  {id:'8gb', label:'8 GB Macs', minMemoryGB:0, chat:{maxParamsB:4, maxBudgetGB:6}, tune:{maxParamsB:0}},
  {id:'16gb', label:'16–18 GB Macs', minMemoryGB:16, chat:{maxParamsB:4, maxBudgetGB:10}, tune:{maxParamsB:0}},
  {id:'24gb', label:'24 GB Macs', minMemoryGB:24, chat:{maxParamsB:4, maxBudgetGB:14}, tune:{maxParamsB:4}},
  {id:'32gb', label:'32–36 GB Macs', minMemoryGB:32, chat:{maxParamsB:14, maxBudgetGB:18}, tune:{maxParamsB:8}},
  {id:'48gb', label:'48 GB Macs', minMemoryGB:48, chat:{maxParamsB:14, maxBudgetGB:28}, tune:{maxParamsB:14}},
  {id:'64gb-plus', label:'64 GB and larger Macs', minMemoryGB:64, chat:{maxParamsB:32, maxBudgetGB:40}, tune:{maxParamsB:14}},
].map(tier => Object.freeze({...tier, chat:Object.freeze(tier.chat), tune:Object.freeze(tier.tune)})));

const finite = value => typeof value === 'number' && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;

export function memoryTier(memoryGB) {
  const memory = finite(memoryGB) ? memoryGB : 0;
  return [...MEMORY_TIERS].reverse().find(tier => memory >= tier.minMemoryGB);
}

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

/** Whether this Mac's tier offers a model of this size for chat. Unverified entries never are. */
export function offeredForChat(model, machine) {
  if (!isVerifiedEntry(model)) return false;
  return model.paramsB <= memoryTier(machine?.memoryGB).chat.maxParamsB;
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
 * MLX bases for local weight tuning. Only the reviewed Qwen3-4B base
 * (lib/tool-artifacts.mjs, pinned revision and file hashes) is verified; the
 * others are placeholders with unknown revisions and hardware needs, never
 * offered or downloaded. hardware is the app's gate for tuning on that base.
 */
export const tuningBases = Object.freeze([
  Object.freeze({id:trainingModel.repository, revision:trainingModel.revision, paramsB:4, license:trainingModel.license,
    verified:true, verifiedOn:'2026-10-31', hardware:Object.freeze({memoryGB:24, availableGB:8, diskGB:8})}),
  Object.freeze({id:'mlx-community/Qwen3-8B-4bit', revision:null, paramsB:8, license:null,
    verified:false, placeholder:true, verifiedOn:null, hardware:null}),
  Object.freeze({id:'mlx-community/Qwen3-14B-4bit', revision:null, paramsB:14, license:null,
    verified:false, placeholder:true, verifiedOn:null, hardware:null}),
]);

export function isVerifiedTuningBase(base) {
  return Boolean(base) && base.verified === true && base.placeholder !== true && typeof base.id === 'string' &&
    typeof base.revision === 'string' && HEX40.test(base.revision) && positive(base.paramsB) &&
    typeof base.license === 'string' && base.license.length > 0 &&
    ['memoryGB', 'availableGB', 'diskGB'].every(key => positive(base.hardware?.[key]));
}

/** The reviewed base the app tunes today, and its hardware gate (24 GB, 8 GB available, 8 GB disk). */
export const reviewedTuningBase = tuningBases.find(base => base.id === trainingModel.repository && base.revision === trainingModel.revision);
export const WEIGHT_TUNING_HARDWARE = reviewedTuningBase.hardware;

/** Verified tuning bases this Mac's tier offers and whose hardware gate it meets by total memory. */
export function tuningBasesFor(machine, bases = tuningBases) {
  const tier = memoryTier(machine?.memoryGB);
  if (machine?.platform !== 'darwin' || machine?.arch !== 'arm64') return [];
  return (Array.isArray(bases) ? bases : []).filter(base => isVerifiedTuningBase(base) &&
    base.paramsB <= tier.tune.maxParamsB && machine.memoryGB >= base.hardware.memoryGB);
}

// Plain-words fit labels and the first-launch starter pick for reviewed
// catalog models. Pure functions over declared machine facts: no probes,
// no downloads, no inference. Budgets come from lib/model-catalog.mjs and are
// conservative app estimates, not vendor minima or measured speed.

export const FIT_LABELS = Object.freeze({
  fits: 'Runs well on this Mac',
  tight: 'Will run, but close other apps',
  'too-big': 'Too big for this Mac',
  unsupported: 'Needs a Mac with Apple silicon',
});
// Memory kept free for macOS and open apps before a model counts as running well.
export const COMFORT_HEADROOM_GB = 4;

// Memory tiers for the starter pick. maxBudgetGB caps how large a model each
// tier is offered first, so a 16 GB Mac is not handed a model that only just fits.
// A bigger reviewed model is a data-only addition to the catalog: it is picked
// for the tiers whose cap and comfort headroom it meets.
export const MEMORY_TIERS = Object.freeze([
  Object.freeze({ id: '8gb', label: '8 GB Macs', minMemoryGB: 0, maxBudgetGB: 6 }),
  Object.freeze({ id: '16gb', label: '16–18 GB Macs', minMemoryGB: 16, maxBudgetGB: 10 }),
  Object.freeze({ id: '24-32gb', label: '24–36 GB Macs', minMemoryGB: 24, maxBudgetGB: 18 }),
  Object.freeze({ id: '48gb-plus', label: '48 GB and larger Macs', minMemoryGB: 48, maxBudgetGB: 40 }),
]);

const finite = value => typeof value === 'number' && Number.isFinite(value);
const gb = value => (value >= 10 ? Math.round(value) : Math.round(value * 10) / 10) + ' GB';

export function memoryTier(memoryGB) {
  const memory = finite(memoryGB) ? memoryGB : 0;
  return [...MEMORY_TIERS].reverse().find(tier => memory >= tier.minMemoryGB);
}

/** Display name for a catalog model: its reviewed name, or one made from its id. */
export function modelName(model) {
  if (typeof model?.name === 'string' && model.name.trim()) return model.name.trim();
  const [family = '', size = ''] = String(model?.id ?? '').split(':');
  const words = family.split('-').map(word => word ? word[0].toUpperCase() + word.slice(1) : word).join(' ');
  return (words + (size ? ' ' + size.toUpperCase() : '')).trim() || 'This model';
}

/**
 * How a reviewed catalog model fits a machine.
 * @param model catalog entry ({memoryBudgetGB, minSystemMemoryGB, diskBudgetGB})
 * @param machine {platform, arch, memoryGB, availableMemoryGB?, freeMemoryGB?, freeDiskGB?}
 * @param {{installed?: boolean}} options an installed model needs no download space
 * @returns {{fit: 'fits'|'tight'|'too-big'|'unsupported', label: string, reason: string}}
 */
export function modelFit(model, machine = {}, { installed = false } = {}) {
  const result = (fit, reason) => ({ fit, label: FIT_LABELS[fit], reason });
  if (machine.platform !== 'darwin' || machine.arch !== 'arm64')
    return result('unsupported', 'Local Lab runs models on Apple silicon Macs only.');
  const memory = machine.memoryGB, need = model.minSystemMemoryGB, budget = model.memoryBudgetGB;
  if (!finite(memory)) return result('tight', 'This Mac has not reported its memory yet.');
  if (memory < need) return result('too-big', `Needs a Mac with at least ${gb(need)} of memory; this one has ${gb(memory)}.`);
  const disk = machine.freeDiskGB, diskNeed = installed ? 0.5 : model.diskBudgetGB;
  if (finite(disk) && disk < diskNeed)
    return result('too-big', `Needs ${gb(diskNeed)} free on disk to ${installed ? 'run' : 'download'}; ${gb(disk)} is free.`);
  const available = finite(machine.availableMemoryGB) ? machine.availableMemoryGB : machine.freeMemoryGB;
  if (finite(available) && available < budget)
    return result('tight', `Needs about ${gb(budget)} of free memory; ${gb(available)} is free now.`);
  if (memory < budget + COMFORT_HEADROOM_GB)
    return result('tight', `Uses about ${gb(budget)} of this Mac's ${gb(memory)} memory.`);
  return result('fits', `Uses about ${gb(budget)} of this Mac's ${gb(memory)} memory.`);
}

const FIT_RANK = { fits: 2, tight: 1 };

/**
 * Size preference used by recommendModels: a model that runs well and is
 * within this Mac's tier cap scores its memory budget, so bigger Macs prefer
 * bigger reviewed models. Anything else scores 0.
 */
export function sizePreference(model, fit, machine) {
  const tier = memoryTier(machine?.memoryGB);
  return fit.fit === 'fits' && model.memoryBudgetGB <= tier.maxBudgetGB ? model.memoryBudgetGB : 0;
}

/**
 * The one starter model suggested on first launch: the largest general text
 * model in the reviewed catalog that runs well within this Mac's memory tier,
 * else the largest that will run at all. null when no reviewed model will run.
 * @param installed [{id, digest}] models already on this Mac
 */
export function starterPick(machine = {}, catalog = [], installed = []) {
  const tier = memoryTier(machine.memoryGB);
  const options = catalog.filter(model => model.specialty === 'general' && model.modalities?.includes('text'))
    .map(model => {
      const onMac = installed.some(m => m.id === model.id && String(m.digest ?? '').replace(/^sha256:/, '') === model.digest);
      return { model, installed: onMac, ...modelFit(model, machine, { installed: onMac }) };
    })
    .filter(option => FIT_RANK[option.fit])
    .sort((a, b) => Number(b.model.memoryBudgetGB <= tier.maxBudgetGB) - Number(a.model.memoryBudgetGB <= tier.maxBudgetGB) ||
      FIT_RANK[b.fit] - FIT_RANK[a.fit] || b.model.memoryBudgetGB - a.model.memoryBudgetGB || a.model.id.localeCompare(b.model.id));
  const chosen = options[0];
  if (!chosen) return null;
  const name = modelName(chosen.model);
  return {
    modelId: chosen.model.id, name, tier: tier.id, tierLabel: tier.label,
    fit: chosen.fit, label: chosen.label, reason: chosen.reason, installed: chosen.installed,
    setup: chosen.model.starterSetup === 'chat' ? 'chat' : 'catalog',
    downloadGB: chosen.installed ? 0 : chosen.model.downloadGB,
    headline: `We suggest ${name} for this Mac`,
    why: chosen.fit === 'fits'
      ? `It is the largest reviewed general model that runs well on ${tier.label}. ${chosen.reason}`
      : `It is the reviewed general model this Mac can run. ${chosen.reason}`,
  };
}

/** Every catalog model with its fit on this machine, for the Models page. */
export function catalogFit(machine = {}, catalog = [], installed = []) {
  return catalog.map(model => {
    const onMac = installed.some(m => m.id === model.id && String(m.digest ?? '').replace(/^sha256:/, '') === model.digest);
    return { id: model.id, name: modelName(model), specialty: model.specialty, downloadGB: model.downloadGB,
      memoryBudgetGB: model.memoryBudgetGB, installed: onMac, ...modelFit(model, machine, { installed: onMac }) };
  });
}

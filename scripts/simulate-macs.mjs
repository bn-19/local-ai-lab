#!/usr/bin/env node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simulatedMacs } from '../test/fixtures/simulated-macs.mjs';

const usage = 'Usage: npm run --silent simulate:macs -- [--json]';
const disclaimer = 'Synthetic inputs and current policy decisions only. This does not measure hardware, launch runtimes, download models, or run training. Tuning settings are sized to each Mac’s free memory from an estimate; a short trial run measures the real peak before training.';
const args = process.argv.slice(2);

if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else if (args.length && !(args.length === 1 && args[0] === '--json')) {
  console.error(usage);
  process.exitCode = 2;
} else {
  const cwd = process.cwd();
  const scratch = await mkdtemp(path.join(tmpdir(), 'local-lab-simulate-macs-'));
  let rows;
  try {
    // Production modules try to read companion state relative to the cwd on
    // import. Load them in a fresh directory with no app data or port overrides.
    process.chdir(scratch);
    delete process.env.LOCAL_LAB_DEVELOPMENT_PORT_PROFILE;
    rows = await simulate();
  } finally {
    process.chdir(cwd);
    await rm(scratch, { recursive: true, force: true });
  }

  if (args[0] === '--json') {
    console.log(JSON.stringify({ simulated: true, disclaimer, rows }, null, 2));
  } else {
    console.log(disclaimer);
    const header = ['Fixture', 'Total / available GiB / disk GB', 'Welcome action', 'Catalog fit', 'Code recommendation (Ollama)', 'Weight tuning setup', 'Tuning model', 'Tuning settings (estimate)'];
    const cells = rows.map(({ name, machine, welcome, catalog, codeRecommendation, weightTuning }) => [
      name,
      [machine.memoryGB, machine.availableMemoryGB, machine.freeDiskGB].join(' / '),
      describe(welcome),
      catalog.map(({ id, fit }) => id + ' ' + fit).join(', '),
      codeRecommendation?.modelId ?? 'None',
      weightTuning.action === 'unavailable' ? 'Unavailable' :
        weightTuning.action === 'review-download' ? 'Review MLX setup first' : 'Ready to review examples',
      weightTuning.model ?? '—',
      weightTuning.settings ? `${weightTuning.settings.label} · est. ${weightTuning.settings.estimatedPeakGB} of ${weightTuning.settings.budgetGB} GB` : '—',
    ]);
    const widths = header.map((label, index) => Math.max(label.length, ...cells.map(row => row[index].length)));
    const line = row => row.map((cell, index) => index === row.length - 1 ? cell : cell.padEnd(widths[index])).join('  ');
    console.log(line(header));
    console.log(line(widths.map(width => '-'.repeat(width))));
    for (const row of cells) console.log(line(row));
  }
}

function describe({ action, runtime, modelId, downloadGB }) {
  if (action === 'unavailable') return 'Unavailable';
  if (action === 'ready') return `Ready: ${modelId} (${runtime})`;
  return `Review ${downloadGB.toFixed(2)} GB: ${modelId} (${runtime})`;
}

async function simulate() {
  const { catalog, catalogModel, recommendModels } = await import('../lib/model-catalog.mjs');
  const { catalogFit } = await import('../lib/model-fit.mjs');
  const { chatSetupStatus } = await import('../lib/chat-setup.mjs');
  const { selectTextSetup } = await import('../lib/conversation-model.mjs');
  const { trainingRuntimeSpec } = await import('../lib/managed-python.mjs');
  const { downloadBytes } = await trainingRuntimeSpec();
  const { publicTuningTier } = await import('../lib/tuning-tiers.mjs');

  return Promise.all(simulatedMacs.map(async ({ name, machine, ollama, mlx }) => {
    const models = ollama.modelIds.map(id => {
      const { digest } = catalogModel(id);
      return { id, digest };
    });
    const environment = { machine, runtimes: { ollama: { ready: ollama.ready } }, models };
    const availability = { ...mlx, setupDownloadBytes: mlx.runtimeReady ? 0 : downloadBytes };
    const status = await chatSetupStatus(environment, async () => availability);
    const welcome = status.offer
      ? { action: 'review-download', runtime: status.offer.runtime ?? 'mlx',
        modelId: status.offer.modelId, downloadGB: status.offer.downloadGB }
      : status.ready
        ? { action: 'ready', runtime: status.model.runtime, modelId: status.model.id, downloadGB: 0 }
        : { action: 'unavailable', reason: status.error ?? 'No reviewed chat setup is available.' };

    const fits = catalogFit(machine, catalog, models).map(({ id, fit, label }) => ({ id, fit, label }));
    const { selected } = recommendModels({ request: 'Explain this Python function' }, environment);
    const codeRecommendation = selected
      ? { modelId: selected.id, setupRequired: selected.setupRequired, downloadGB: selected.downloadRequiredGB } : null;
    const tune = selectTextSetup('general', 'Tune a local model with my examples', null, environment, availability);
    // The settings fitted to this Mac's own readings (lib/tuning-tiers.mjs):
    // an estimate, until the worker's trial run measures the real peak.
    const { settings, model } = publicTuningTier(machine);
    const weightTuning = {
      action: tune.error ? 'unavailable' : tune.modelCached && tune.runtimeReady ? 'review-examples' : 'review-download',
      requirements: tune.hardware,
      // The reviewed base this Mac's idle memory can tune: the 4B, or the 1.7B on smaller Macs.
      model: model?.id ?? null,
      // Only settings sized to the memory free now; a busy Mac shows none.
      settings: settings?.forNow ? { label: settings.label, estimatedPeakGB: settings.estimatedPeakGB, budgetGB: settings.budgetGB } : null,
      ...(tune.error ? { reason: tune.error } : {}),
    };
    return { name, machine, runtimes: { ollama, mlx }, welcome, catalog: fits, codeRecommendation, weightTuning };
  }));
}

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isCompleteModelQualificationMeasurement, modelQualificationCacheKey, MODEL_QUALIFICATION_VERSION } from './model-qualification.mjs';

const directory = '.local-lab/model-checks';
let workerHash;
export async function checkIdentity(model, environment, setup) {
  workerHash ??= Promise.all(['lib/model.mjs', 'lib/conversation-model.mjs', 'scripts/email-chat-worker.py'].map(file => readFile(new URL('../' + file, import.meta.url))))
    .then(files => {
      const hash = createHash('sha256');
      for (const file of files) hash.update(file);
      return hash.digest('hex');
    });
  const runtime = model.runtime === 'mlx' ? setup.runtimeIdentity : environment.runtimes.ollama.version;
  if (!runtime) return null;
  return { ...model, harnessId: runtime + '/' + await workerHash };
}

export async function readMeasurement(capability, model) {
  const options = { capability, model };
  const file = path.join(directory, modelQualificationCacheKey(options) + '.json');
  try {
    const result = JSON.parse(await readFile(file, 'utf8'));
    return isCompleteModelQualificationMeasurement(result, options) ? result : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function storeMeasurement(capability, model, measurement) {
  if (!isCompleteModelQualificationMeasurement(measurement, { capability, model }))
    throw Error('The model check did not finish. Run it again to record a score.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, measurement.cacheKey + '.json');
  const temporary = file + '.' + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify(measurement), { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function measuredScore(measurement) {
  return {
    modelId: measurement.identity.modelId, runtime: measurement.identity.runtime,
    passed: measurement.passed, total: measurement.total, completedAt: measurement.completedAt,
    checks: measurement.probes.map(probe => ({ id: probe.id, passed: probe.passed })),
  };
}

// Preserve the compatible default on ties. An earlier chat always retains the
// model its user approved, even when the device later gets stronger evidence.
export function applyMeasuredSelection(baseline, candidates, capability, pinned = false) {
  if (baseline.error) return baseline;
  const sameModel = candidate => candidate.setup.model.id === baseline.model.id && candidate.setup.model.runtime === baseline.model.runtime;
  const preferred = candidates.find(sameModel);
  const ordered = preferred ? [preferred, ...candidates.filter(c => c !== preferred)] : candidates;
  const measured = ordered.filter(c => c.measurement);
  const best = measured.reduce((a, b) => !a || b.measurement.score > a.measurement.score ? b : a, null);
  // Prefer a fully qualified alternative over an untested default. If the
  // default has been measured, compare its score with other measured fits.
  const selected = !pinned && best && (best.measurement.score === 1 || preferred?.measurement) ? best.setup : baseline;
  const changed = selected.model.id !== baseline.model.id || selected.model.runtime !== baseline.model.runtime;
  return { ...selected,
    ...(changed ? { selectionBasis: 'This installed model earned the highest available local check score for this type of request.' } : {}),
    modelCheck: {
      capability, version: MODEL_QUALIFICATION_VERSION, scores: measured.map(c => measuredScore(c.measurement)),
      pending: !candidates.length || candidates.some(c => !c.measurement) || !selected.modelCached,
    },
  };
}

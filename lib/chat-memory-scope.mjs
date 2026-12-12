import { createHash } from 'node:crypto';
import { deriveModels } from './model-records.mjs';

export const chatModelIds = records => deriveModels(records, { artifactsOf: () => [] }).chatModel;
export const chatModelId = (task, ids) => ids?.get(task.id) ?? task.modelId ?? task.formerModel?.id ?? null;

export function memoryKey(task, modelId = chatModelId(task)) {
  const { id, runtime, digest, revision } = task.model;
  const adapter = task.prepared?.binding?.adapter?.files?.['adapters.safetensors']?.sha256 ?? null;
  const identity = [runtime, id, digest || revision || null, adapter];
  if (modelId) identity.push(modelId);
  return (
    'modelMemory:' +
    createHash('sha256')
      .update(JSON.stringify(identity))
      .digest('hex')
  );
}
export const supportsMemory = (task) => !task.personalProfile && Boolean(task.model?.id) && task.model?.runtime !== 'none' && ['general', 'email'].includes(task.recipeKind);

// A boolean from an older build or an imported record is not an approval.
export function crossModelConsent(records) {
  const settings = records?.memory?.settings;
  return settings?.learnAcrossModels === true && /^[a-f0-9-]{36}$/i.test(settings.learnAcrossModelsConsent ?? '')
    ? settings.learnAcrossModelsConsent : null;
}

// Pin the inputs that established authorization until the Project mutation.
export function memorySourceGuard(records, chatIds, extraKeys = []) {
  const keys = ['memory', ...chatIds.map(id => 'task:' + id), ...extraKeys];
  const modelSettings = Object.keys(records).filter(key => key.startsWith('model:') || key.startsWith('modelMemory:')).sort();
  return { modelSettings, values: [...new Set([...keys, ...modelSettings])].map(key => [key, JSON.stringify(records[key]) ?? null]) };
}

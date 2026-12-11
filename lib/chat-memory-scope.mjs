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

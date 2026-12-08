import { readFile, unlink } from 'node:fs/promises';
import { state } from './actors.mjs';
import { trainingModel } from './tool-artifacts.mjs';

export function isStarterModel(model) {
  return model?.runtime === 'mlx' && model.id === trainingModel.repository && model.revision === trainingModel.revision;
}

export function latestChatSetup(records) {
  return Object.entries(records)
    .filter(([key, job]) => key.startsWith('job:') && job.kind === 'chat-setup' && job.payload?.revision === trainingModel.revision)
    .map(([,job]) => job).sort((a,b) => b.createdAt - a.createdAt)[0];
}

export async function chatSetupOffer(environment) {
  const { selectTextSetup } = await import('./conversation-model.mjs');
  const { setupAvailability } = await import('./tool-setup.mjs');
  const setup = selectTextSetup('general','General conversation',null,environment,await setupAvailability());
  if (setup.error || !isStarterModel(setup.model) || (setup.modelCached && setup.runtimeReady)) return null;
  return {modelId:setup.model.id, revision:setup.model.revision, downloadGB:setup.downloadGB};
}

export async function queueChatSetup(enqueue) {
  const existing = latestChatSetup(await state());
  if (existing && ['queued','running'].includes(existing.status)) return existing;
  return enqueue('chat-setup', null, {revision:trainingModel.revision});
}

export async function startInstallChatSetup(enqueue) {
  const marker = '.local-lab/installer/prepare-chat';
  let revision;
  try { revision = await readFile(marker, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  // This one-shot receipt belongs to the new installation's first workspace.
  // An interrupted startup must never re-enqueue a completed or cancelled job.
  if (revision === trainingModel.revision && !latestChatSetup(await state())) await queueChatSetup(enqueue);
  await unlink(marker);
}

export async function prepareChatModel(job, signal, progress) {
  const { localTextSetup } = await import('./conversation-model.mjs');
  const { prepareTraining } = await import('./tool-setup.mjs');
  if (job.payload.revision !== trainingModel.revision) throw Error('Review the updated chat model before downloading.');
  const model = {id:trainingModel.repository,revision:trainingModel.revision,runtime:'mlx'};
  const setup = await localTextSetup('general', null, model);
  if (setup.error) throw Error(setup.error);
  await prepareTraining(signal, progress, {jobId:job.id});
  return {modelId:model.id,revision:model.revision};
}

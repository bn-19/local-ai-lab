import { readFile, unlink } from 'node:fs/promises';
import { state } from './actors.mjs';
import { catalogModel } from './model-catalog.mjs';
import { modelName } from './model-fit.mjs';
import { modelBytes, reviewedManifest } from './model-download.mjs';
import { trainingModel } from './tool-artifacts.mjs';

export function isStarterModel(model) {
  return model?.runtime === 'mlx' && model.id === trainingModel.repository && model.revision === trainingModel.revision;
}

export function latestChatSetup(records) {
  return Object.entries(records)
    .filter(([key, job]) => key.startsWith('job:') && job.kind === 'chat-setup' && job.payload?.revision === trainingModel.revision)
    .map(([,job]) => job).sort((a,b) => b.createdAt - a.createdAt)[0];
}

// The reviewed chat model's state for the welcome: an offer to download it,
// whether it is ready, or the real reason it cannot be set up on this Mac.
export async function chatSetupStatus(environment, readAvailability) {
  const { selectTextSetup } = await import('./conversation-model.mjs');
  const read = readAvailability ?? (await import('./tool-setup.mjs')).setupAvailability;
  const setup = selectTextSetup('general','General conversation',null,environment,await read());
  if (setup.error) return {offer:null, ready:false, error:setup.error};
  if (setup.modelCached && setup.runtimeReady) return {offer:null, ready:true, error:null, model:setup.model};
  if (setup.model.runtime === 'ollama' && setup.runtimeReady) {
    const candidate = catalogModel(setup.model.id);
    if (candidate.digest !== setup.model.digest)
      return {offer:null, ready:false, error:'The selected chat model changed. Check setup again.'};
    const byteLimit = modelBytes(reviewedManifest(candidate));
    return {offer: { runtime:'ollama', modelId:candidate.id, name:modelName(candidate), digest:candidate.digest,
      byteLimit, downloadGB:byteLimit / 1e9 }, ready:false, error:null};
  }
  if (!isStarterModel(setup.model)) return {offer:null, ready:false, error:null};
  return {offer:{modelId:setup.model.id, revision:setup.model.revision, downloadGB:setup.downloadGB}, ready:false, error:null};
}

export async function chatSetupOffer(environment) {
  return (await chatSetupStatus(environment)).offer;
}

export async function queueChatSetup(enqueue) {
  const existing = latestChatSetup(await state());
  if (existing && ['queued','running'].includes(existing.status)) return existing;
  return enqueue('chat-setup', null, {revision:trainingModel.revision});
}

// Only a matching explicit request creates an approval and Device job.
export async function approveChatSetup(input, offer, enqueue, enqueueWelcomeInstall) {
  const changed = () => Error('Chat model availability changed. Check the current setup.');
  if (!offer || !input || typeof input !== 'object' || Array.isArray(input)) throw changed();
  if (offer.runtime !== 'ollama') {
    if (Object.keys(input).length !== 1 || !offer.revision || input.revision !== offer.revision) throw changed();
    return queueChatSetup(enqueue);
  }
  const keys = ['runtime', 'modelId', 'digest', 'byteLimit'];
  const { retryJobId } = input;
  if (!keys.every(key => input[key] === offer[key]) ||
      Object.keys(input).some(key => key !== 'retryJobId' && !keys.includes(key)) ||
      (retryJobId !== undefined && (typeof retryJobId !== 'string' || !/^[a-f0-9-]{36}$/.test(retryJobId))))
    throw changed();
  return enqueueWelcomeInstall(offer, retryJobId);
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

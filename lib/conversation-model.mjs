import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { health } from './health.mjs';
import { mlxChatFit } from './mlx-chat-fit.mjs';
import { recommendModels, textCapability } from './model-catalog.mjs';
import { generate } from './model.mjs';
import { recordUsage, ollamaUsage, mlxUsage } from './usage-meter.mjs';
import { generationBudget, requestsWeightTuning } from './task-plan.mjs';
import { applyMeasuredSelection, checkIdentity, readMeasurement } from './model-check-results.mjs';
import { setupAvailability, prepareTraining } from './tool-setup.mjs';
import { trainingModel, mlxBaseFor, reviewedBase, bindToolArtifacts, verifyToolArtifacts } from './tool-artifacts.mjs';
import {
  managedRuntimeStatus,
  trainingPython,
  localPythonCommand,
  isolatedPythonEnv,
} from './managed-python.mjs';
import { runLocalProcess } from './local-process.mjs';
import { minimumRequirements, tuningTier } from './tuning-tiers.mjs';
import { workerReplyStream } from './reply-stream.mjs';

export async function localTextSetup(kind, request, boundModel, { weightTuning = Boolean(request && requestsWeightTuning(request)) } = {}) {
  const [environment, setup] = await Promise.all([health(), setupAvailability()]);
  const baseline = selectTextSetup(kind, request, boundModel, environment, setup, { weightTuning });
  if (kind !== 'general' || !request || baseline.error || weightTuning) return baseline;
  const capability = textCapability(request) === 'code' ? 'code' : 'general-text';
  const candidates = await installedCheckCandidates(capability, environment, setup);
  return applyMeasuredSelection(baseline, candidates, capability, Boolean(boundModel));
}

export async function installedCheckCandidates(capability, environment, setup) {
  if (!environment) [environment, setup] = await Promise.all([health(), setupAvailability()]);
  const request = capability === 'code' ? 'Explain this code' : 'General conversation';
  const possible = [
    { id: trainingModel.repository, revision: trainingModel.revision, runtime: 'mlx' },
    ...environment.models.map(model => ({ id: model.id, digest: model.digest?.replace(/^sha256:/, ''), runtime: 'ollama' })),
  ];
  const candidates = possible.map(bound => selectTextSetup('general', request, bound, environment, setup))
    .filter(candidate => !candidate.error && candidate.modelCached && candidate.runtimeReady);
  return (await Promise.all(candidates.map(async candidate => {
    const identity = await checkIdentity(candidate.model, environment, setup);
    if (!identity) return null;
    return { setup: candidate, identity, measurement: await readMeasurement(capability, identity) };
  }))).filter(Boolean);
}

export function selectTextSetup(kind, request, boundModel, environment, setup,
    { weightTuning = typeof request === 'string' && requestsWeightTuning(request) } = {}) {
  const { machine } = environment;
  const planned = typeof request === 'string';
  const inputKind = kind === 'research' ? 'document' : planned && kind === 'general' ? textCapability(request) : 'text';
  const ranked = recommendModels({
    request: (request || 'Local ' + kind + ' conversation').trim().padEnd(3, '.').slice(0, 4000),
    inputKind, preferences: { allowDownload: planned },
  }, environment);
  const tuningChat = (!boundModel || boundModel.runtime === 'mlx') && kind === 'general' && weightTuning;
  // A chat saved with an MLX model keeps it. A new chat that asks for tuning
  // gets the strongest reviewed base this Mac's idle memory can tune
  // (lib/tuning-tiers.mjs); every other chat uses the 4B.
  const boundBase = boundModel?.runtime === 'mlx' ? mlxBaseFor(boundModel) : null;
  const idleTier = tuningChat && !boundBase ? tuningTier(machine) : null;
  const base = boundBase ?? (idleTier?.base ? mlxBaseFor({ repository: idleTier.base.id, revision: idleTier.base.revision }) : null) ?? trainingModel;
  const small = base !== trainingModel;
  const modelCached = small ? Boolean(setup.smallModelCached) : setup.modelCached;
  const fit = mlxChatFit(machine, setup, base);
  const mlxError = fit.error;
  const mlx = {
    error: mlxError,
    model: { id: base.repository, revision: base.revision, runtime: 'mlx', context: 8192 },
    modelCached, runtimeReady: setup.runtimeReady,
    downloadGB: (modelCached ? 0 : base.downloadGB) + (setup.runtimeReady ? 0 : setup.setupDownloadBytes / 1e9),
    selectionBasis: 'A 4-bit instruction model for open-ended conversation on Apple Silicon.',
    hardware: fit.hardware,
  };
  if (boundModel?.runtime === 'mlx' && !boundBase)
    return { ...mlx, error: 'The exact model saved for this conversation is unavailable.' };
  if (tuningChat) {
    // What this Mac needs is derived from its own readings
    // (lib/tuning-tiers.mjs); a Mac that can't tune is shown the least
    // memory the smallest settings would need.
    const tier = idleTier ?? tuningTier(machine, { base: mlx.model });
    const needs = tier.requirements ?? minimumRequirements();
    const hardware = { memoryGB: needs.memoryGB, availableGB: needs.availableMemoryGB, diskGB: needs.freeDiskGB };
    const error = mlxError || tier.reason;
    const tuning = { tier: tier.tier, summary: tier.summary };
    const which = small ? 'The smaller reviewed 4-bit MLX model (Qwen3 1.7B), sized for this Mac’s memory,' : 'The reviewed 4-bit MLX model';
    return { ...mlx, error, hardware, tuning,
      selectionBasis: which + ' supports a locally trained adapter for your examples.' + (tier.tier === 'none' ? '' : ' ' + tier.summary) };
  }
  if (boundModel?.runtime === 'mlx') return mlx;
  const candidates = environment.runtimes.ollama.ready ? ranked.candidates.filter(c => c.compatible) : [];
  const cached = candidates.find(c => c.installed);
  let chosen;
  if (boundModel) {
    chosen = candidates.find(c => c.id === boundModel.id && c.digest === boundModel.digest?.replace(/^sha256:/, ''));
    if (!chosen) return { ...mlx, error: 'The model saved for this conversation is unavailable on this Mac.' };
  } else if (planned && inputKind === 'code' && candidates[0]?.specialty === 'code') {
    if (!mlxError && setup.runtimeReady && setup.modelCached)
      return { ...mlx, selectionBasis: 'The installed 4-bit model supports code and conversation. It fits this Mac and can be reused immediately.' };
    chosen = cached || candidates[0];
  } else if (mlxError || !setup.runtimeReady || !setup.modelCached) {
    chosen = cached || (mlxError ? candidates[0] : null);
  }
  if (!chosen) return mlx;
  return {
    model: { id: chosen.id, digest: chosen.digest, context: chosen.context, runtime: 'ollama' },
    modelCached: chosen.installed, runtimeReady: true, downloadGB: chosen.downloadRequiredGB,
    selectionBasis: chosen.reason,
    hardware: { memoryGB: chosen.minSystemMemoryGB, availableGB: chosen.memoryBudgetGB, diskGB: chosen.installed ? 0.5 : chosen.diskBudgetGB },
  };
}

const worker = 'scripts/email-chat-worker.py';
export const workerId = async () =>
  createHash('sha256')
    .update(await readFile(worker))
    .digest('hex');
export async function textModelBinding(job, task, signal, progress, { version, recipeId, label }) {
  let prepared = task.prepared;
  let binding = prepared?.binding;
  if (task.model.runtime === 'ollama') {
    if ((!prepared || task.status === 'failed' || job.payload.allowSetup) && (task.taskPlan || task.reviewRestoredModel)) {
      const { models, verifyModel } = await import('./model.mjs');
      const installed = (await models()).find(candidate => candidate.id === task.model.id);
      if (!installed) {
        if (!job.payload.allowSetup) throw Error('Review and approve the model download before starting.');
        const { catalogModel } = await import('./model-catalog.mjs');
        const { reviewedManifest, modelBytes, installBlobs } = await import('./model-download.mjs');
        const { state, save } = await import('./actors.mjs');
        const candidate = catalogModel(task.model.id);
        if (candidate.digest !== task.model.digest) throw Error('Review the current model setup before downloading.');
        const manifest = reviewedManifest(candidate);
        // The submitted setup approval covers one bounded transfer. A retried
        // Device attempt keeps its debit; a newly approved turn gets a new allowance.
        const approval = { recommendationId: job.id, model: candidate.id,
          digest: candidate.digest, byteLimit: modelBytes(manifest) };
        const key = 'downloadDebit:' + job.id;
        await installBlobs({ approval, manifest, debited: (await state())[key] ?? 0,
          debit: bytes => save(key, bytes), signal: AbortSignal.any([signal, AbortSignal.timeout(20*60*1000)]),
          progress: async ({ stage, progress: bytes }) => {
            const size = bytes.total ? ` · ${Math.round(bytes.completed / 1e6)} of ${Math.round(bytes.total / 1e6)} MB` : '';
            await progress(`Preparing ${task.model.id} · ${stage}${size}`);
          } });
      }
      await verifyModel(task.model);
    }
    return { prepared, binding };
  }
  if (job.payload.allowSetup)
    await prepareTraining(signal, progress, { jobId: job.id, base: reviewedBase({ repository: task.model.id, revision: task.model.revision }) });
  const runtime = await managedRuntimeStatus();
  if (!runtime.ready)
    throw Error('The local ' + label + ' model runtime is unavailable. Review setup and retry.');
  const identity = await workerId();
  if (binding) {
    if (binding.adapter && job.payload.mode === 'restore-base') {
      binding = await bindToolArtifacts({selected:'baseline',model:binding.base}, binding.harness);
    }
    await verifyToolArtifacts(binding);
    if (
      binding.harness.runtimeIdentity !== runtime.spec.id ||
      binding.harness.workerIdentity !== identity
    ) {
      if (binding.adapter && job.payload.mode !== 'restore-base')
        throw Error('The local runtime changed. Choose Use original model and retest this adapter.');
      prepared = null;
    }
  }
  if (!prepared) {
    await progress('Verifying the local ' + label + ' model');
    binding = await bindToolArtifacts(
      { selected: 'baseline', model: { repository: task.model.id, revision: task.model.revision } },
      { version, recipeId, runtimeIdentity: runtime.spec.id, workerIdentity: identity },
    );
  }
  return { prepared, binding };
}
// Runs the MLX worker once and returns what it wrote to output.json. A
// plain-text reply (messages and onText) runs through the streaming wrapper,
// which runs the same worker and prints the reply as it is written; onText
// gets the text so far. Structured replies run the worker alone and never
// stream. Either way the result is the worker's own output.json.
const streamingWorker = 'scripts/mlx-reply-stream.py';
export async function runChatWorker(python, run, { signal, jobId, messages, onText,
  command = localPythonCommand, launch = runLocalProcess } = {}) {
  const stream = messages && typeof onText === 'function' ? workerReplyStream(onText) : null;
  const execution = command(python, ['-I', stream ? streamingWorker : worker, run]);
  await launch(execution.command, execution.args, {
    signal,
    timeout: 120000,
    env: isolatedPythonEnv({ HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' }),
    marker: { path: '.local-lab/training-runtime-active.json', jobId },
    ...(stream ? { onStdoutLine: stream.line } : {}),
  });
  const result = JSON.parse(await readFile(path.join(run, 'output.json'), 'utf8'));
  stream?.finish(result.raw);
  return result;
}
// onText (optional) previews a plain-text reply while it streams, from Ollama
// or the MLX worker. Structured (JSON) replies never stream.
export async function generateText(job, model, binding, brief, signal, instructions, format, outputTokens, messages, onText) {
  signal.throwIfAborted();
  // The text sent to the model; its length also feeds the labelled token estimate.
  const sent = messages ? JSON.stringify(messages) : instructions + JSON.stringify(brief);
  const inputBytes = Buffer.byteLength(sent);
  const budget = outputTokens ? generationBudget(model, inputBytes, outputTokens) : undefined;
  if (model.runtime === 'ollama') {
    // Conservative UTF-8 budget including JSON escaping and the response allowance.
    if (inputBytes > model.context - (budget ? budget.outputTokens + 128 : 700))
      throw Error('This conversation is full. Start a new conversation.');
    const stream = messages && onText ? { onText } : undefined;
    let result = await generate(instructions, brief, format, signal, model, budget, messages, stream);
    recordUsage(job?.id, ollamaUsage(result, sent));
    // Short answers can still take the local model more than the first generation allowance.
    if (messages && result.finishReason === 'length' && budget?.outputTokens < 1536) {
      const expanded = Math.min(1536, model.context - inputBytes - 128);
      if (expanded > budget.outputTokens) {
        const retry = generationBudget(model, inputBytes, expanded);
        result = await generate(instructions, brief, format, signal, model, retry, messages, stream);
        recordUsage(job?.id, ollamaUsage(result, sent));
      }
    }
    if (result.finishReason !== 'stop') throw Error('The local model did not finish its response (' + (result.finishReason ?? 'unknown reason') + ').');
    return { value: result.value, elapsedMs: result.elapsedMs };
  }
  const reports = path.resolve('.local-lab/reports');
  await mkdir(reports, { recursive: true, mode: 0o700 });
  const run = await mkdtemp(path.join(reports, job.id + '-'));
  try {
    await writeFile(
      path.join(run, 'input.json'),
      JSON.stringify({ model: path.resolve(binding.base.path), adapter: binding.adapter ? path.resolve(binding.adapter.path) : null,
        system: instructions, brief, budget, messages }),
      { mode: 0o600 },
    );
    const result = await runChatWorker(await trainingPython({ allowLegacy: false }), run,
      { signal, jobId: job.id, messages, onText });
    recordUsage(job?.id, mlxUsage(result, sent));
    if (binding.adapter && result.adapterSHA256 !== binding.adapter.files['adapters.safetensors'].sha256)
      throw Error('The local model did not load the saved task adapter.');
    if (!result.complete)
      throw Error('The local model ran out of room before finishing the response.');
    // Free-form replies include source code, prose and values. Structured
    // planner and tool calls still require valid JSON below.
    if (messages) return { value: result.raw, elapsedMs: result.elapsedMs };
    let value;
    try {
      value = JSON.parse(result.raw);
    } catch {
      throw Error('The model returned an unreadable response. Retry the request.');
    }
    return { value, elapsedMs: result.elapsedMs };
  } catch (error) {
    if (error.message.includes('thread exceeds the local context window'))
      throw Object.assign(Error('The message is too large for the local context window. Shorten the message and retry.'), { code: 'MODEL_CONTEXT_OVERFLOW' });
    throw error;
  } finally {
    await rm(run, { recursive: true, force: true });
  }
}

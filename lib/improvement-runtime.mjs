// Background improvement bound to the live actors, storage and training
// (redesign phase 6). The rules are in lib/model-improvement.mjs; this file
// only supplies the real dependencies, so tests can run the rules with
// stand-ins. Nothing here sends examples anywhere: they are written only to
// the run's own folder under .local-lab/finetune.
import path from 'node:path';
import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import { JUDGE_MAX_TOKENS, JUDGE_OUTPUT_CHARS } from './improvement-judge.mjs';
import {
  improvementGate, improvementStatus, processReleases, runModelImprovement, settingsOf, publicImprovementSettings, scheduledImprovementAllowed,
  useVersion, recordKey, saveImprovementSettings, answerOffer, learningChatIds,
} from './model-improvement.mjs';
import { crossModelConsent } from './chat-memory-scope.mjs';
import { deriveModels } from './model-records.mjs';
import { checkedPreferenceChange, preferencesGate, runLearnedPreferences, withPreferences } from './learned-preferences.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (message, status = 400) => Object.assign(Error(message), { status });
const actors = () => import('./actors.mjs');

const derive = records => deriveModels(records, { artifactsOf: () => [] });
async function derived(records) { return derive(records); }
async function findModel(records, id) {
  if (!uuid.test(String(id))) throw fail('Model not found.', 404);
  const model = (await derived(records)).byId.get(id);
  if (!model || model.status === 'deleted') throw fail('Model not found.', 404);
  return model;
}
/** The storage artifact of any run's folder (.local-lab/finetune/<jobId>). */
export async function runArtifactId(jobId) {
  const { recordArtifacts } = await import('./personal-storage.mjs');
  return recordArtifacts('trainingRun:' + jobId, { id: jobId, kind: 'adapter-run' })[0]?.artifactId ?? null;
}
async function deviceSnapshot() {
  const { device } = await actors();
  try { return JSON.parse(await device.read()); } catch { return null; }
}
async function machine() {
  const { machineFacts } = await import('./health.mjs');
  return machineFacts();
}
async function memoryPolicy() {
  const { accountMemoryPolicy } = await import('./personal-accounts.mjs');
  try { return accountMemoryPolicy(); } catch { return { personal: false, allowed: false }; }
}
const change = async (id, value) => {
  const { project } = await actors();
  return JSON.parse(await project.improvementChange(id, JSON.stringify(value)));
};

// Improve now and the scheduler pass queue runs through this one lock, so a
// model never gets two runs queued (each checks for a waiting run inside it).
let queueing = Promise.resolve();
export function improvementLock(operation) {
  const result = queueing.then(operation);
  queueing = result.catch(() => {});
  return result;
}

/**
 * Model ids that learn from this chat (derived model records): its own model
 * and, with "Learn across models" on, every chat model for the same kind of
 * task (lib/model-improvement.mjs learningChatIds).
 */
export function modelIdsForChat(records, chatId) {
  return derive(records).models.filter(model => model.kind === 'chat' && learningChatIds(records, model).includes(chatId)).map(model => model.id);
}
/**
 * Stop waiting or running improvement runs of the models that learn from a chat:
 * the chat is being deleted, or one of its replies stopped being an example.
 * The run also checks its examples again before it keeps anything.
 */
export async function stopImprovementForChat(chatId, reason, { wait = true } = {}) {
  const { state } = await actors();
  const ids = new Set(modelIdsForChat(await state(), chatId));
  if (!ids.size) return 0;
  const { stopBackgroundJobs } = await import('./jobs.mjs');
  const match = job => job.kind === 'model-improve' && ids.has(job.payload?.modelRecordId);
  if (wait) return stopBackgroundJobs(match, reason);
  return stopBackgroundJobs(match, reason, { timeoutMs: 0 }).catch(() => 0);
}

// ── The local judge ─────────────────────────────────────────────────────────
export const JUDGE_WORKER = 'scripts/improvement-judge-worker.py';
export const MAX_JUDGE_PROMPTS = 200;
const noReservation = () => Object.assign(Error('The local judge runs only inside the improvement job’s Device reservation.'), { code: 'NO_DEVICE_RESERVATION' });
/**
 * Run the judge prompts with the original MLX base model (no adapter),
 * already installed for training, so nothing is downloaded. It is not
 * independent of the two versions: the candidate is tuned from it, and when
 * the current version is the original weights the judge is that same model
 * comparing its own replies, so it may lean towards the current version. It runs only inside the improvement job's own Device
 * reservation: the process is registered with that reservation by
 * runLocalProcess, and a call outside one is refused. Prompts and outputs are
 * written only to this run's folder. Outputs are returned as text for strict
 * parsing in lib/improvement-judge.mjs; nothing in them is executed.
 * deps (tests): reserved(), verifyBase(base), command(runDir), runProcess(command, args, options), root.
 */
export async function runLocalJudge(job, base, prompts, { signal, progress = async () => {}, checkSources, guardLaunch = work => work() } = {}, deps = {}) {
  const reserved = deps.reserved ?? (await import('./device-processes.mjs')).deviceReservationActive;
  if (!reserved()) throw noReservation();
  if (!Array.isArray(prompts) || !prompts.length || prompts.length > MAX_JUDGE_PROMPTS) throw Error('The local judge needs 1 to ' + MAX_JUDGE_PROMPTS + ' prompts.');
  if (!/^[\w-]{1,80}$/.test(String(job?.id))) throw Error('Invalid improvement job.');
  if (typeof base?.path !== 'string' || !base.path || typeof base.fingerprint !== 'string') throw Error('The original model for the judge cannot be verified.');
  // The judge reads only the original base weights: check they are the ones the model was made from.
  const verifyBase = deps.verifyBase ?? (async expected => {
    const { verifyTrainingBase } = await import('./tool-artifacts.mjs');
    if ((await verifyTrainingBase()).fingerprint !== expected.fingerprint) throw Error('The original model changed on this Mac.');
  });
  await verifyBase(base);
  signal?.throwIfAborted();
  const run = path.resolve(deps.root ?? '.local-lab/finetune', String(job.id), 'judge');
  await mkdir(run, { recursive: true, mode: 0o700 });
  const model = path.resolve(base.path);
  const command = deps.command ?? (async directory => {
    const { trainingPython, localPythonCommand } = await import('./managed-python.mjs');
    return localPythonCommand(await trainingPython({ allowLegacy: false }), ['-I', JUDGE_WORKER, directory]);
  });
  const execution = await command(run);
  const runProcess = deps.runProcess ?? (await import('./local-process.mjs')).runLocalProcess;
  const { isolatedPythonEnv } = await import('./managed-python.mjs');
  const input = path.join(run, 'input.json');
  let pending = Promise.resolve();
  await runProcess(execution.command, execution.args, {
    signal, timeout: Math.min(20 * 60 * 1000, 2 * 60 * 1000 + prompts.length * 20 * 1000),
    // Publish inputs only after the Device's intent. The workspace lock
    // orders consent mutations against this write and the synchronous spawn.
    guardLaunch: start => guardLaunch(async () => {
      await checkSources?.();
      signal?.throwIfAborted();
      await writeFile(input, JSON.stringify({ model, maxTokens: JUDGE_MAX_TOKENS,
        prompts: prompts.map(({ id, messages }) => ({ id, messages })) }), { mode: 0o600 });
      try {
        await checkSources?.();
        return start();
      } catch (error) {
        await unlink(input);
        throw error;
      }
    }),
    env: isolatedPythonEnv({ HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' }),
    marker: { path: '.local-lab/training-runtime-active.json', jobId: job.id },
    onOutput(chunk) {
      const step = String(chunk).match(/Judging (\d+) of (\d+)/g)?.at(-1);
      if (step) pending = pending.then(() => progress('Comparing replies with a local judge · ' + step.slice(8))).catch(() => {});
    },
  });
  await pending;
  const output = JSON.parse(await readFile(path.join(run, 'output.json'), 'utf8'));
  if (output?.loadedModelPath !== model || output.adapter !== null) throw Error('The local judge did not load the original model.');
  if (!Array.isArray(output.outputs)) throw Error('The local judge returned no outputs.');
  return output.outputs.slice(0, prompts.length).map(item => ({ id: String(item?.id ?? ''),
    raw: typeof item?.raw === 'string' ? item.raw.slice(0, JUDGE_OUTPUT_CHARS + 1) : null }));
}

/** The job: one improvement run inside its Device reservation. */
export async function improvementJob(job, signal, progress) {
  const { state } = await actors();
  const records = await state();
  const model = await findModel(records, job.payload?.modelRecordId);
  const policy = await memoryPolicy();
  if (job.payload?.mode === 'preferences') return preferencesJob(job, signal, progress, { records, model, policy });
  // A scheduled run checks again when it gets the device: the person may have
  // come back, unplugged or paused it while it waited.
  if (job.payload?.trigger !== 'manual') {
    if (!scheduledImprovementAllowed(records, job))
      return { modelId: model.id, skipped: true, reason: 'Background improvement is off or this job predates the current opt-in.' };
    const gate = improvementGate({ records: { ...records, ['job:' + job.id]: undefined }, model, device: null, machine: await machine(), policy });
    if (!gate.ready && !['improving', 'queued'].includes(gate.code)) return { modelId: model.id, skipped: true, reason: gate.text };
  }
  const artifacts = await import('./tool-artifacts.mjs');
  const { chatInstructions } = await import('./general-conversation.mjs');
  const { workspaceJobChange } = await import('./account-workspace.mjs');
  const { conversationMessages } = await import('./task-plan.mjs');
  const { checkWeightTuningResources } = await import('./health.mjs');
  const checkResources = () => checkWeightTuningResources('Improving a model needs 24 GB of memory, 8 GB free memory and 8 GB free disk.');
  return runModelImprovement(job, signal, progress, {
    // Read again after training: account memory turned off mid-run discards it.
    read: state, change, system: chatInstructions, policy, currentPolicy: memoryPolicy,
    verify: async binding => {
      await artifacts.verifyToolArtifacts(binding);
      signal.throwIfAborted();
      await checkResources();
    },
    commit: (promote, abort) => workspaceJobChange(async () => {
      if (job.payload?.trigger !== 'manual' && !scheduledImprovementAllowed(await state(), job)) return { conflict: 'sources' };
      return promote();
    }, abort),
    model: (snapshot, id) => {
      const found = derive(snapshot).byId.get(id);
      return found && found.status !== 'deleted' ? found : null;
    },
    // Checks inside the run, so a failure is recorded and waits before retrying.
    precheck: async () => {
      await checkResources();
      const { setupAvailability } = await import('./tool-setup.mjs');
      const available = await setupAvailability();
      if (!available.modelCached || !available.runtimeReady) throw Error('The local MLX model and runtime must already be installed. Nothing was downloaded.');
      await artifacts.writeTrainingModelRecord();
    },
    train: async (trainingJob, abort, report, { data, system, baselineAdapter, examples, checkSources }) => {
      const asChat = item => ({ ...item, request: conversationMessages(system, { history: [], request: item.request }).at(-1).content });
      const { runFineTune } = await import('./finetune.mjs');
      return runFineTune(trainingJob, abort, report, { recipe: 'model-improvement', system, iterations: 40, requireCriticalGate: true, checkResources, checkSources,
        exampleProvenance: examples.map(({ id, source, chatId, turnId, at }) => ({ id, source, chatId, turnId, at })),
        baselineAdapter, data: { train: data.train.map(asChat), valid: data.valid.map(asChat), final: data.final.map(asChat) } });
    },
    bind: async (result, base) => artifacts.bindToolArtifacts({ ...result, selected: 'adapter' }, base.harness),
    // Held-out replies are compared by the local judge in this reservation.
    judge: (prompts, { signal: abort, progress: report, base, checkSources }) =>
      runLocalJudge(job, base, prompts, { signal: abort, progress: report, checkSources,
        guardLaunch: work => workspaceJobChange(work, abort) }),
    runArtifact: runArtifactId,
  });
}

/**
 * A learned-preferences run (lib/learned-preferences.mjs): one short
 * generation by the model's own local runtime (MLX or Ollama), inside this
 * job's Device reservation. Same opt-in and rechecks as a weights run.
 */
async function preferencesJob(job, signal, progress, { records, model, policy }) {
  const { state } = await actors();
  if (job.payload?.trigger !== 'manual') {
    if (!scheduledImprovementAllowed(records, job))
      return { modelId: model.id, skipped: true, reason: 'Background improvement is off or this job predates the current opt-in.' };
    const gate = preferencesGate({ records: { ...records, ['job:' + job.id]: undefined }, model, device: null, machine: await machine(), policy });
    if (!gate.ready) return { modelId: model.id, skipped: true, reason: gate.text };
  }
  const { generateText } = await import('./conversation-model.mjs');
  const { sizedModel, currentMachine } = await import('./context-window.mjs');
  const { workspaceJobChange } = await import('./account-workspace.mjs');
  const facts = await currentMachine();
  return runLearnedPreferences(job, signal, progress, {
    read: state, change, policy, currentPolicy: memoryPolicy,
    model: (snapshot, id) => {
      const found = derive(snapshot).byId.get(id);
      return found && found.status !== 'deleted' ? found : null;
    },
    generate: async (chat, brief, instructions, format, tokens, abort, checkSources) => {
      const checkLaunch = async () => {
        await checkSources();
        if (job.payload?.trigger !== 'manual' && !scheduledImprovementAllowed(await state(), job))
          throw Error('Background improvement was turned off before learning started.');
        abort.throwIfAborted();
      };
      const model = sizedModel(chat.model, facts);
      const binding = chat.prepared.binding;
      if (model.runtime === 'mlx') {
        await (await import('./tool-artifacts.mjs')).verifyToolArtifacts(binding);
        await checkLaunch();
        // Runtime discovery and the Device launch intent both await work.
        // Order staging and synchronous spawn against workspace mutations.
        const guardLaunch = (stage, start) => workspaceJobChange(async () => {
          await checkLaunch();
          await stage();
          await checkLaunch();
          return start();
        }, abort);
        return generateText(job, model, binding, brief, abort, instructions, format, tokens, undefined, undefined, { guardLaunch });
      }
      const { result } = await workspaceJobChange(async () => {
        await checkLaunch();
        return { result: generateText(job, model, binding, brief, abort, instructions, format, tokens) };
      }, abort);
      return result;
    },
    commit: (apply, abort) => workspaceJobChange(async () => {
      if (job.payload?.trigger !== 'manual' && !scheduledImprovementAllowed(await state(), job)) return { conflict: 'opt-in' };
      return apply();
    }, abort),
  });
}

async function releaseDeps() {
  const { state, save } = await actors();
  const { releaseStorage } = await import('./personal-storage.mjs');
  const { storageContext } = await import('./account-workspace.mjs');
  return { read: state, change, release: async artifactId => releaseStorage({ ...await storageContext(), artifactId, persistReference: save }) };
}

/**
 * One scheduler pass for the current account: free what earlier runs left
 * behind, then queue at most one run where every gate allows it.
 */
export function improvementPassFor(enqueue) {
  return improvementLock(async () => {
    const { state } = await actors();
    let records = await state();
    if (!Object.keys(records).some(key => key.startsWith('task:'))) return null;
    const { models } = await derived(records);
    const deps = await releaseDeps();
    for (const model of models) {
      const record = records[recordKey(model.id)];
      if (record?.release?.items?.some(item => item?.artifactId && !record.release?.done?.[item.artifactId])) {
        try { await processReleases(model.id, deps); } catch (error) { console.error('Improvement storage:', error.message); }
      }
    }
    records = await state();
    if (Object.values(records).some(job => job?.kind === 'model-improve' && ['queued', 'running'].includes(job.status))) return null;
    const consent = settingsOf(records).scheduleConsent;
    if (!consent) return null;
    const facts = await machine(), device = await deviceSnapshot(), policy = await memoryPolicy();
    // Weight tuning first where it can run; otherwise learned preferences.
    for (const model of models) {
      const gate = improvementGate({ records, model, device, machine: facts, policy });
      if (gate.ready) return enqueue('model-improve', null, { modelRecordId: model.id, trigger: 'scheduled', scheduleConsent: consent, crossModelConsent: crossModelConsent(records), examples: gate.examples });
    }
    for (const model of models) {
      const gate = preferencesGate({ records, model, device, machine: facts, policy });
      if (gate.ready) return enqueue('model-improve', null, { modelRecordId: model.id, mode: 'preferences', trigger: 'scheduled', scheduleConsent: consent, crossModelConsent: crossModelConsent(records), examples: gate.packed });
    }
    return null;
  });
}

// ── API ─────────────────────────────────────────────────────────────────────
export async function modelImprovement(id) {
  const { state } = await actors();
  const records = await state();
  const model = await findModel(records, id);
  const input = { records, model, device: await deviceSnapshot(), machine: await machine(), policy: await memoryPolicy() };
  return withPreferences(improvementStatus(input), input);
}
export async function changeModelImprovement(id, input) {
  const preferences = input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 1 ? checkedPreferenceChange(input) : null;
  if (preferences) {
    const { state } = await actors();
    await findModel(await state(), id);
    await change(id, preferences);
    return modelImprovement(id);
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1 || typeof input.paused !== 'boolean')
    throw fail('Choose whether this model improves in the background, or how it uses learned preferences.');
  const { state } = await actors();
  await findModel(await state(), id);
  // Paused first (one update), so no new run is queued, then any run stops.
  await change(id, { action: 'pause', paused: input.paused });
  if (input.paused) {
    const { stopBackgroundJobs } = await import('./jobs.mjs');
    await stopBackgroundJobs(job => job.kind === 'model-improve' && job.payload?.modelRecordId === id, 'Paused.');
  }
  return modelImprovement(id);
}
/** Improve now: queued like any run (lowest priority), without waiting for idle or power. */
export function improveNow(id, enqueue) {
  return improvementLock(async () => {
    const { state } = await actors();
    const records = await state();
    const model = await findModel(records, id);
    // Recover an existing run from this account's ledger before checking
    // whether a new run could start. Either mode can already hold that job.
    const existing = Object.entries(records).find(([key, job]) => key === 'job:' + job?.id &&
      job?.kind === 'model-improve' && job.payload?.modelRecordId === id && ['queued', 'running'].includes(job.status))?.[1];
    if (existing) return { jobId: existing.id, status: await modelImprovement(id) };
    const gate = improvementGate({ records, model, device: await deviceSnapshot(), machine: await machine(), manual: true, policy: await memoryPolicy() });
    if (!gate.ready) {
      // Weights can't be tuned now (runtime, memory or too few examples):
      // learned preferences need only a few replies and run on any Mac.
      const light = ['improving', 'queued', 'busy', 'other-running'].includes(gate.code) ? null
        : preferencesGate({ records, model, device: await deviceSnapshot(), machine: await machine(), manual: true, policy: await memoryPolicy() });
      if (light?.ready) {
        const job = await enqueue('model-improve', null, { modelRecordId: id, mode: 'preferences', trigger: 'manual', crossModelConsent: crossModelConsent(records), examples: light.packed });
        return { jobId: job.id, status: await modelImprovement(id) };
      }
      const shown = gate.code === 'unsupported' && light && light.code !== 'unsupported' ? light : gate;
      throw fail(shown.code === 'collecting' ? shown.text.replace(/^Learning (?:from your feedback|your preferences) · /, 'Not enough examples yet: ') : shown.text, 409);
    }
    const job = await enqueue('model-improve', null, { modelRecordId: id, trigger: 'manual', crossModelConsent: crossModelConsent(records), examples: gate.examples });
    return { jobId: job.id, status: await modelImprovement(id) };
  });
}
export async function useModelVersion(id, number) {
  const { state } = await actors();
  await findModel(await state(), id);
  const { verifyToolArtifacts } = await import('./tool-artifacts.mjs');
  const { stopBackgroundJobs } = await import('./jobs.mjs');
  await useVersion(id, number, { read: state, change, verify: verifyToolArtifacts, stopBackground: stopBackgroundJobs });
  return modelImprovement(id);
}
export async function improvementSettings() {
  const { state } = await actors();
  const records = await state();
  // Earlier versions kept on this Mac (not the current one): their measured adapter size.
  let earlierBytes = 0, earlierVersions = 0;
  for (const [key, value] of Object.entries(records)) {
    if (!key.startsWith('improvement:') || !Array.isArray(value?.versions)) continue;
    for (const version of value.versions) if (version?.status === 'kept' && version.binding && version.number !== value.current) {
      earlierVersions++; earlierBytes += Number.isFinite(version.sizeBytes) ? version.sizeBytes : 0;
    }
  }
  return { ...publicImprovementSettings(settingsOf(records)), power: (await machine()).power?.source || 'unknown', earlierVersions, earlierBytes };
}
export async function changeImprovementSettings(input) {
  const { state, save } = await actors();
  await improvementLock(() => saveImprovementSettings(input, { read: state, save }));
  if (input.scheduleEnabled === false || input.paused === true) {
    const { stopBackgroundJobs } = await import('./jobs.mjs');
    await stopBackgroundJobs(job => job.kind === 'model-improve' && job.payload?.trigger !== 'manual', 'Background improvement was turned off.');
  }
  if (input.includeEdits === false) {
    const { stopBackgroundJobs } = await import('./jobs.mjs');
    // An in-flight weight run may have read eligible edits already.
    await stopBackgroundJobs(job => job.kind === 'model-improve' && job.payload?.mode !== 'preferences', 'Learning from edits was turned off.');
  }
  return improvementSettings();
}
/**
 * Dismiss the suggestion for just this model. Settings owns account consent.
 */
export async function answerImprovementOffer(id, input) {
  const { state } = await actors();
  await findModel(await state(), id);
  await answerOffer(id, input, { change });
  return modelImprovement(id);
}
/** A model just made from a chat, with its short improvement status (offer included). */
export async function withImprovementSummary(model) {
  try {
    const { state } = await actors();
    const records = await state();
    const found = (await derived(records)).byId.get(model?.id);
    const summary = found ? (await improvementSummaries(records, [found]))[found.id] : null;
    return summary ? { ...model, improvement: summary } : model;
  } catch { return model; }
}
/** Short status per model for /api/state (no storage scan). */
export async function improvementSummaries(records, models) {
  const out = {};
  if (!models.some(model => model.kind === 'chat')) return out;
  const [facts, policy, device] = await Promise.all([machine(), memoryPolicy(), deviceSnapshot()]);
  for (const model of models) {
    if (model.kind !== 'chat') continue;
    try {
      const input = { records, model, device, machine: facts, policy };
      const status = withPreferences(improvementStatus(input), input);
      if (!status.supported && !records[recordKey(model.id)]) continue;
      out[model.id] = { state: status.state, label: status.label, current: status.current, newExamples: status.newExamples, notice: status.notice, job: status.job,
        offer: status.offer, offerPath: status.offerPath, progress: status.progress };
    } catch { /* never block /api/state */ }
  }
  return out;
}

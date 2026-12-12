import { createHash } from 'node:crypto';
import { conversationMessages } from './task-plan.mjs';
import { checkFinalDraftExposure, readDraftExposure } from './draft-exposure.mjs';
import { tuningTier } from './tuning-tiers.mjs';
import { chatHasAttachmentHistory, chatMemoryStamp } from './chat-settings.mjs';

export const MIN_EXAMPLES = 6, MAX_EXAMPLES = 12, REQUEST_CHARS = 600, RESPONSE_CHARS = 500;
// Two requests that differ only in case or spacing count as the same example.
export const exampleKey = text => String(text).trim().toLowerCase().replace(/\s+/g, ' ');

function draftExposures(jobs) {
  const exposures = [];
  const incomplete = () => Error('Draft history is incomplete. Use a new chat to keep the final tests separate.');
  for (const draft of jobs) {
    if (draft.draftExposure !== undefined) {
      const exposure = readDraftExposure(draft.draftExposure);
      if (!exposure) throw incomplete();
      exposures.push(exposure);
      continue;
    }
    // A legacy job may have seen more than its saved avoid list.
    const neverStarted = ['queued', 'cancelled'].includes(draft.status) && draft.startedAt == null &&
      !draft.events?.some?.(event => event?.status === 'running');
    if (!neverStarted) throw incomplete();
  }
  return exposures;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function checkedExamples(value, records = {}, taskId = null) {
  if (!Array.isArray(value) || value.length < MIN_EXAMPLES || value.length > MAX_EXAMPLES)
    throw Error('Use 6 to 12 examples. The last two are reserved for testing.');
  const seen = new Set(), usedDrafts = new Set();
  const ownedDraftJobs = Object.entries(records).filter(([key, draft]) =>
    key === 'job:' + draft?.id && draft?.kind === 'draft-examples' && draft.taskId === taskId);
  const draftJobs = new Map(ownedDraftJobs.filter(([, draft]) => draft.status === 'ready'));
  const knownDrafts = [...draftJobs.values()];
  const generatedRequests = new Set(knownDrafts.flatMap(draft =>
    (Array.isArray(draft.result?.examples) ? draft.result.examples : []).map(pair => exampleKey(pair.request))));
  const exposures = draftExposures(ownedDraftJobs.map(([, draft]) => draft));
  return value.map((pair, index) => {
    if (typeof pair?.request !== 'string' || !pair.request.trim() || pair.request.length > REQUEST_CHARS ||
        typeof pair.response !== 'string' || !pair.response.trim() || pair.response.length > RESPONSE_CHARS)
      throw Error('Each example needs a request of up to 600 characters and a preferred response of up to 500 characters.');
    const key = exampleKey(pair.request);
    if (seen.has(key)) throw Error('Give each example a different request so the test examples stay independent.');
    seen.add(key);
    const ref = pair.draft;
    if (index >= value.length - 2) {
      if (ref !== undefined || generatedRequests.has(key))
        throw Error('Write the last two test examples yourself. Drafted examples can only be used for training or validation.');
      checkFinalDraftExposure(pair.request, exposures);
    }
    if (ref === undefined) {
      if (generatedRequests.has(key))
        throw Error('Keep the origin on drafted examples. Reopen the draft list and approve the example again.');
      return { request: pair.request.trim(), response: pair.response.trim() };
    }
    const source = uuid.test(String(ref?.jobId)) && Number.isInteger(ref?.index) && ref.index >= 0 &&
      draftJobs.get('job:' + ref.jobId)?.result?.examples?.[ref.index];
    if (!source || usedDrafts.has(ref.jobId + ':' + ref.index))
      throw Error('Review and approve distinct drafts from this chat before tuning.');
    usedDrafts.add(ref.jobId + ':' + ref.index);
    return { request: pair.request.trim(), response: pair.response.trim(), draft: { jobId: ref.jobId, index: ref.index } };
  });
}

/**
 * The tuning settings fitted to this Mac for Tune with examples, or an error
 * that says plainly why it can't run now (lib/tuning-tiers.mjs).
 */
export function conversationTuningTier(machine, base) {
  const tier = tuningTier(machine, { base });
  if (!tier.ready) throw Error(tier.reason);
  return tier;
}

// Explicit examples are separately approved. A stable memory-off chat can
// still tune them, while a permission change requires a fresh approval.
export function tuningPermissionStamp(records, task, policy) {
  const stamp = [policy.personal, policy.allowed, policy.revision, task.useModelMemory !== false,
    chatMemoryStamp(records, task, policy), chatHasAttachmentHistory(task)];
  return createHash('sha256').update(JSON.stringify(stamp)).digest('hex');
}

/** The settings a run actually trained with: the worker's step-down when it took one. */
export function tuningSettings(measured, tier) {
  const used = measured?.tuning?.used;
  return typeof used?.label === 'string' ? used.label : tier.recipe.label;
}

const TIER_CHANGED = 'Less memory is free than when tuning was planned. Close other apps and try again.';

/** machine: optional declared machine facts (tests); otherwise read from this Mac. */
export async function tuneConversation(job, task, prepared, system, signal, progress, { machine } = {}) {
  if (task.model.runtime !== 'mlx' || !prepared?.binding?.base)
    throw Error('Weight tuning needs the local MLX model. This conversation can still use task instructions.');
  // The chat keeps the base it was set up with: its tuned versions are adapters for it.
  const base = { repository: task.model.id, revision: task.model.revision };
  // Declared facts are checked before anything else is read.
  let tier = machine ? conversationTuningTier(machine, base) : null;
  const { state } = await import('./actors.mjs');
  const { accountMemoryPolicy } = await import('./personal-accounts.mjs');
  const snapshot = await state();
  const examples = checkedExamples(job.payload.examples, snapshot, task.id);
  const source = snapshot['task:' + task.id];
  const changed = () => Error('This conversation or its learning permissions changed. Review the examples and try again.');
  if (snapshot.accountDeletion || source?.kind !== 'conversation') throw changed();
  const permission = tuningPermissionStamp(snapshot, source, accountMemoryPolicy());
  if (job.payload.tuningPermission !== undefined && job.payload.tuningPermission !== permission) throw changed();
  const checkSources = async () => {
    signal.throwIfAborted();
    const latest = await state();
    const chat = latest['task:' + task.id];
    if (latest.accountDeletion || chat?.kind !== 'conversation' || tuningPermissionStamp(latest, chat, accountMemoryPolicy()) !== permission)
      throw changed();
    checkedExamples(job.payload.examples, latest, task.id);
    signal.throwIfAborted();
  };
  const { checkWeightTuningResources } = await import('./health.mjs');
  // Every check reads this Mac again and keeps the settings fitted first.
  const checkResources = async () => {
    const now = machine ? conversationTuningTier(machine, base) : await checkWeightTuningResources(TIER_CHANGED, tier?.recipe, base);
    tier ??= now;
    return now;
  };
  await checkResources();
  const cases = examples.map((pair, i) => ({
    id: 'example-' + (i + 1),
    request: conversationMessages(system, { history: [], request: pair.request,
      ...(task.writingStyle?.text ? { writingStyle: task.writingStyle.text } : {}),
      ...(prepared.taskBrief ? { taskBrief: prepared.taskBrief } : {}) }).at(-1).content,
    expected: { text: pair.response }, critical: true,
  }));
  const data = { train: cases.slice(0,-3), valid: cases.slice(-3,-2), final: cases.slice(-2) };
  const sources = new Map(cases.map(({id}, index) => {
    const { draft } = examples[index];
    return [id, { id, source: draft ? 'approved-draft' : 'user-written', ...(draft ? { draft } : {}) }];
  }));
  const exampleSources = Object.fromEntries(Object.entries(data).map(([split, items]) =>
    [split, items.map(item => sources.get(item.id))]));
  const { bindToolArtifacts, reviewedBase, writeTrainingModelRecord } = await import('./tool-artifacts.mjs');
  const { runFineTune } = await import('./finetune.mjs');
  await progress('Verifying the model before tuning');
  const model = await writeTrainingModelRecord(reviewedBase(base));
  signal.throwIfAborted();
  await checkResources();
  const start = performance.now();
  const measured = await runFineTune(job, signal, progress, {
    recipe: 'conversation-examples', data, system, exampleSources, tuningRecipe: tier.recipe, requireCriticalGate: true, checkResources, checkSources, model,
  });
  signal.throwIfAborted();
  const promoted = measured.selected === 'adapter' && measured.adapted?.score === data.final.length &&
    measured.adapted.score > measured.baseline.score && measured.adapted.nonzeroLoRABParameters > 0;
  let binding = prepared.binding;
  if (promoted) binding = await bindToolArtifacts(measured, binding.harness);
  else if (binding.adapter) binding = await bindToolArtifacts({ selected: 'baseline', model: binding.base }, binding.harness);
  const elapsedMs = Math.round(performance.now() - start);
  const tuning = { baseScore: measured.baseline.score, candidateScore: measured.adapted?.score ?? null,
    total: data.final.length, promoted, elapsedMs, jobId: job.id, tier: tier.tier, settings: tuningSettings(measured, tier) };
  const recipe = ` Training used ${tuning.settings}, fitted to this Mac’s free memory.`;
  const result = measured.adapted
    ? `Original model ${tuning.baseScore}/${tuning.total}. Trained model ${tuning.candidateScore}/${tuning.total}. ${promoted ? 'This conversation will use the tested adapter.' : 'This conversation will use the original model.'}${recipe}`
    : 'The original model already matched both held-out responses. This conversation will use the original model.';
  return { prepared: { ...prepared, binding, selected: binding.adapter ? 'adapter' : 'baseline', tuning },
    action: 'tune', modelMs: elapsedMs, answer: { kind: 'text', text: result } };
}

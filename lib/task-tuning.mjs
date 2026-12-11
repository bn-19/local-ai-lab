import { conversationMessages } from './task-plan.mjs';
import { tuningTier } from './tuning-tiers.mjs';

export function checkedExamples(value) {
  if (!Array.isArray(value) || value.length < 6 || value.length > 12)
    throw Error('Use 6 to 12 examples. The last two are reserved for testing.');
  const seen = new Set();
  return value.map(pair => {
    if (typeof pair?.request !== 'string' || !pair.request.trim() || pair.request.length > 600 ||
        typeof pair.response !== 'string' || !pair.response.trim() || pair.response.length > 500)
      throw Error('Each example needs a request of up to 600 characters and a preferred response of up to 500 characters.');
    const key = pair.request.trim().toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) throw Error('Give each example a different request so the test examples stay independent.');
    seen.add(key);
    return { request: pair.request.trim(), response: pair.response.trim() };
  });
}

/**
 * The tuning tier for Tune with examples on this Mac, or an error that says
 * plainly why it can't run now (lib/tuning-tiers.mjs).
 */
export function conversationTuningTier(machine) {
  const tier = tuningTier(machine);
  if (!tier.ready) throw Error(tier.reason);
  return tier;
}

/** machine: optional machine facts (tests); otherwise read from this Mac. */
export async function tuneConversation(job, task, prepared, system, signal, progress, { machine } = {}) {
  if (task.model.runtime !== 'mlx' || !prepared?.binding?.base)
    throw Error('Weight tuning needs the local MLX model. This conversation can still use task instructions.');
  if (!machine) {
    const { health } = await import('./health.mjs');
    ({ machine } = await health());
  }
  const tier = conversationTuningTier(machine);
  const examples = checkedExamples(job.payload.examples);
  const cases = examples.map((pair, i) => ({
    id: 'example-' + (i + 1),
    request: conversationMessages(system, { history: [], request: pair.request,
      ...(task.writingStyle?.text ? { writingStyle: task.writingStyle.text } : {}),
      ...(prepared.taskBrief ? { taskBrief: prepared.taskBrief } : {}) }).at(-1).content,
    expected: { text: pair.response }, critical: true,
  }));
  const data = { train: cases.slice(0,-3), valid: cases.slice(-3,-2), final: cases.slice(-2) };
  const { bindToolArtifacts, writeTrainingModelRecord } = await import('./tool-artifacts.mjs');
  const { runFineTune } = await import('./finetune.mjs');
  await progress(tier.tier === 'compact' ? 'Verifying the model before tuning with the lighter recipe' : 'Verifying the model before tuning');
  await writeTrainingModelRecord();
  signal.throwIfAborted();
  const start = performance.now();
  const measured = await runFineTune(job, signal, progress, {
    recipe: 'conversation-examples', data, system, tuningTier: tier.tier, requireCriticalGate: true,
  });
  signal.throwIfAborted();
  const promoted = measured.selected === 'adapter' && measured.adapted?.score === data.final.length &&
    measured.adapted.score > measured.baseline.score && measured.adapted.nonzeroLoRABParameters > 0;
  let binding = prepared.binding;
  if (promoted) binding = await bindToolArtifacts(measured, binding.harness);
  else if (binding.adapter) binding = await bindToolArtifacts({ selected: 'baseline', model: binding.base }, binding.harness);
  const elapsedMs = Math.round(performance.now() - start);
  const tuning = { baseScore: measured.baseline.score, candidateScore: measured.adapted?.score ?? null,
    total: data.final.length, promoted, elapsedMs, jobId: job.id, tier: tier.tier };
  const recipe = tier.tier === 'compact' ? ' It used the lighter tuning recipe for this Mac.' : '';
  const result = measured.adapted
    ? `Original model ${tuning.baseScore}/${tuning.total}. Trained model ${tuning.candidateScore}/${tuning.total}. ${promoted ? 'This conversation will use the tested adapter.' : 'This conversation will use the original model.'}${recipe}`
    : 'The original model already matched both held-out responses. This conversation will use the original model.';
  return { prepared: { ...prepared, binding, selected: binding.adapter ? 'adapter' : 'baseline', tuning },
    action: 'tune', modelMs: elapsedMs, answer: { kind: 'text', text: result } };
}

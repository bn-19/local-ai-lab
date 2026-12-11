import { conversationMessages } from './task-plan.mjs';

export const MIN_EXAMPLES = 6, MAX_EXAMPLES = 12, REQUEST_CHARS = 600, RESPONSE_CHARS = 500;
// Two requests that differ only in case or spacing count as the same example.
export const exampleKey = text => String(text).trim().toLowerCase().replace(/\s+/g, ' ');

export function checkedExamples(value) {
  if (!Array.isArray(value) || value.length < MIN_EXAMPLES || value.length > MAX_EXAMPLES)
    throw Error('Use 6 to 12 examples. The last two are reserved for testing.');
  const seen = new Set();
  return value.map(pair => {
    if (typeof pair?.request !== 'string' || !pair.request.trim() || pair.request.length > REQUEST_CHARS ||
        typeof pair.response !== 'string' || !pair.response.trim() || pair.response.length > RESPONSE_CHARS)
      throw Error('Each example needs a request of up to 600 characters and a preferred response of up to 500 characters.');
    const key = exampleKey(pair.request);
    if (seen.has(key)) throw Error('Give each example a different request so the test examples stay independent.');
    seen.add(key);
    return { request: pair.request.trim(), response: pair.response.trim() };
  });
}

export async function tuneConversation(job, task, prepared, system, signal, progress) {
  if (task.model.runtime !== 'mlx' || !prepared?.binding?.base)
    throw Error('Weight tuning needs the local MLX model. This conversation can still use task instructions.');
  const { health } = await import('./health.mjs');
  const { machine } = await health();
  if (machine.memoryGB < 24 || machine.availableMemoryGB < 8 || machine.freeDiskGB < 8)
    throw Error('Local weight tuning needs 24 GB of memory, 8 GB available and 8 GB free on disk.');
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
  await progress('Verifying the model before tuning');
  await writeTrainingModelRecord();
  signal.throwIfAborted();
  const start = performance.now();
  const measured = await runFineTune(job, signal, progress, {
    recipe: 'conversation-examples', data, system, iterations: 40, requireCriticalGate: true,
  });
  signal.throwIfAborted();
  const promoted = measured.selected === 'adapter' && measured.adapted?.score === data.final.length &&
    measured.adapted.score > measured.baseline.score && measured.adapted.nonzeroLoRABParameters > 0;
  let binding = prepared.binding;
  if (promoted) binding = await bindToolArtifacts(measured, binding.harness);
  else if (binding.adapter) binding = await bindToolArtifacts({ selected: 'baseline', model: binding.base }, binding.harness);
  const elapsedMs = Math.round(performance.now() - start);
  const tuning = { baseScore: measured.baseline.score, candidateScore: measured.adapted?.score ?? null,
    total: data.final.length, promoted, elapsedMs, jobId: job.id };
  const result = measured.adapted
    ? `Original model ${tuning.baseScore}/${tuning.total}. Trained model ${tuning.candidateScore}/${tuning.total}. ${promoted ? 'This conversation will use the tested adapter.' : 'This conversation will use the original model.'}`
    : 'The original model already matched both held-out responses. This conversation will use the original model.';
  return { prepared: { ...prepared, binding, selected: binding.adapter ? 'adapter' : 'baseline', tuning },
    action: 'tune', modelMs: elapsedMs, answer: { kind: 'text', text: result } };
}

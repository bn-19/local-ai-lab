import { state } from './actors.mjs';
import { generateText, installedCheckCandidates, textModelBinding } from './conversation-model.mjs';
import { measuredScore, storeMeasurement } from './model-check-results.mjs';
import { MODEL_QUALIFICATION_CAPABILITIES, MODEL_QUALIFICATION_VERSION, runModelQualification } from './model-qualification.mjs';

const admissions = new Map();
export function queueModelCheck(taskId, enqueue, background = false) {
  const prior = admissions.get(taskId) ?? Promise.resolve();
  const admission = prior.catch(() => {}).then(async () => {
    const snapshot = await state();
    const task = snapshot['task:' + taskId];
    const plan = task?.taskPlan?.modelCheck;
    if (task?.recipeKind !== 'general' || !task.turns?.length || !MODEL_QUALIFICATION_CAPABILITIES.includes(plan?.capability)) {
      if (background) return null;
      throw Error('Open a general conversation to check its local models.');
    }
    const current = Object.values(snapshot).find(job => job?.kind === 'model-check' && job.taskId === taskId &&
      job.payload?.capability === plan.capability && ['queued','running'].includes(job.status));
    if (current) return current;
    if (background && plan.version === MODEL_QUALIFICATION_VERSION && !plan.pending) return null;
    // Let immediate follow-ups take the device before idle qualification starts.
    return enqueue('model-check', taskId, { capability: plan.capability }, false, background ? 15000 : 0);
  });
  admissions.set(taskId, admission);
  return admission.finally(() => { if (admissions.get(taskId) === admission) admissions.delete(taskId); });
}

// Called only by the one Device job that holds the model reservation.
export async function checkInstalledConversationModels(job, signal, progress) {
  const { capability } = job.payload;
  if (!MODEL_QUALIFICATION_CAPABILITIES.includes(capability)) throw Error('Unsupported model check.');
  const candidates = await installedCheckCandidates(capability);
  if (!candidates.length) throw Error('No compatible installed chat model is ready to check. Reopen model setup and retry.');
  const scores = [], unavailable = [];
  for (const { setup, identity, measurement } of candidates) {
    signal.throwIfAborted();
    if (measurement) {
      scores.push({ ...measuredScore(measurement), reused: true });
      continue;
    }
    const { model } = setup;
    try {
      const { binding } = await textModelBinding({ ...job, payload: { allowSetup: false } }, { model, taskPlan: true }, signal, progress,
        { version: MODEL_QUALIFICATION_VERSION, recipeId: MODEL_QUALIFICATION_VERSION, label: 'model check' });
      const result = await runModelQualification({ capability, model: identity, signal,
        generate: async ({ messages, probeId, turnIndex }) => {
          signal.throwIfAborted();
          if (!turnIndex) await progress('Checking ' + model.id + ' · ' + probeId.replaceAll('-', ' '));
          const reply = await generateText(job, model, binding, {}, signal, messages[0].content, undefined, 256, messages);
          return reply.value;
        },
      });
      signal.throwIfAborted();
      await storeMeasurement(capability, identity, result);
      scores.push({ ...measuredScore(result), reused: false });
    } catch (error) {
      signal.throwIfAborted();
      if (error.code === 'LOCAL_PROCESS_CLEANUP_UNCONFIRMED' || error.name === 'AbortError') throw error;
      unavailable.push(model.id);
    }
  }
  if (!scores.length) throw Error('Model checks could not finish for ' + unavailable.join(', ') + '. Review local setup and retry.');
  return { capability, version: MODEL_QUALIFICATION_VERSION, scores, unavailable };
}

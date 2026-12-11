import path from 'node:path';
import { state, save } from './actors.mjs';
import { health } from './health.mjs';
import { prepareTraining, setupAvailability } from './tool-setup.mjs';
import { managedRuntimeStatus } from './managed-python.mjs';
import { WEIGHT_TUNING_HARDWARE } from './model-tiers.mjs';
import {
  bindToolArtifacts,
  fileIdentity,
  trainingModel,
  writeTrainingModelRecord,
} from './tool-artifacts.mjs';
import { runFineTune } from './finetune.mjs';
import { inferBoundPlan } from './bound-inference.mjs';
import { quarterAnswer } from './quarter-sales.mjs';
import {
  quarterSystem,
  quarterVersion,
  quarterTrainingData,
  passedQuarterChecks,
} from './quarter-recipe.mjs';

export { conversationSetup, queueConversation, runConversation } from './conversations.mjs';

export async function salesSetup() {
  const [{ machine }, setup] = await Promise.all([health(), setupAvailability()]);
  const error =
    setup.setupError ||
    (machine.platform !== 'darwin' || machine.arch !== 'arm64' || machine.memoryGB < 24
      ? 'This training recipe requires an Apple Silicon Mac with 24 GB of memory.'
      : machine.freeDiskGB < 8 || machine.availableMemoryGB < 8
        ? 'Local training needs 8 GB of available memory and 8 GB of free disk space.'
        : null);
  return {
    error,
    model: trainingModel.repository,
    hardware: { ...WEIGHT_TUNING_HARDWARE },
    modelCached: setup.modelCached,
    runtimeReady: setup.runtimeReady,
    downloadGB:
      (setup.modelCached ? 0 : trainingModel.downloadGB) +
      (setup.runtimeReady ? 0 : setup.setupDownloadBytes / 1e9),
  };
}
async function prepare(job, signal, progress) {
  let model, runtimeIdentity;
  if (job.payload.allowSetup) {
    model = await prepareTraining(signal, progress, { jobId: job.id });
    runtimeIdentity = model.runtimeSetup.identity;
  } else {
    const runtime = await managedRuntimeStatus();
    if (!runtime.ready)
      throw Error('The local training runtime is missing. Approve setup and retry.');
    await progress('Checking the selected local model');
    model = await writeTrainingModelRecord();
    runtimeIdentity = runtime.spec.id;
  }
  signal.throwIfAborted();
  await progress('Testing and tuning the local sales model');
  const measured = await runFineTune(job, signal, progress, {
    data: quarterTrainingData(),
    system: quarterSystem,
    version: quarterVersion,
    iterations: 60,
    requireCriticalGate: true,
  });
  if (!passedQuarterChecks(measured))
    throw Error(
      `Model checks did not pass. Base ${measured.baseline.score}/${measured.total}, tuned ${measured.adapted.score}/${measured.total}. No answer was produced.`,
    );
  const binding = await bindToolArtifacts(measured, {
    version: quarterVersion,
    system: quarterSystem,
    runtimeIdentity,
  });
  if (binding.base.fingerprint !== model.fingerprint)
    throw Error('The selected model changed during testing.');
  return {
    binding,
    selected: measured.selected,
    evidence: {
      total: measured.total,
      base: measured.baseline.score,
      tuned: measured.adapted.score,
      changedWeights: measured.gate.weights.nonzeroLoRABParameters,
      jobId: job.id,
    },
  };
}
export async function salesTurn(job, task, signal, progress) {
  const { request, turnId } = job.payload;
  const dataset = (await state())['dataset:' + task.datasetId];
  const source = () => fileIdentity(path.join('.local-lab/data', dataset.id + '.csv'));
  const hash = (await source()).sha256;
  if (task.sourceSHA256 && hash !== task.sourceSHA256)
    throw Error('The attached CSV changed. Start a new conversation with the updated file.');
  if (task.reviewRestoredModel && task.prepared && job.payload.allowSetup)
    await prepareTraining(signal, progress, { jobId: job.id });
  if (!task.prepared) {
    const prepared = await prepare(job, signal, progress);
    signal.throwIfAborted();
    task = { ...task, prepared, sourceSHA256: hash };
    await save('task:' + task.id, task);
  }
  const trial = await inferBoundPlan(job, task.prepared, request, signal, progress);
  const action = trial.plan?.action;
  if (!['rank', 'compare', 'unsupported'].includes(action) || Object.keys(trial.plan).length !== 1)
    throw Error('The tested model returned an invalid action.');
  const hasRanking = task.turns.some((t) => t.action === 'rank' && t.answer?.leaders?.length);
  let answer;
  if (action === 'unsupported')
    answer = {
      text: 'I can rank products by net units sold last calendar quarter and compare the leaders with the preceding quarter.',
    };
  else if (action === 'compare' && !hasRanking)
    answer = {
      text: 'First ask which product sold the most last quarter so there is a leader to compare.',
    };
  else {
    await progress('Calculating from the attached CSV');
    answer = await quarterAnswer(dataset, task.periods, action);
  }
  if ((await source()).sha256 !== hash)
    throw Error('The CSV changed during calculation. Start a new conversation.');
  signal.throwIfAborted();
  const turn = { id: turnId, request, action, answer, at: Date.now(), modelMs: trial.elapsedMs };
  await save('task:' + task.id, {
    ...task,
    turns: [...task.turns, turn],
    ...(task.reviewRestoredModel ? { reviewRestoredModel: false } : {}),
    status: 'ready',
    error: null,
  });
  return { turnId };
}

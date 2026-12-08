import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { runLocalProcess } from './local-process.mjs';
import {
  managedRuntimeStatus,
  trainingPython,
  isolatedPythonEnv,
  localPythonCommand,
} from './managed-python.mjs';
import { trainingRuntimeReady } from './tool-setup.mjs';
import { verifyToolArtifacts } from './tool-artifacts.mjs';

export async function inferBoundPlan(job, tool, request, signal, progress) {
  const strict = Boolean(tool.binding.harness.runtimeIdentity);
  if (!(await trainingRuntimeReady({ allowLegacy: !strict })))
    throw Error('Saved tool requires its verified local MLX runtime');
  if (strict && (await managedRuntimeStatus()).spec.id !== tool.binding.harness.runtimeIdentity)
    throw Error('Saved tool requires its exact original learning runtime; no replacement was used');
  await progress('Verifying your saved model');
  await verifyToolArtifacts(tool.binding);
  signal.throwIfAborted();
  const run = path.resolve('.local-lab/reports', job.id);
  await mkdir(run, { recursive: true });
  const input = {
    model: path.resolve(tool.binding.base.path),
    adapter: tool.binding.adapter ? path.resolve(tool.binding.adapter.path) : null,
    system: tool.binding.harness.system,
    request,
  };
  await writeFile(path.join(run, 'input.json'), JSON.stringify(input), { mode: 0o600 });
  await progress(
    tool.selected === 'adapter'
      ? 'Running your saved tuned model'
      : 'Running the retained base model',
  );
  const execution = localPythonCommand(await trainingPython({ allowLegacy: !strict }), [
    '-I',
    'scripts/live-report-worker.py',
    run,
  ]);
  await runLocalProcess(execution.command, execution.args, {
    signal,
    timeout: 120000,
    env: isolatedPythonEnv({ HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' }),
    marker: { path: '.local-lab/training-runtime-active.json', jobId: job.id },
  });
  const trial = JSON.parse(await readFile(path.join(run, 'output.json'), 'utf8'));
  if (
    trial.loadedModelPath !== input.model ||
    trial.loadedAdapterSHA256 !==
      (tool.binding.adapter?.files['adapters.safetensors'].sha256 ?? null)
  )
    throw Error('Inference did not load the saved tool weights');
  // Detect accidental adapter substitution or writes during inference too.
  await verifyToolArtifacts(tool.binding);
  signal.throwIfAborted();
  return trial;
}

import {profileInstructions} from './profile-policy.mjs';
import path from 'node:path';
import os from 'node:os';
import { randomInt, createHash } from 'node:crypto';
import { chmod, lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import {
  privateDirectory,
  hashFile,
  verifiedDownload,
  verifiedWeights,
} from './verified-download.mjs';
import { runLocalProcess } from './local-process.mjs';
import { localModelCommand } from './managed-python.mjs';
import { health } from './health.mjs';
import {
  engine,
  executables,
  guideRecolor,
  wantsWhiteBackdrop,
  whiteBackdropGuide,
  hueCoverage,
  subjectColor,
  snowScene,
  imageMetrics,
  imagePrompt,
  splitImageExclusions,
  model,
  recipe,
  weights,
} from './image-recipe.mjs';

const root = '.local-lab/image-generation',
  runtime = path.join(root, 'runtime-3b0426f');
const modelFile = path.join(root, 'sd15-fp16.safetensors');
const digest = (b) => createHash('sha256').update(b).digest('hex');
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const baseNegative = 'text, letters, watermark, signature, low quality, distorted, blurry';
async function regular(file, size) {
  try {
    const stat = await lstat(file);
    return stat.isFile() && (!size || stat.size === size);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
export async function imageSetup() {
  const [{ machine }, modelCached, files] = await Promise.all([
    health(),
    regular(modelFile, weights.sizeBytes),
    Promise.all(Object.keys(executables).map((n) => regular(path.join(runtime, n)))),
  ]);
  const runtimeReady = files.every(Boolean);
  const error =
    machine.platform !== 'darwin' ||
    machine.arch !== 'arm64' ||
    Number(os.release().split('.')[0]) < 25
      ? 'This image runtime requires an Apple Silicon Mac with macOS 26 or later.'
      : machine.memoryGB < 8 || machine.availableMemoryGB < 3
        ? 'Image generation needs 8 GB of memory with at least 3 GB available.'
        : machine.freeDiskGB < (modelCached ? 1 : 3)
          ? 'Free disk space for the image model and its working files, then retry.'
          : null;
  return {
    error,
    model,
    modelCached,
    runtimeReady,
    downloadGB:
      ((modelCached ? 0 : weights.sizeBytes) + (runtimeReady ? 0 : engine.sizeBytes)) / 1e9,
    selectionBasis:
      'Local text-to-image and image-to-image checkpoint for 512 × 512 images on Apple Silicon.',
    hardware: { memoryGB: 8, availableGB: 3, diskGB: modelCached ? 1 : 3, minimumOS: 'macOS 26' },
  };
}
async function ensureAssets(job, signal, progress) {
  await privateDirectory(root);
  if (!(await regular(modelFile, weights.sizeBytes)) && !job.payload.allowSetup)
    throw Error('Approve the image model download before starting.');
  await progress('Verifying the local image model');
  if (!(await regular(modelFile))) {
    await progress('Downloading Stable Diffusion 1.5');
    const totalMB = Math.round(weights.sizeBytes / 1e6);
    await verifiedWeights(weights, modelFile, {
      signal,
      timeout: 25 * 60 * 1000,
      onProgress: bytes => progress(`Downloading Stable Diffusion 1.5 · ${Math.round(bytes / 1e6)} of ${totalMB} MB`),
    });
  } else if ((await hashFile(modelFile)).sha256 !== weights.sha256)
    throw Error('The local image model failed verification.');
  const ready = (
    await Promise.all(Object.keys(executables).map((n) => regular(path.join(runtime, n))))
  ).every(Boolean);
  if (!ready) {
    if (!job.payload.allowSetup) throw Error('Approve the image runtime download before starting.');
    await progress('Installing the verified local image runtime');
    const zip = await verifiedDownload(engine, path.join(root, 'engine.zip'), { signal });
    const tmp = await mkdtemp(path.join(path.resolve(root), 'runtime-'));
    try {
      await runLocalProcess(
        '/usr/bin/unzip',
        ['-qq', zip.path, ...Object.keys(executables), '-d', tmp],
        { signal },
      );
      await checkRuntime(tmp);
      await chmod(path.join(tmp, 'sd-cli'), 0o700);
      await rename(tmp, runtime);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
  await privateDirectory(runtime);
  await checkRuntime(runtime);
  signal.throwIfAborted();
}
async function checkRuntime(dir) {
  for (const [name, sha] of Object.entries(executables)) {
    if ((await hashFile(path.join(dir, name))).sha256 !== sha)
      throw Error('The local image runtime failed verification.');
  }
}
function artifacts(taskId, turnId) {
  if (!uuid.test(taskId) || !uuid.test(turnId)) throw Error('Invalid image reference.');
  const dir = path.join(root, 'pictures', taskId);
  return { dir, file: path.join(dir, turnId + '.png') };
}
export async function savedImage(task, turnId) {
  const turn = task?.recipeKind === 'image' && task.turns.find((t) => t.id === turnId);
  if (!turn?.answer?.sha256) throw Error('Saved picture not found.');
  const { dir, file } = artifacts(task.id, turnId);
  await privateDirectory(dir);
  if (!(await regular(file)) || (await lstat(file)).size > 4 * 1024 * 1024)
    throw Error('The saved picture is unavailable.');
  const bytes = await readFile(file);
  if (digest(bytes) !== turn.answer.sha256) throw Error('The saved picture changed on disk.');
  return bytes;
}
async function render(job, signal, dir, name, prompt, seed, init, strength = 0.67) {
  const output = path.join(dir, name + '.png'),
    promptFile = path.join(dir, name + '.txt');
  const {text,omit} = splitImageExclusions(prompt);
  await writeFile(promptFile, text, { mode: 0o600 });
  const negative = [
    baseNegative,
    ...(/\b(?:single|only one)\b/i.test(text) ? ['duplicate subjects, extra objects, crowded composition'] : []),
    ...omit,
  ].join(', ');
  const args = [
    '-m',
    path.resolve(modelFile),
    '--prompt-file',
    promptFile,
    '-n',
    negative,
    '--steps',
    '20',
    '--cfg-scale',
    '7',
    '--sampling-method',
    'euler',
    '--seed',
    String(seed),
    '-W',
    '512',
    '-H',
    '512',
    '-o',
    output,
  ];
  if (init) args.push('-i', init, '--strength', String(strength));
  const start = performance.now();
  const execution = localModelCommand(path.resolve(runtime, 'sd-cli'), args);
  await runLocalProcess(execution.command, execution.args, {
    signal,
    timeout: 240000,
    maxBuffer: 4 * 1024 * 1024,
    env: { PATH: '/usr/bin:/bin', HOME: os.homedir(), TMPDIR: os.tmpdir() },
    marker: { path: '.local-lab/training-runtime-active.json', jobId: job.id },
  });
  const bytes = await readFile(output),
    metrics = imageMetrics(bytes);
  if (metrics.contrast < 6)
    throw Error('The local image model produced a blank or nearly flat picture.');
  return { file: output, bytes, metrics, elapsedMs: Math.round(performance.now() - start) };
}
async function generatePicture(job, signal, dir, name, prompt, seed, progress) {
  const subject = subjectColor(prompt);
  let elapsedMs = 0;
  for (let attempt = 0; attempt < (subject ? 3 : 1); attempt++) {
    const variantSeed = (seed + attempt * 7919) % 2147483647;
    const text = subject
      ? prompt.replace(subject.phrase, `(${subject.phrase}:${attempt ? 1.45 : 1.22})`)
      : prompt;
    if (attempt)
      await progress('Trying another render for the requested ' + subject.color + ' color');
    const result = await render(job, signal, dir, name + '-' + attempt, text, variantSeed);
    elapsedMs += result.elapsedMs;
    const coverage = subject ? hueCoverage(result.bytes, subject.color) : null;
    if (!subject || coverage >= 0.035)
      return {
        ...result,
        elapsedMs,
        seed: variantSeed,
        colorCheck: subject ? { color: subject.color, coverage, attempts: attempt + 1, scope: 'whole-image hue only' } : null,
      };
  }
  throw Error(
    'The model could not reproduce the requested ' +
      subject.color +
      ' subject in its color checks. Try a more specific description.',
  );
}
async function revise(job, signal, dir, name, request, previous, bytes, seed) {
  const prompt = imagePrompt(request, previous);
  const guide = guideRecolor(bytes, previous, prompt, request);
  const backdrop = wantsWhiteBackdrop(request) ? whiteBackdropGuide(bytes) : null;
  const init = path.join(dir, name + '-input.png');
  await writeFile(init, guide || backdrop || bytes, { mode: 0o600 });
  const keep = /\b(?:keep|preserve|unchanged|same)\b/i.test(request);
  const winter = snowScene(request);
  const condition = winter
    ? '(snow-covered winter landscape, snow blanketing the ground:1.4), ' + prompt
    : prompt;
  let result = await render(
    job,
    signal,
    dir,
    name,
    condition,
    seed,
    init,
    guide ? 0.24 : backdrop ? 0.22 : winter ? 0.72 : keep ? 0.54 : 0.67,
  );
  if (winter) {
    const baseline = imageMetrics(bytes).lightForeground;
    const threshold = Math.min(0.18, baseline + 0.035);
    if (result.metrics.lightForeground < threshold) {
      const retry = await render(job, signal, dir, name + '-winter', condition, seed, init, 0.82);
      if (retry.metrics.lightForeground < threshold)
        throw Error(
          'The revision missed the requested snow cover. Your previous picture is saved.',
        );
      result = { ...retry, elapsedMs: result.elapsedMs + retry.elapsedMs };
    }
  }
  const subject = subjectColor(prompt);
  const coverage = guide && subject ? hueCoverage(result.bytes, subject.color) : null;
  if (coverage !== null && coverage < 0.03)
    throw Error('The revised picture missed the requested color. Your previous picture is saved.');
  return {
    ...result,
    prompt,
    seed,
    colorCheck: coverage !== null ? { color: subject.color, coverage, attempts: 1, scope: 'whole-image hue only' } : null,
    editMode: guide ? 'color-guided image-to-image' : 'image-to-image',
  };
}
async function testModel(job, signal, progress, dir) {
  const scene =
    'A studio photograph of a single vivid red ball, smooth red sphere centered on a plain white tabletop, white background, soft shadow, minimal product photography';
  const seed = 12741;
  await progress('Testing image model · Color and detail');
  const first = await generatePicture(job, signal, dir, 'check-source', scene, seed, progress);
  if (first.metrics.red < 0.035 || first.metrics.red < first.metrics.blue * 1.6)
    throw Error('The image model failed its red subject check. No picture was released.');
  await progress('Testing image model · Image-to-image revision');
  const second = await revise(
    job,
    signal,
    dir,
    'check-edit',
    'Change the color from red to blue',
    scene,
    first.bytes,
    first.seed,
  );
  const drift =
    first.metrics.layout.reduce((sum, v, i) => sum + Math.abs(v - second.metrics.layout[i]), 0) /
    64;
  if (
    second.metrics.blue < 0.035 ||
    second.metrics.blue < second.metrics.red * 1.25 ||
    drift > 65 ||
    second.bytes.equals(first.bytes)
  )
    throw Error(
      'The image model failed its color-change or composition check. No picture was released.',
    );
  return {
    recipe,
    modelSHA256: weights.sha256,
    runtimeSHA256: engine.sha256,
    evidence: {
      total: 2,
      jobId: job.id,
      checks: [
        {
          label: 'Color and detail',
          elapsedMs: first.elapsedMs,
          redFraction: first.metrics.red,
          contrast: first.metrics.contrast,
        },
        {
          label: 'Image-to-image revision',
          elapsedMs: second.elapsedMs,
          blueFraction: second.metrics.blue,
          layoutDifference: drift,
        },
      ],
    },
  };
}
export async function imageTurn(job, task, signal, progress) {
  if (task.model.id !== model.id || task.model.revision !== model.revision)
    throw Error('The selected image model changed. Start a new conversation.');
  if (
    task.prepared &&
    (task.prepared.modelSHA256 !== weights.sha256 || task.prepared.runtimeSHA256 !== engine.sha256)
  )
    throw Error('The image model or runtime changed. Start a new conversation.');
  await ensureAssets(job, signal, progress);
  const { dir, file } = artifacts(task.id, job.payload.turnId);
  await privateDirectory(dir);
  const work = await mkdtemp(path.join(path.resolve(dir), 'render-'));
  try {
    const prepared =
      task.prepared?.recipe === recipe
        ? task.prepared
        : await testModel(job, signal, progress, work);
    const last = task.turns.at(-1),
      prompt = imagePrompt(job.payload.request, last?.answer?.prompt) + (task.personalProfile?' · '+profileInstructions(task.personalProfile):'');
    const seed = last?.answer?.seed ?? randomInt(1, 2147483647);
    await progress(
      last ? 'Revising the previous picture on this Mac' : 'Generating the picture on this Mac',
    );
    let result = last
      ? await revise(
          job,
          signal,
          work,
          'result',
          job.payload.request,
          last.answer.prompt,
          await savedImage(task, last.id),
          seed,
        )
      : await generatePicture(job, signal, work, 'result', prompt, seed, progress);
    if (wantsWhiteBackdrop(prompt) && result.metrics.brightBorder < 0.55) {
      await progress('Checking the requested white backdrop');
      const source = path.join(work, 'backdrop-input.png');
      const guide = whiteBackdropGuide(result.bytes);
      await writeFile(source, guide ?? result.bytes, { mode: 0o600 });
      const fixed = await render(
        job,
        signal,
        work,
        'white-backdrop',
        '(plain white studio backdrop:1.4), ' + prompt,
        result.seed,
        source,
        guide ? 0.22 : 0.58,
      );
      if (fixed.metrics.brightBorder < 0.55)
        throw Error('The model missed the requested white backdrop. Try another description.');
      if (result.colorCheck) {
        const coverage = hueCoverage(fixed.bytes, result.colorCheck.color);
        if (coverage < 0.035)
          throw Error(
            'Adjusting the backdrop lost the requested subject color. Try another description.',
          );
        result.colorCheck = { ...result.colorCheck, coverage };
      }
      result = { ...result, ...fixed, elapsedMs: result.elapsedMs + fixed.elapsedMs };
    }
    if (last?.answer?.sha256 === digest(result.bytes))
      throw Error('The revision did not change the picture. Your previous picture is saved.');
    signal.throwIfAborted();
    await chmod(result.file, 0o600);
    await rename(result.file, file);
    return {
      prepared,
      action: last ? 'image-edit' : 'image',
      modelMs: result.elapsedMs,
      answer: {
        kind: 'image',
        prompt,
        seed: result.seed,
        colorCheck: result.colorCheck,
        parentImage: last?.id ?? null,
        mode: result.editMode || 'text-to-image',
        sha256: digest(result.bytes),
        width: 512,
        height: 512,
      },
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// Learned preferences through the live wiring: the opt-in, the scheduler
// pass on an 8 GB Mac with an Ollama model, the job in its reservation, the
// model page status and changes, and a reply in the model's chat that gets
// the guide. The real Project actor holds the records; the local model and
// the general recipe are stand-ins.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { modelRoute } from '../../lib/model-routes.mjs';
import ts from 'typescript';

const source = await readFile(new URL('../../src/actor.ts', import.meta.url), 'utf8');
const shimmed = source.replace(/^import \{ Actor, Persisted \} from "terse-sdk\/actor";$/m, 'class Actor {}\nconst Persisted = () => {};\n');
const { outputText } = ts.transpileModule(shimmed, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { Project } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
let actor = new Project();
const primary = actor;
let account = 'analytics', memoryAllowed = true;
let memoryGB = 8;
const read = async () => JSON.parse(await actor.read());
let beforeReplySave = null, duringVerify = null;
const save = async (key, value, guard) => {
  if (key.startsWith('task:') && value.turns?.at(-1)?.answer && beforeReplySave) await beforeReplySave();
  return actor.put(key, JSON.stringify(value), guard ? JSON.stringify(guard) : undefined);
};
mock.module('../../lib/actors.mjs', { namedExports: {
  state: read, save,
  device: { read: async () => JSON.stringify({ queue: [], history: [] }) },
  project: {
    improvementChange: (...args) => actor.improvementChange(...args), put: (...args) => actor.put(...args),
    chatPins: (...args) => actor.chatPins(...args), chatSummary: (...args) => actor.chatSummary(...args), memoryChange: (...args) => actor.memoryChange(...args),
  },
} });
mock.module('../../lib/personal-accounts.mjs', { namedExports: {
  legacyOwner: 'analytics', accountId: () => account, reserveConversation: () => {},
  accountMemoryPolicy: () => ({ personal: true, allowed: memoryAllowed, revision: 0 }),
} });
let trained = 0;
mock.module('../../lib/health.mjs', { namedExports: {
  machineFacts: async () => ({ power: { source: 'ac' }, memoryGB, availableMemoryGB: memoryGB >= 24 ? 12 : 3, freeDiskGB: 30 }),
  powerSource: async () => ({ source: 'ac' }),
  health: async () => { trained++; throw Error('weight tuning must not start'); },
} });
mock.module('../../lib/jobs.mjs', { namedExports: {
  stopBackgroundJobs: async match => {
    for (const [key, job] of Object.entries(await read()))
      if (key.startsWith('job:') && ['queued', 'running'].includes(job.status) && match(job)) await save(key, { ...job, status: 'cancelled' });
  },
} });
const guide = 'Lead with the decision. Use at most three short bullets. Keep a calm, direct tone and skip greetings.';
const generated = [];
let answer = { text: guide };
let realMLX = false, onRuntimeLookup = null;
const stubLaunches = [];
const managed = await import('../../lib/managed-python.mjs');
mock.module('../../lib/managed-python.mjs', { namedExports: {
  ...managed,
  trainingPython: async () => { await onRuntimeLookup?.(); return '/synthetic/python'; },
  localPythonCommand: (command, args) => ({ command, args }),
} });
mock.module('../../lib/local-process.mjs', { namedExports: {
  runLocalProcess: async (_command, args, { guardLaunch }) => {
    const run = args.at(-1);
    const input = path.join(run, 'input.json');
    const stagedBeforeGuard = existsSync(input);
    const start = () => {
      const data = JSON.parse(readFileSync(input, 'utf8'));
      stubLaunches.push({ examples: data.brief.examples, stagedBeforeGuard, run });
      writeFileSync(path.join(run, 'output.json'), JSON.stringify({ complete: true, raw: JSON.stringify(answer), elapsedMs: 3 }));
      return { completion: Promise.resolve() };
    };
    const result = guardLaunch ? await guardLaunch(start) : start();
    return result.completion;
  },
} });
const { generateText: realGenerateText } = await import('../../lib/conversation-model.mjs');
mock.module('../../lib/conversation-model.mjs', { namedExports: {
  generateText: async (...args) => {
    const [job, model, binding, brief, signal, instructions, format, tokens] = args;
    if (realMLX && model.runtime === 'mlx') return realGenerateText(...args);
    signal.throwIfAborted();
    generated.push({ model, brief, instructions, tokens });
    return { value: answer, elapsedMs: 3 };
  },
} });
const seen = [];
mock.module('../../lib/general-conversation.mjs', { namedExports: {
  generalSetup: async () => ({}),
  generalTurn: async (job, task) => { seen.push(task); return { prepared: task.prepared, action: 'respond', modelMs: 1, answer: { kind: 'text', text: 'Done.' } }; },
} });

const runtime = await import('../../lib/improvement-runtime.mjs');
const { runConversation } = await import('../../lib/conversations.mjs');

const ollama = { id: 'qwen3:4b', runtime: 'ollama', digest: '359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7', context: 8192 };
const modelId = crypto.randomUUID(), chatId = crypto.randomUUID();
const turns = Array.from({ length: 4 }, (_, index) => ({ id: crypto.randomUUID(), at: 10 + index, request: 'Summarise review ' + index,
  answer: { kind: 'text', text: 'Decision ' + index + '\n- step' }, feedback: { rating: 'good', at: 20 + index } }));
await save('task:' + chatId, { id: chatId, kind: 'conversation', recipeKind: 'general', request: 'Summarise reviews', createdAt: 1, modelId,
  model: ollama, taskPlan: { key: 'k' }, prepared: { binding: { id: ollama.id } }, status: 'ready', turns, personalChat: true });
// Ratings go through their own actor method, as in the app.
for (const turn of turns) await actor.turnFeedback(chatId, turn.id, JSON.stringify({ rating: 'good', at: turn.at + 10 }));
await save('model:' + modelId, { id: modelId, name: 'Review summariser', kind: 'chat', baseModel: ollama, recipeKind: 'general', chatIds: [chatId], createdFromChat: chatId, createdAt: 1 });
const queued = [];
const enqueue = async (kind, taskId, payload) => {
  const job = { id: crypto.randomUUID(), kind, taskId, payload, status: 'queued', createdAt: 0 };
  queued.push(job);
  await save('job:' + job.id, job);
  return job;
};
const finish = async job => save('job:' + job.id, { ...(await read())['job:' + job.id], status: 'ready', finishedAt: 0 });
const requestImprove = id => modelRoute({method:'POST', pathname:'/api/models/' + id + '/improvement/run',
  improvement:{run:id => runtime.improveNow(id, enqueue)}});
const sameRun = async (modelId, jobId, state) => {
  const receipt = await requestImprove(modelId);
  assert.equal(receipt.status, 202);
  assert.equal(receipt.body.jobId, jobId);
  assert.equal(receipt.body.status.job.status, state);
};

// Off by default: no pass queues anything, not even the light path.
assert.equal(await runtime.improvementPassFor(enqueue), null);
let status = await runtime.modelImprovement(modelId);
assert.equal(status.supported, true, 'an Ollama model on an 8 GB Mac can still improve');
assert.equal(status.weightsSupported, false);
assert.equal(status.state, 'paused');
assert.equal(status.progress.text, 'Learned preferences · Background improvement is off');
assert.equal((await runtime.improvementSummaries(await read(), [{ id: modelId, kind: 'chat', chatIds: [chatId] }]))[modelId].progress.text, status.progress.text);
await save('improvementSettings', { ...(await read()).improvementSettings, onlyWhenIdle: false });
assert.equal(await runtime.improvementPassFor(enqueue), null, 'switches other than the opt-in never start it');

// Opt in: the pass queues a preferences run (weights can't run here).
await runtime.changeImprovementSettings({ scheduleEnabled: true });
const job = await runtime.improvementPassFor(enqueue);
assert.equal(job.payload.mode, 'preferences');
assert.equal(job.payload.trigger, 'scheduled');
assert.ok(job.payload.scheduleConsent);
assert.equal(await runtime.improvementPassFor(enqueue), null, 'one run at a time');
await save('job:' + job.id, { ...job, status: 'running' });
const done = await runtime.improvementJob(job, new AbortController().signal, async () => {});
assert.deepEqual([done.kept, done.version, done.exampleCount], [true, 1, 4]);
assert.equal(trained, 0, 'no weight training was attempted');
assert.equal(generated.at(-1).model.id, ollama.id, 'the model’s own runtime wrote it');
assert.equal(generated.at(-1).brief.examples.length, 4);
await finish(job);
status = await runtime.modelImprovement(modelId);
assert.equal(status.label, 'Learned from 4 replies marked Good');
assert.equal(status.progress.text, 'Learned preferences · Learned from 4 replies marked Good');
assert.match(status.weightsReason, /can’t be tuned/);
assert.equal(status.preferences.current.text, guide);

// A reply in the model's chat gets the guide; the turn records which version.
const send = async request => {
  const turnId = crypto.randomUUID(), parent = (await read())['task:' + chatId].turns.at(-1)?.id ?? null;
  await runConversation({ id: crypto.randomUUID(), taskId: chatId, kind: 'conversation-turn', payload: { request, turnId, parent, mode: 'respond' } },
    new AbortController().signal, async () => {}, { enqueue: async () => null });
  return (await read())['task:' + chatId].turns.find(turn => turn.id === turnId);
};
let turn = await send('Summarise the board review.');
assert.equal(seen.at(-1).learnedPreferences, guide);
assert.equal(turn.preferencesVersion, 1);

// Turn it off from the model page: replies stop using it at once.
status = await runtime.changeModelImprovement(modelId, { preferences: 'off' });
assert.equal(status.preferences.on, false);
turn = await send('Summarise the sales review.');
assert.equal(seen.at(-1).learnedPreferences, undefined);
assert.equal(turn.preferencesVersion, undefined);
status = await runtime.changeModelImprovement(modelId, { preferences: 'on' });
assert.equal(status.preferences.on, true);
await assert.rejects(runtime.changeModelImprovement(modelId, { preferences: 'maybe' }), /Choose whether/);

// Turning the opt-in off while a scheduled run waits: the run is stopped and a stale one is skipped.
const later = { id: crypto.randomUUID(), kind: 'model-improve', status: 'queued', payload: { ...job.payload } };
await runtime.changeImprovementSettings({ scheduleEnabled: false });
assert.equal((await runtime.improvementJob(later, new AbortController().signal, async () => {})).skipped, true);
assert.equal(generated.length, 1, 'a run without current opt-in never reaches the model');

// Improve now on this model, with too few new replies: it says so instead of queueing.
await assert.rejects(runtime.improveNow(modelId, enqueue), /Waiting for more replies marked Good/);
// One new Good reply: Improve now runs the light path (the person asked), even with scheduling off.
await actor.turnFeedback(chatId, turn.id, JSON.stringify({ rating: 'good', at: 99 }));
answer = { text: 'Okay! Here is a guide you will love.' };
const manual = await runtime.improveNow(modelId, enqueue);
const manualJob = (await read())['job:' + manual.jobId];
assert.equal(manualJob.payload.mode, 'preferences');
assert.equal(manualJob.payload.trigger, 'manual');
const beforeRepeat = queued.length;
assert.equal((await runtime.improveNow(modelId, enqueue)).jobId, manualJob.id);
await save('job:' + manualJob.id, { ...manualJob, status:'running' });
assert.equal((await runtime.improveNow(modelId, enqueue)).jobId, manualJob.id);
assert.equal(queued.length, beforeRepeat);
await runtime.improvementJob(manualJob, new AbortController().signal, async () => {});
status = await runtime.modelImprovement(modelId);
assert.equal(status.preferences.current.number, 1, 'a malformed guide never replaces the current one');
assert.match(status.preferences.tried[0].reason, /chatter/);

const ordinaryTask = (await read())['task:' + chatId];
await save('task:' + chatId, { ...ordinaryTask, useModelMemory: false });
turn = await send('Summarise a synthetic private review.');
assert.equal(seen.at(-1).learnedPreferences, undefined);
assert.equal(turn.preferencesVersion, undefined);
assert.equal(turn.privateTurn, true);


// An account-level opt-out is independent of a chat's memory switch.
await save('task:' + chatId, { ...(await read())['task:' + chatId], useModelMemory: true });
memoryAllowed = false;
turn = await send('Summarise a synthetic account-private review.');
assert.equal(seen.at(-1).learnedPreferences, undefined);
assert.equal(turn.preferencesVersion, undefined);
assert.equal(turn.privateTurn, true);
memoryAllowed = true;
await finish(manualJob);

// Use a synthetic MLX account with separate text-only and attachment chats.
// The Project actor records Good ratings, including file-derived follow-ups.
const { collectExamples, improvementGate, runModelImprovement, settingsOf } = await import('../../lib/model-improvement.mjs');
const { preferencesGate } = await import('../../lib/learned-preferences.mjs');
const { deriveModels } = await import('../../lib/model-records.mjs');
const mlx = { id: 'mlx-community/Qwen3-4B-4bit', runtime: 'mlx', revision: 'fixture', context: 8192 };
const base = { base: { fingerprint: 'fixture-base', path: '/synthetic/base' } };
const toolArtifacts = await import('../../lib/tool-artifacts.mjs');
mock.module('../../lib/tool-artifacts.mjs', { namedExports: {
  ...toolArtifacts,
  verifyToolArtifacts: async binding => { assert.deepEqual(binding, base); await duringVerify?.(); },
} });
const weightedId = crypto.randomUUID(), fileOnlyModelId = crypto.randomUUID();
const textId = crypto.randomUUID(), fileId = crypto.randomUUID(), fileOnlyId = crypto.randomUUID();
async function exampleChat(id, namedId, file = false) {
  const reports = Array.from({ length: 12 }, (_, index) => ({ id: crypto.randomUUID(), at: 100 + index,
    request: (file ? 'Synthetic file-derived report ' : 'Synthetic ordinary report ') + index,
    answer: { kind: 'text', text: (file ? 'File-derived answer ' : 'Ordinary answer ') + index } }));
  if (file) reports[0].attachment = { id: crypto.randomUUID(), name: 'synthetic.txt' };
  await save('task:' + id, { id, modelId: namedId, model: mlx, kind: 'conversation', recipeKind: 'general',
    status: 'ready', personalChat: true, turns: reports, taskPlan: { key: 'weighted-test' },
    prepared: { binding: base }, createdAt: 1, request: reports[0].request });
  for (const report of reports) await actor.turnFeedback(id, report.id, JSON.stringify({ rating: 'good', at: report.at }));
}
const modelRecord = (id, source, chatIds) => ({ id, name: 'Synthetic ' + id.slice(0, 6), kind: 'chat', baseModel: mlx,
  recipeKind: 'general', chatIds, createdFromChat: source, createdAt: 1 });
await exampleChat(textId, weightedId);
await exampleChat(fileId, weightedId, true);
await exampleChat(fileOnlyId, fileOnlyModelId, true);
await save('model:' + weightedId, modelRecord(weightedId, textId, [textId, fileId]));
await save('model:' + fileOnlyModelId, modelRecord(fileOnlyModelId, fileOnlyId, [fileOnlyId]));
const snapshot = await read();
assert.equal(snapshot['task:' + fileId].attachmentHistory, true);
assert.ok(snapshot['task:' + fileId].turns.every(turn => turn.feedback.excludedFromTuning));

await assert.rejects(runtime.answerImprovementOffer(weightedId, { answer: 'turn-on' }), /account Settings/);
assert.equal((await runtime.answerImprovementOffer(weightedId, { answer: 'not-now' })).offer, 'not-now');
assert.equal((await runtime.modelImprovement(fileOnlyModelId)).offer, 'ask');
assert.equal(settingsOf(await read()).scheduleConsent, undefined);
assert.equal(await runtime.improvementPassFor(enqueue), null, 'model-scoped action never enables a schedule');

const other = new Project(), otherId = crypto.randomUUID(), otherModel = crypto.randomUUID();
actor = other;
account = 'fixture-second-account';
await exampleChat(otherId, otherModel);
await save('model:' + otherModel, modelRecord(otherModel, otherId, [otherId]));
assert.equal((await runtime.modelImprovement(otherModel)).offer, 'ask');
assert.equal(await runtime.improvementPassFor(enqueue), null);

actor = primary;
account = 'analytics';
await runtime.changeImprovementSettings({ scheduleEnabled: true });
const records = await read();
const { byId } = deriveModels(records, { artifactsOf: () => [] });
const machine = { power: { source: 'ac' }, memoryGB: 32, availableMemoryGB: 12, freeDiskGB: 30 };
const mixed = byId.get(weightedId);
assert.ok(mixed.chatIds.includes(textId));
assert.ok(mixed.chatIds.includes(fileId));
const sources = collectExamples(records, mixed.chatIds);
assert.equal(sources.length, 12);
assert.ok(sources.every(example => example.chatId === textId));
assert.equal(improvementGate({ records, model: mixed, machine }).ready, true);
const light = preferencesGate({ records, model: mixed, machine });
assert.deepEqual([light.ready, light.examples, light.packed], [true, 12, 12]);
const files = byId.get(fileOnlyModelId);
assert.deepEqual([improvementGate({ records, model: files, machine }).examples,
  preferencesGate({ records, model: files, machine }).examples], [0, 0]);

memoryGB = 32;
const weightJob = await runtime.improvementPassFor(enqueue);
assert.ok(weightJob);
assert.doesNotMatch((await runtime.modelImprovement(weightedId)).progress.text, /Learned preferences/);
assert.equal(weightJob.payload.modelRecordId, weightedId);
assert.equal(weightJob.payload.mode, undefined, 'weights are scheduled first where supported');
assert.equal(weightJob.payload.examples, 12);
const beforeWeightsReplay = queued.length;
await sameRun(weightedId, weightJob.id, 'queued');
await save('job:' + weightJob.id, { ...weightJob, status:'running' });
await sameRun(weightedId, weightJob.id, 'running');
assert.equal(queued.length, beforeWeightsReplay);
const activeWeights = await runtime.modelImprovement(weightedId);
assert.equal(activeWeights.state, 'improving');
assert.equal(activeWeights.progress.text, 'Weight tuning · Improving in the background');
assert.equal(activeWeights.preferences.job, null);
assert.equal(activeWeights.preferences.label, 'Waiting for weight tuning to finish');
const abort = new AbortController();
let received = 0;
await assert.rejects(runModelImprovement(weightJob, abort.signal, async () => {}, {
  read,
  model: () => mixed,
  change: async (id, value) => JSON.parse(await actor.improvementChange(id, JSON.stringify(value))),
  train: async (_job, _signal, _progress, { data, examples }) => {
    assert.equal(examples.length, 12);
    assert.ok(examples.every(example => example.chatId === textId));
    const included = [...data.train, ...data.valid, ...data.final.slice(0, -2)];
    received = included.length;
    assert.ok(included.every(example => !JSON.stringify(example).includes('file-derived')));
    abort.abort(Error('Synthetic trainer stopped before performing any training.'));
    return {};
  },
}), /Synthetic trainer stopped/);
assert.ok(received > 0);
assert.equal((await runtime.modelImprovement(weightedId)).current.number, 1);
await finish(weightJob);

memoryGB = 8;
const guideJob = await runtime.improvementPassFor(enqueue);
assert.ok(guideJob);
assert.match((await runtime.modelImprovement(weightedId)).progress.text, /^Learned preferences · /);
assert.deepEqual([guideJob.payload.modelRecordId, guideJob.payload.mode, guideJob.payload.examples], [weightedId, 'preferences', 12]);
answer = { text: guide };
const lightRun = await runtime.improvementJob(guideJob, new AbortController().signal, async () => {});
assert.equal(lightRun.kept, true);
assert.equal(generated.at(-1).brief.examples.length, 12);
assert.ok(!JSON.stringify(generated.at(-1).brief).includes('file-derived'));
assert.equal(trained, 0);

// The smaller supported MLX Mac can learn a guide before enough feedback
// exists for weights. Use the actual status and schedule entry points.
const smallId = crypto.randomUUID(), smallModel = crypto.randomUUID();
await exampleChat(smallId, smallModel);
const smallChat = (await read())['task:' + smallId];
await save('task:' + smallId, {...smallChat, turns:smallChat.turns.slice(0,3)});
await save('model:' + smallModel, modelRecord(smallModel, smallId, [smallId]));
await finish(guideJob);
const smallStatus = await runtime.modelImprovement(smallModel);
assert.equal(smallStatus.weightsSupported, true);
assert.equal(smallStatus.weightsReady, false);
assert.equal(smallStatus.state, 'ready');
assert.equal(smallStatus.label, 'Ready to learn your preferences');
assert.equal(smallStatus.progress.text, 'Learned preferences · Ready to learn your preferences');
assert.equal(smallStatus.weightProgress.text, 'Waiting for 7 more feedback examples');
const smallSummary = (await runtime.improvementSummaries(await read(), [{id:smallModel,kind:'chat',chatIds:[smallId]}]))[smallModel];
assert.equal(smallSummary.progress.text, smallStatus.progress.text);
const fewId = crypto.randomUUID(), fewModel = crypto.randomUUID();
await exampleChat(fewId, fewModel);
const fewChat = (await read())['task:' + fewId];
await save('task:' + fewId, {...fewChat, turns:fewChat.turns.slice(0,2)});
await save('model:' + fewModel, modelRecord(fewModel, fewId, [fewId]));
const beforeGuide = queued.length;
await assert.rejects(requestImprove(fewModel), {status:409, message:/Not enough examples yet/});
assert.equal(queued.length, beforeGuide);

const [initial, repeated] = await Promise.all([requestImprove(smallModel), requestImprove(smallModel)]);
assert.equal(initial.status, 202);
assert.equal(repeated.status, 202);
assert.equal(initial.body.jobId, repeated.body.jobId);
const smallJob = (await read())['job:' + initial.body.jobId];
assert.equal(smallJob.payload.modelRecordId, smallModel);
assert.equal(smallJob.payload.mode, 'preferences');
assert.equal(smallJob.payload.trigger, 'manual');
await sameRun(smallModel, smallJob.id, 'queued');
await assert.rejects(requestImprove(fewModel), {status:409});
await save('job:' + smallJob.id, { ...smallJob, status:'running', stage:'Learning your preferences from 3 replies' });
await sameRun(smallModel, smallJob.id, 'running');
assert.equal(queued.length, beforeGuide + 1);
const activeGuide = await runtime.modelImprovement(smallModel);
assert.equal(activeGuide.state, 'learning');
assert.equal(activeGuide.progress.text, 'Learned preferences · Learning your preferences from 3 replies');
assert.equal(activeGuide.weightProgress.text, 'Waiting for 7 more feedback examples');
assert.equal(activeGuide.examples, 3);

actor = other;
account = 'fixture-second-account';
await assert.rejects(requestImprove(smallModel), {status:404, message:'Model not found.'});
assert.equal(queued.length, beforeGuide + 1);

actor = primary;
account = 'analytics';
await finish(smallJob);
const scheduledSmall = await runtime.improvementPassFor(enqueue);
assert.equal(scheduledSmall.payload.modelRecordId, smallModel);
assert.equal(scheduledSmall.payload.mode, 'preferences');
assert.equal(scheduledSmall.payload.trigger, 'scheduled');
await finish(scheduledSmall);

actor = other;
account = 'fixture-second-account';
assert.equal(settingsOf(await read()).scheduleConsent, undefined);
assert.equal(await runtime.improvementPassFor(enqueue), null, 'the other account remains off');

console.log('Combined consent, guide, weight eligibility and attachment controls passed.');


// Exercise current settings and queued work through the same actor and model route.
{
  actor = new Project();
  memoryAllowed = true;
  answer = { text: guide };
  const { memorySettings, listMemory } = await import('../../lib/memory.mjs');
  const { memoryKey } = await import('../../lib/chat-memory-scope.mjs');
  const own = { id: chatId, kind: 'conversation', recipeKind: 'general', model: ollama, modelId,
    personalChat: true, prepared: { binding: { id: ollama.id } }, taskPlan: { key: 'fixture' }, turns: [] };
  const external = { ...own, id: crypto.randomUUID(), modelId: undefined, model: { ...ollama, id: 'fixture/other' },
    turns: turns.map(turn => ({ ...turn, id: crypto.randomUUID() })) };
  for (const turn of external.turns) turn.memoryScope = memoryKey(external);
  actor.state = JSON.stringify({ memory: { items: [], settings: { learnAcrossModels: true } } });
  await save('task:' + own.id, own);
  await save('task:' + external.id, external);
  for (const turn of external.turns) await actor.turnFeedback(external.id, turn.id, JSON.stringify({ rating: 'good', at: turn.at + 10 }));
  await save('model:' + modelId, { id: modelId, name: 'Review summariser', kind: 'chat', baseModel: ollama, recipeKind: 'general', chatIds: [chatId], createdFromChat: chatId });
  assert.equal((await listMemory()).settings.learnAcrossModels, false, 'an older true is not consent');
  assert.equal((await runtime.modelImprovement(modelId)).preferences.examples, 0);
  assert.equal((await memorySettings({ learnAcrossModels: true })).settings.learnAcrossModels, true);
  const pending = await requestImprove(modelId);
  assert.equal(pending.status, 202);
  const job = (await read())['job:' + pending.body.jobId];
  assert.ok(job.payload.crossModelConsent);
  await memorySettings({ learnAcrossModels: false });
  await memorySettings({ learnAcrossModels: true });
  const before = generated.length;
  await assert.rejects(runtime.improvementJob(job, new AbortController().signal, async () => {}), /Learning across models changed/);
  assert.equal(generated.length, before);
  assert.equal((await runtime.modelImprovement(modelId)).preferences.current, null);
  await finish(job);
}


// Revoke in the asynchronous MLX verification window, after packing four
// shared replies and before handing their text to any generator.
{
  actor = new Project();
  memoryGB = 8;
  const { memorySettings } = await import('../../lib/memory.mjs');
  const { memoryKey } = await import('../../lib/chat-memory-scope.mjs');
  const id = crypto.randomUUID(), own = crypto.randomUUID(), external = crypto.randomUUID();
  await save('task:' + own, { id: own, kind: 'conversation', recipeKind: 'general', model: mlx, modelId: id, personalChat: true,
    prepared: { binding: base }, taskPlan: { key: 'verification' }, turns: [] });
  const other = { id: external, kind: 'conversation', recipeKind: 'general', model: { ...mlx, id: 'fixture/external-mlx' }, personalChat: true,
    turns: turns.map(turn => ({ ...turn, id: crypto.randomUUID() })) };
  for (const turn of other.turns) turn.memoryScope = memoryKey(other);
  await save('task:' + external, other);
  for (const turn of other.turns) await actor.turnFeedback(external, turn.id, JSON.stringify({ rating: 'good', at: turn.at }));
  await save('model:' + id, modelRecord(id, own, [own]));
  await memorySettings({ learnAcrossModels: true });
  assert.equal((await runtime.modelImprovement(id)).preferences.examples, 4);
  const receipt = await requestImprove(id);
  assert.equal(receipt.status, 202);
  const pending = (await read())['job:' + receipt.body.jobId];
  let verified = false;
  duringVerify = async () => { verified = true; await memorySettings({ learnAcrossModels: false }); };
  const before = generated.length;
  await assert.rejects(runtime.improvementJob(pending, new AbortController().signal, async () => {}), /replies for this guide changed/);
  duringVerify = null;
  assert.equal(verified, true);
  assert.equal(generated.length, before, 'revoked examples never reach generation');

  await finish(pending);
  await memorySettings({ learnAcrossModels: true });
  const runtimeAttempt = await requestImprove(id);
  assert.equal(runtimeAttempt.status, 202);
  const runtimeJob = (await read())['job:' + runtimeAttempt.body.jobId];
  const { workspaceChange } = await import('../../lib/account-workspace.mjs');
  let lookedUp = false;
  realMLX = true;
  onRuntimeLookup = async () => {
    lookedUp = true;
    // Same serialization boundary as HTTP settings mutations.
    await workspaceChange(() => memorySettings({ learnAcrossModels: false }));
  };
  const rejected = await runtime.improvementJob(runtimeJob, new AbortController().signal, async () => {}).catch(error => error);
  assert.equal(lookedUp, true, 'revocation happens after asynchronous runtime lookup begins');
  assert.equal(stubLaunches.length, 0, 'rejected input never reaches the synchronous launch');
  assert.match(rejected.message, /replies for this guide changed/);
  onRuntimeLookup = null;
  await finish(runtimeJob);

  await memorySettings({ learnAcrossModels: true });
  const allowed = await requestImprove(id);
  assert.equal(allowed.status, 202);
  const allowedJob = (await read())['job:' + allowed.body.jobId];
  const result = await runtime.improvementJob(allowedJob, new AbortController().signal, async () => {});
  assert.equal(result.kept, true);
  assert.equal(stubLaunches.length, 1);
  assert.equal(stubLaunches[0].examples.length, 4);
  assert.equal(stubLaunches[0].stagedBeforeGuard, false);
  assert.equal(existsSync(stubLaunches[0].run), false, 'the synthetic staging directory was removed');
  realMLX = false;

}

// Change Project state after the worker's final read, within the call that
// hands the reply to the real actor. Successful shared replies and their
// dependent follow-ups are excluded even if the person subsequently clicks Good.
{
  actor = new Project();
  const { memorySettings } = await import('../../lib/memory.mjs');
  const { memoryKey } = await import('../../lib/chat-memory-scope.mjs');
  const target = { id: crypto.randomUUID(), kind: 'conversation', recipeKind: 'general', model: ollama, personalChat: true,
    prepared: { binding: { id: ollama.id } }, turns: [] };
  const source = { ...target, id: crypto.randomUUID(), model: { ...ollama, id: 'fixture/earlier-source' },
    turns: [{ id: crypto.randomUUID(), at: 10, request: 'Redwood turnout figures use kilograms.', answer: { kind: 'text', text: 'Noted.' } }] };
  source.turns[0].memoryScope = memoryKey(source);
  await save('task:' + source.id, source);
  await save('task:' + target.id, target);
  await memorySettings({ learnAcrossModels: true });
  const request = 'Remind me of the Redwood turnout figures.';
  const jobFor = (parent = null, body = request) => ({ id: crypto.randomUUID(), taskId: target.id, kind: 'conversation-turn',
    payload: { request: body, parent, turnId: crypto.randomUUID(), mode: 'respond' } });
  const run = job => runConversation(job, new AbortController().signal, async () => {});
  beforeReplySave = async () => {
    beforeReplySave = null;
    await memorySettings({ learnAcrossModels: false });
  };
  await assert.rejects(run(jobFor()), /Chat memory changed during this reply/);
  assert.ok(seen.at(-1).earlierMessages.some(item => item.chatId === source.id), 'the reply was prepared with shared recall');
  assert.deepEqual((await read())['task:' + target.id].turns, []);
  await memorySettings({ learnAcrossModels: true });
  const approved = jobFor();
  await run(approved);
  await memorySettings({ learnAcrossModels: false });
  const follow = jobFor(approved.payload.turnId, 'Rewrite that reply.');
  await run(follow);
  for (const item of [approved, follow])
    await actor.turnFeedback(target.id, item.payload.turnId, JSON.stringify({ rating: 'good', at: Date.now() }));
  const state = await read();
  assert.ok(state['task:' + target.id].turns.every(turn => turn.sharedMemory === true));
  assert.deepEqual(collectExamples(state, [target.id]), []);
}

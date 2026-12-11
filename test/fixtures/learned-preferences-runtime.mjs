// Learned preferences through the live wiring: the opt-in, the scheduler
// pass on an 8 GB Mac with an Ollama model, the job in its reservation, the
// model page status and changes, and a reply in the model's chat that gets
// the guide. The real Project actor holds the records; the local model and
// the general recipe are stand-ins.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../../src/actor.ts', import.meta.url), 'utf8');
const shimmed = source.replace(/^import \{ Actor, Persisted \} from "terse-sdk\/actor";$/m, 'class Actor {}\nconst Persisted = () => {};\n');
const { outputText } = ts.transpileModule(shimmed, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { Project } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
const actor = new Project();
const read = async () => JSON.parse(await actor.read());
const save = (key, value) => actor.put(key, JSON.stringify(value));
mock.module('../../lib/actors.mjs', { namedExports: {
  state: read, save,
  device: { read: async () => JSON.stringify({ queue: [], history: [] }) },
  project: {
    improvementChange: (...args) => actor.improvementChange(...args), put: (...args) => actor.put(...args),
    chatPins: (...args) => actor.chatPins(...args), chatSummary: (...args) => actor.chatSummary(...args), memoryChange: (...args) => actor.memoryChange(...args),
  },
} });
mock.module('../../lib/personal-accounts.mjs', { namedExports: {
  legacyOwner: 'analytics', accountId: () => 'analytics', reserveConversation: () => {},
  accountMemoryPolicy: () => ({ personal: true, allowed: true, revision: 0 }),
} });
let trained = 0;
mock.module('../../lib/health.mjs', { namedExports: {
  machineFacts: async () => ({ power: { source: 'ac' }, memoryGB: 8, availableMemoryGB: 3, freeDiskGB: 30 }),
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
mock.module('../../lib/conversation-model.mjs', { namedExports: {
  generateText: async (job, model, binding, brief, signal, instructions, format, tokens) => {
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

// Off by default: no pass queues anything, not even the light path.
assert.equal(await runtime.improvementPassFor(enqueue), null);
let status = await runtime.modelImprovement(modelId);
assert.equal(status.supported, true, 'an Ollama model on an 8 GB Mac can still improve');
assert.equal(status.weightsSupported, false);
assert.equal(status.state, 'paused');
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

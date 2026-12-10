// Model records (redesign phase 3): back-fill, create, rename, save and
// delete through the real Project actor (src/actor.ts transpiled without the
// Terse runtime) and the real storage release, on a temporary storage root.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { modelStore, stableModelId, deriveModels } from '../lib/model-records.mjs';
import { recordArtifacts, storageReferenceUpdates } from '../lib/personal-storage.mjs';

async function projectActor() {
  const source = await readFile(new URL('../src/actor.ts', import.meta.url), 'utf8');
  const shimmed = source.replace(/^import \{ Actor, Persisted \} from "terse-sdk\/actor";$/m, 'class Actor {}\nconst Persisted = () => {};\n');
  const { outputText } = ts.transpileModule(shimmed, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  const { Project } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64') + '#' + Math.random());
  return new Project();
}
const exists = async file => { try { await lstat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
async function put(file, text) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); }
const ownerId = 'analytics';
const id = () => crypto.randomUUID();
const mlx = { id: 'mlx-community/Qwen3-4B-4bit', repository: 'mlx-community/Qwen3-4B-4bit', revision: 'r1', runtime: 'mlx' };

async function fixture(t) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'model-lifecycle-')), root = path.join(parent, '.local-lab');
  t.after(() => rm(parent, { recursive: true, force: true }));
  await put(path.join(root, 'models', 'qwen3-4b-mlx', 'weights'), '12345');
  await put(path.join(root, 'finetune', 'run-a', 'adapter', 'adapters.safetensors'), '1234567');
  await put(path.join(root, 'finetune', 'run-a', 'result.json'), 'abc');
  await put(path.join(root, 'finetune', 'run-b', 'adapter', 'adapters.safetensors'), '12345678901');
  await put(path.join(parent, 'outside', 'adapters.safetensors'), 'do not touch');
  const actor = await projectActor();
  const state = async () => JSON.parse(await actor.read());
  let failNext = null;
  const save = async (key, value) => {
    if (failNext?.(key, value)) { failNext = null; throw Error('Simulated crash'); }
    await actor.put(key, JSON.stringify(value));
  };
  const ids = { tuned1: id(), tuned2: id(), quick: id(), tool: id(), report: id(), profile: id(), evil: id() };
  const adapter = run => ({ base: { repository: mlx.repository, path: path.join(root, 'models', 'qwen3-4b-mlx') },
    adapter: { path: path.join(root, 'finetune', run, 'adapter'), files: { 'adapters.safetensors': { sha256: run } } } });
  const chat = (chatId, request, extra = {}) => ({ id: chatId, kind: 'conversation', recipeKind: 'general', request, model: mlx, createdAt: 1000,
    turns: [{ id: id(), request, at: 2000, answer: { kind: 'text', text: 'ok' } }], ...extra });
  const records = {
    ['task:' + ids.tuned1]: chat(ids.tuned1, 'Reply in my tone', { prepared: { selected: 'adapter', binding: adapter('run-a') } }),
    ['task:' + ids.tuned2]: chat(ids.tuned2, 'Another reply', { createdAt: 1500, prepared: { selected: 'adapter', binding: adapter('run-a') } }),
    ['task:' + ids.quick]: chat(ids.quick, 'Plan a workshop'),
    ['task:' + ids.evil]: chat(ids.evil, 'Odd adapter', { prepared: { selected: 'adapter', binding: { adapter: { path: path.join(root, 'finetune', '..', '..', 'outside') } } } }),
    ['task:' + ids.tool]: { id: ids.tool, kind: 'tool', request: 'Answer customer emails', createdAt: 500, model: mlx,
      toolResult: { recipeKind: 'email', name: 'Email replies', createdAt: 600, binding: adapter('run-b') } },
    ['tool:' + ids.tool]: { id: ids.tool, name: 'Email replies', recipeKind: 'email', status: 'ready', binding: adapter('run-b') },
    ['trendTool:' + ids.report]: { id: ids.report, title: 'Hours by month', rangeMode: 'file', createdAt: 700 },
    ['profile:' + ids.profile]: { id: ids.profile, name: 'My writing', kind: 'writing', binding: null, createdAt: 800 },
  };
  for (const [key, value] of Object.entries(records)) await actor.put(key, JSON.stringify(value));
  const storageContext = async () => ({ ownerId, projects: [{ ownerId, records: await state() }], device: { queue: [], active: null, activeReport: null, history: [] } });
  // The same steps as account-workspace forgetChat: keep storage references, then forget.
  const forgetChat = async (chatId, input) => {
    assert.equal(input.confirm, true);
    const current = await state();
    if (current['forgottenChat:' + chatId]) return { deleted: true };
    const keys = ['task:' + chatId, ...Object.keys(current).filter(key => key.startsWith('job:') && current[key].taskId === chatId)];
    for (const [key, value] of Object.entries(storageReferenceUpdates({ ownerId, records: current, sourceKeys: keys, root }))) await save(key, value);
    await actor.forgetConversation(chatId);
    return { deleted: true };
  };
  let clock = 10 * 86400000;
  const store = modelStore({ state, save, storageContext, forgetChat, root, now: () => clock });
  return { root, parent, actor, state, save, store, ids, setClock: value => { clock = value; }, crashOn: fn => { failNext = fn; } };
}

test('existing work is back-filled as models with stable ids, sizes and the storage summary', async t => {
  const f = await fixture(t);
  const first = await f.store.list(), again = await f.store.list();
  assert.deepEqual(first.models.map(model => model.id), again.models.map(model => model.id), 'ids are stable across reads');
  const byKind = Object.fromEntries(first.models.map(model => [model.name, model]));
  const tuned = byKind['Reply in my tone'];
  assert.equal(tuned.id, stableModelId('adapter:run-a'));
  assert.equal(tuned.kind, 'chat');
  assert.equal(tuned.status, 'in-use');
  assert.deepEqual(new Set(tuned.chatIds), new Set([f.ids.tuned1, f.ids.tuned2]));
  assert.equal(tuned.sizeBytes, 10, 'its own adapter and run files');
  assert.equal(tuned.baseModel.id, mlx.id);
  assert.equal(byKind['Email replies'].kind, 'tool');
  assert.equal(byKind['Email replies'].status, 'saved');
  assert.equal(byKind['Email replies'].sizeBytes, 11);
  assert.equal(byKind['Hours by month'].kind, 'report');
  assert.equal(byKind['My writing'].kind, 'profile');
  assert.equal(first.models.some(model => model.chatIds.includes(f.ids.quick)), false, 'a quick chat has no model');
  assert.equal(first.storage.usedBytes, 5 + 7 + 3 + 11);
  assert.ok(Number.isFinite(first.storage.freeBytes));
  // The model's adapter path outside storage is never an artifact.
  const odd = first.models.find(model => model.chatIds.includes(f.ids.evil));
  assert.deepEqual(odd.adapters, []);
  assert.equal(recordArtifacts('task:' + f.ids.evil, (await f.state())['task:' + f.ids.evil], {}, f.root).some(item => item.kind === 'adapter'), false);
  // The lightweight derivation used by /api/state agrees on ids.
  const derived = deriveModels(await f.state(), { root: f.root, artifactsOf: (key, value, records) => recordArtifacts(key, value, records, f.root) });
  assert.deepEqual(derived.models.map(model => model.id).sort(), first.models.map(model => model.id).sort());
});

test('make a model from a chat, rename it, save it, and validate every input', async t => {
  const f = await fixture(t);
  const made = await f.store.create({ chatId: f.ids.quick, name: '  Workshop   planner ' });
  assert.equal(made.name, 'Workshop planner');
  assert.equal(made.status, 'in-use');
  assert.deepEqual(made.chatIds, [f.ids.quick]);
  assert.equal((await f.store.create({ chatId: f.ids.quick, name: 'Workshop planner' })).id, made.id, 'a resend returns the same model');
  await assert.rejects(f.store.create({ chatId: f.ids.quick, name: 'Other' }), error => error.status === 409);
  await assert.rejects(f.store.create({ chatId: f.ids.tuned1, name: 'Again' }), error => error.status === 409 && /already belongs/.test(error.message));
  await assert.rejects(f.store.create({ chatId: '../../etc/passwd', name: 'x' }), error => error.status === 400);
  await assert.rejects(f.store.create({ chatId: id(), name: 'x' }), error => error.status === 404);
  await assert.rejects(f.store.create({ chatId: f.ids.tuned2, name: 'x'.repeat(61) }), error => error.status === 400);
  await assert.rejects(f.store.create({ chatId: f.ids.tuned2, name: 'x', extra: true }), error => error.status === 400);
  // Rename a back-filled model: the id stays, the overlay is stored.
  const tunedId = stableModelId('adapter:run-a');
  const renamed = await f.store.update(tunedId, { name: 'Email tone', purpose: 'Replies to customers' });
  assert.equal(renamed.id, tunedId);
  assert.equal(renamed.name, 'Email tone');
  assert.equal(renamed.purpose, 'Replies to customers');
  assert.equal((await f.store.list()).models.find(model => model.id === tunedId).chatIds.length, 2, 'renaming keeps its chats');
  await assert.rejects(f.store.update(tunedId, {}), error => error.status === 400);
  await assert.rejects(f.store.update(tunedId, { name: 'ok', status: 'saved' }), error => error.status === 400);
  await assert.rejects(f.store.update(tunedId, { name: 'tab\u0001name' }), error => error.status === 400);
  await assert.rejects(f.store.update('../' + tunedId.slice(3), { name: 'x' }), error => error.status === 404);
  await assert.rejects(f.store.update(id(), { name: 'x' }), error => error.status === 404);
  // Save: in use → saved, idempotent.
  assert.equal((await f.store.save(tunedId)).status, 'saved');
  assert.equal((await f.store.save(tunedId)).status, 'saved');
  assert.equal((await f.store.get(tunedId)).name, 'Email tone');
});

test('delete frees the model’s own weights, keeps the shared base and the chats, survives a crash and repeats safely', async t => {
  const f = await fixture(t);
  const tunedId = stableModelId('adapter:run-a');
  // Never while a job for the model is waiting or running.
  const jobId = id();
  await f.actor.put('job:' + jobId, JSON.stringify({ id: jobId, kind: 'conversation-turn', taskId: f.ids.tuned2, status: 'running', stage: 'Responding on this Mac', payload: {} }));
  await assert.rejects(f.store.remove(tunedId, { deleteChats: false }), error => error.status === 409 && /Responding on this Mac/.test(error.message));
  await f.actor.put('job:' + jobId, JSON.stringify({ id: jobId, kind: 'conversation-turn', taskId: f.ids.tuned2, status: 'ready', payload: {} }));
  // The exact space is known before deleting.
  const preview = (await f.store.get(tunedId)).deletePreview;
  assert.equal(preview.keepChats.freedBytes, 10);
  assert.deepEqual(preview.keepChats.kept.map(item => [item.artifactId, item.reason]), [['mlx:qwen3-4b-mlx', 'shared']]);
  const dry = await f.store.remove(tunedId, { deleteChats: false }, { dryRun: true });
  assert.equal(dry.freedBytes, 10);
  assert.equal(await exists(path.join(f.root, 'finetune', 'run-a')), true, 'a dry run changes nothing');
  await assert.rejects(f.store.remove(tunedId, { deleteChats: 'yes' }), error => error.status === 400);
  // Crash after the weights are freed, while the kept chats are being marked.
  f.crashOn(key => key.startsWith('task:'));
  await assert.rejects(f.store.remove(tunedId, { deleteChats: false }), /Simulated crash/);
  assert.equal((await f.state())['model:' + tunedId].status, 'deleting', 'the intent was written first');
  assert.equal(await exists(path.join(f.root, 'finetune', 'run-a')), false);
  const done = await f.store.remove(tunedId, { deleteChats: false });
  assert.equal(done.deleted, true);
  assert.equal(done.freedBytes, 10, 'the exact bytes freed, across the retry');
  assert.deepEqual(done.kept.map(item => item.reason), ['shared'], 'the shared base model is kept and says why');
  assert.deepEqual(new Set(done.chats.kept), new Set([f.ids.tuned1, f.ids.tuned2]));
  assert.equal(await exists(path.join(f.root, 'models', 'qwen3-4b-mlx', 'weights')), true);
  const records = await f.state();
  for (const chatId of [f.ids.tuned1, f.ids.tuned2]) {
    assert.equal(records['task:' + chatId].formerModel.id, tunedId, 'kept chats are marked as no longer having a model');
    const adapterId = recordArtifacts('task:' + chatId, records['task:' + chatId], records, f.root).find(item => item.kind === 'adapter').artifactId;
    assert.equal(records['storageRef:' + adapterId].active, false, 'their tuned weights are released, so they continue with the base model');
  }
  const after = await f.store.list();
  assert.equal(after.models.some(model => model.id === tunedId), false);
  assert.equal(after.models.some(model => model.chatIds.includes(f.ids.tuned1)), false);
  // Repeat: same answer, nothing else freed.
  const repeat = await f.store.remove(tunedId, { deleteChats: false });
  assert.equal(repeat.alreadyDeleted, true);
  assert.equal(repeat.freedBytes, 10);
  await assert.rejects(f.store.get(tunedId), error => error.status === 404);
});

test('delete with chats removes them; tools free their own weights; reports and odd paths stay safe', async t => {
  const f = await fixture(t);
  const made = await f.store.create({ chatId: f.ids.quick, name: 'Workshop planner' });
  const gone = await f.store.remove(made.id, { deleteChats: true });
  assert.deepEqual(gone.chats, { deleted: [f.ids.quick], kept: [] });
  assert.equal(gone.freedBytes, 0, 'the shared base model stays');
  assert.equal((await f.state())['task:' + f.ids.quick], undefined);
  assert.equal((await f.state())['forgottenChat:' + f.ids.quick], true);
  assert.equal(await exists(path.join(f.root, 'models', 'qwen3-4b-mlx', 'weights')), true);
  // A saved tool: its adapter is freed and the tool stops being runnable.
  const toolId = stableModelId('tool:' + f.ids.tool);
  assert.equal((await f.store.get(toolId)).deletePreview.keepChats.freedBytes, 11);
  const tool = await f.store.remove(toolId, {});
  assert.equal(tool.freedBytes, 11);
  assert.equal(await exists(path.join(f.root, 'finetune', 'run-b')), false);
  const records = await f.state();
  assert.equal(records['tool:' + f.ids.tool].status, 'deleted');
  assert.equal(records['tool:' + f.ids.tool].binding, undefined);
  assert.ok(records['task:' + f.ids.tool], 'the tool’s saved task data is a separate choice and stays');
  // A monthly report has no weights of its own.
  const report = await f.store.remove(stableModelId('report:' + f.ids.report), {});
  assert.equal(report.freedBytes, 0);
  assert.ok((await f.state())['trendTool:' + f.ids.report].deletedAt);
  // An adapter path outside storage is never deleted.
  const odd = (await f.store.list()).models.find(model => model.chatIds.includes(f.ids.evil));
  await f.store.remove(odd.id, { deleteChats: true });
  assert.equal(await readFile(path.join(f.parent, 'outside', 'adapters.safetensors'), 'utf8'), 'do not touch');
  // The tuned chat model and the profile are untouched.
  assert.deepEqual((await f.store.list()).models.map(model => model.name).sort(), ['My writing', 'Reply in my tone']);
  assert.equal(await exists(path.join(f.root, 'finetune', 'run-a')), true);
});

test('in-use models idle for a week are counted for the reminder, never deleted', async t => {
  const f = await fixture(t);
  f.setClock(2000 + 8 * 86400000);
  const listed = await f.store.list();
  const tunedId = stableModelId('adapter:run-a');
  const odd = listed.models.find(model => model.chatIds.includes(f.ids.evil));
  assert.deepEqual(new Set(listed.unsavedReminder.ids), new Set([tunedId, odd.id]), 'only in-use models');
  assert.equal(listed.unsavedReminder.bytes, 10);
  f.setClock(2000 + 6 * 86400000);
  assert.equal((await f.store.list()).unsavedReminder.count, 0, 'not before a week');
  f.setClock(2000 + 8 * 86400000);
  assert.equal(await exists(path.join(f.root, 'finetune', 'run-a')), true);
  await f.store.save(tunedId);
  assert.deepEqual((await f.store.list()).unsavedReminder.ids, [odd.id], 'a saved model needs no reminder');
});

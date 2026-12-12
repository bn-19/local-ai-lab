// Compacting older chats (memory layer 2, lib/memory-archive.mjs): with the
// setting on, a chat not used for keepChatsDays is replaced by a summary and
// its good exchanges, which every model keeps learning from. Private chats,
// chats with memory off and busy chats are never compacted, and nothing is
// deleted unless what is kept was saved first. Nothing here runs a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { archiveView, compactionPlan, compactChats, verifyCompactionPreview, chatSignature, chatDigest, compactionSettings, DAY_MS } from '../lib/memory-archive.mjs';
import { collectExamples, learningChatIds, sourceChatIdsOf, ARCHIVE_SOURCE } from '../lib/model-improvement.mjs';
import { defaultSettings } from '../lib/memory.mjs';
import { memoryKey } from '../lib/chat-memory-scope.mjs';
import { openWorkspace, sealWorkspace } from '../lib/workspace-archive.mjs';
import { workspaceRecords } from '../lib/workspace-records.mjs';

async function actors() {
  const source = await readFile(new URL('../src/actor.ts', import.meta.url), 'utf8');
  const shimmed = source.replace(/^import \{ Actor, Persisted \} from "terse-sdk\/actor";$/m, 'class Actor {}\nconst Persisted = () => {};\n');
  const { outputText } = ts.transpileModule(shimmed, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  return import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64') + '#' + Math.random());
}
const id = () => crypto.randomUUID();
const NOW = 400 * DAY_MS;
const model = { id: 'qwen3-4b', runtime: 'mlx', revision: 'r4' };
const good = (request, text, at) => ({ id: id(), at, request, answer: { kind: 'text', text }, feedback: { rating: 'good', at } });
const plain = (request, text, at) => ({ id: id(), at, request, answer: { kind: 'text', text } });
function chat({ daysAgo, turns, ...rest }) {
  const at = NOW - daysAgo * DAY_MS;
  return { id: id(), kind: 'conversation', recipeKind: 'general', personalChat: true, model, createdAt: at,
    turns: turns ?? [good('Draft a note to Sam', 'Hi Sam, Friday works.', at), plain('Thanks', 'Anytime.', at + 1)], ...rest };
}
const asRecords = (...tasks) => Object.fromEntries(tasks.map(task => ['task:' + task.id, task]));
const on = (records, days = 30) => ({ ...records, memory: { items: [], settings: { ...defaultSettings(), compactOlderChats: true, compactConsent: id(), keepChatsDays: days } } });

test('compacting is off by default and keeps chats whole for 30 days', () => {
  assert.equal(defaultSettings().compactOlderChats, false);
  assert.deepEqual(compactionSettings({}), { compactOlderChats: false, keepChatsDays: 30 });
  assert.equal(compactionSettings({ memory: { settings: { keepChatsDays: 3 } } }).keepChatsDays, 30, 'out of range falls back to the default');
});

test('even an empty plan is confirmed only in the workspace that created it', () => {
  const policy = { personal: true, allowed: true, revision: 0, owner: id() };
  const preview = archiveView({}, { now: NOW, policy }).preview;
  assert.deepEqual(verifyCompactionPreview({}, preview.token, { now: NOW, policy }), []);
  assert.throws(() => verifyCompactionPreview({}, preview.token, { now: NOW, policy: { ...policy, owner: id() } }), /preview changed/);
});

test('only older chats with memory on are planned, and each keeps its good exchanges and a summary', () => {
  const old = chat({ daysAgo: 45 });
  const recent = chat({ daysAgo: 5 });
  const hidden = chat({ daysAgo: 90, useModelMemory: false });
  const attached = chat({ daysAgo: 90, attachmentHistory: true });
  const busy = chat({ daysAgo: 90 });
  const records = on({ ...asRecords(old, recent, hidden, attached, busy), ['job:' + id()]: { taskId: busy.id, status: 'running', kind: 'chat-summary' } });
  const plan = compactionPlan(records, { now: NOW });
  assert.deepEqual(plan.map(item => item.chatId), [old.id]);
  assert.deepEqual(plan[0].examples.map(example => example.request), ['Draft a note to Sam'], 'only the reply rated Good is kept');
  assert.equal(plan[0].digest.turnCount, 2);
  assert.deepEqual(plan[0].digest.asked, ['Draft a note to Sam', 'Thanks']);
  assert.equal(plan[0].signature, chatSignature(old, records));
  assert.deepEqual(compactionPlan(records, { now: NOW, policy: { personal: true, allowed: false } }), [], 'account memory off: nothing');
});

test('a private reply is never copied into the summary', () => {
  const task = chat({ daysAgo: 60, turns: [{ ...plain('My bank PIN is…', 'Noted.', 1), privateTurn: true }, plain('Plan a trip', 'Day 1…', 2)] });
  assert.deepEqual(chatDigest(task).asked, ['Plan a trip']);
});

async function world(task, initial = on(asRecords(task))) {
  const { Project } = await actors();
  const project = new Project();
  project.state = JSON.stringify(initial);
  const read = async () => JSON.parse(await project.read());
  const change = input => project.archiveChange(JSON.stringify(input)).then(JSON.parse);
  const deps = { now: () => NOW, policy: { personal: true, allowed: true }, read, change, retain: async () => {}, cleanup: async () => {} };
  const preview = async () => archiveView(await read(), { now: NOW }).preview.token;
  return { project, read, change, deps, preview };
}

test('only attributable current-scope material survives in the title, excerpts and kept replies', async () => {
  const task = chat({ daysAgo: 65 });
  const disabled = 'modelMemory:' + 'a'.repeat(64);
  const current = memoryKey(task);
  task.title = 'Disabled scope title';
  task.summaries = [{ text: 'Disabled scope rolling summary' }];
  task.turns = [
    { ...good('Disabled scope request', 'Disabled scope reply', task.createdAt + 1), memoryScope: disabled },
    good('Ambiguous unstamped request', 'Ambiguous unstamped reply', task.createdAt + 2),
    { ...good('Approved inventory', 'Approved answer', task.createdAt + 3), memoryScope: current },
    { ...good('Shared derived request', 'Shared derived reply', task.createdAt + 4), memoryScope: current, sharedMemory: true },
  ];
  const seed = on({ ...asRecords(task), [disabled]: { enabled: false }, [current]: { enabled: true } });
  const w = await world(task, seed);
  const plan = compactionPlan(seed, { now: NOW });
  assert.equal(plan[0].digest.title, 'Approved inventory');
  assert.deepEqual(plan[0].digest.asked, ['Approved inventory']);
  assert.deepEqual(plan[0].digest.summaries, []);
  assert.deepEqual(plan[0].examples.map(example => example.response), ['Approved answer']);
  await compactChats({ manual: true, previewToken: await w.preview() }, w.deps);
  const saved = await w.read();
  assert.doesNotMatch(JSON.stringify(saved.memoryArchive), /Disabled scope|Ambiguous unstamped|Shared derived/);
  assert.equal(saved['forgottenChat:' + task.id], true);

  const stale = await world(task, seed);
  const stopped = await compactChats({ manual: true, previewToken: await stale.preview() }, { ...stale.deps,
    retain: () => stale.project.put(current, JSON.stringify({ enabled: false, revision: 2 })),
  });
  assert.deepEqual(stopped, { compacted: 0, skipped: 1 });
  assert.equal((await stale.read())['task:' + task.id].kind, 'conversation');
  assert.deepEqual((await stale.read()).memoryArchive.chats, []);

  const revoked = await world(task, seed);
  let allowed = true;
  const refused = await compactChats({ manual: true, previewToken: await revoked.preview() }, { ...revoked.deps,
    readPolicy: async () => ({ personal: true, allowed }),
    retain: async () => { allowed = false; },
  });
  assert.deepEqual(refused, { compacted: 0, skipped: 1 });
  assert.equal((await revoked.read())['task:' + task.id].kind, 'conversation');
});

test('stale preview and stale actor-side source never delete a chat', async () => {
  const task = chat({ daysAgo: 55 });
  const w = await world(task);
  const previewToken = await w.preview();
  await w.project.turnFeedback(task.id, task.turns[0].id, JSON.stringify({ rating: null }));
  await assert.rejects(compactChats({ manual: true, previewToken }, w.deps), /preview changed/);
  assert.equal((await w.read())['task:' + task.id].kind, 'conversation');
  assert.equal((await w.read()).memoryArchive, undefined);

  const reviewed = await w.preview();
  const deps = { ...w.deps, retain: async () => {
    await w.project.put('task:' + task.id, JSON.stringify({ ...(await w.read())['task:' + task.id], useModelMemory: false }));
  } };
  assert.deepEqual(await compactChats({ manual: true, previewToken: reviewed }, deps), { compacted: 0, skipped: 1 });
  const saved = await w.read();
  assert.equal(saved['task:' + task.id].useModelMemory, false);
  assert.equal(saved.memoryArchive.chats.length, 0);
});

test('archive and tombstone commit once, with cleanup replay after interruption', async () => {
  const task = chat({ daysAgo: 55 });
  task.title = 'Unverified title';
  task.summaries = [{ text: 'Private rolling summary' }];
  task.turns.push({ ...plain('Private request', 'Private response', task.createdAt + 2), privateTurn: true });
  const w = await world(task);
  const previewToken = await w.preview();
  const refusedCleanup = { ...w.deps, cleanup: async () => { throw Error('Synthetic interruption'); } };
  assert.deepEqual(await compactChats({ manual: true, previewToken }, refusedCleanup), { compacted: 1, skipped: 0 });
  let saved = await w.read();
  assert.equal(saved['task:' + task.id], undefined);
  assert.equal(saved['forgottenChat:' + task.id], true);
  assert.deepEqual(saved.memoryArchive.cleanupChatIds, [task.id]);
  assert.doesNotMatch(JSON.stringify(saved.memoryArchive), /Unverified title|Private rolling|Private request/);
  const cleaned = [];
  await compactChats({}, { ...w.deps, cleanup: async id => cleaned.push(id) });
  assert.deepEqual(cleaned, [task.id]);
  saved = await w.read();
  assert.equal(saved.memoryArchive.examples.length, 1);
  assert.deepEqual(saved.memoryArchive.cleanupChatIds, []);
  await assert.rejects(compactChats({ manual: true, previewToken }, w.deps), /preview changed/);
});

test('Delete all clears archive contents and preserves pending device cleanup', async () => {
  const task = chat({ daysAgo: 55 });
  const w = await world(task);
  await compactChats({ manual: true, previewToken: await w.preview() }, { ...w.deps, cleanup: async () => { throw Error('Synthetic interruption'); } });
  await w.project.memoryChange(JSON.stringify({ action: 'clear' }));
  const saved = await w.read();
  assert.deepEqual(saved.memoryArchive.chats, []);
  assert.deepEqual(saved.memoryArchive.examples, []);
  assert.deepEqual(saved.memoryArchive.cleanupChatIds, [task.id]);
});

test('an interrupted legacy archive is replaced from live evidence, never from withdrawn feedback', async () => {
  const task = chat({ daysAgo: 55 });
  task.turns[0].feedback.rating = null;
  const seed = on(asRecords(task));
  seed.memoryArchive = { chats: [{ chatId: task.id, title: 'Copy from interrupted pass' }],
    examples: [{ id: 'a'.repeat(32), source: 'good', chatId: task.id, request: 'Withdrawn Good', response: 'Not eligible' }] };
  const w = await world(task, seed);
  assert.equal(archiveView(await w.read(), { now: NOW }).chats.length, 0);
  const exported = workspaceRecords(await w.read()).records;
  assert.equal(exported.memoryArchive.examples.length, 0, 'the encrypted export record has only the live source');
  await compactChats({ manual: true, previewToken: await w.preview() }, w.deps);
  const end = await w.read();
  assert.equal(end.memoryArchive.examples.length, 0);
  assert.equal(end.memoryArchive.chats.length, 1);
  assert.equal(end['forgottenChat:' + task.id], true);
});

test('a corrected exchange containing an edit carries current edit consent through archive and commit', async () => {
  const consent = id(), task = chat({ daysAgo: 55 });
  task.turns[0].feedback.rating = 'needs-work';
  task.turns[1].feedback = { rating: 'good', edited: { text: 'Synthetic edited response', at: task.createdAt + 2, consent } };
  const seed = on(asRecords(task));
  seed.improvementSettings = { paused: false, scheduleConsent: id(), editConsent: consent };
  const w = await world(task, seed);
  await compactChats({ manual: true, previewToken: await w.preview() }, w.deps);
  const snapshot = await w.read();
  const corrected = snapshot.memoryArchive.examples.find(example => example.source === 'corrected');
  assert.equal(corrected.editDerived, true);
  assert.equal(corrected.consent, consent);
  assert.equal(collectExamples(snapshot, [task.id]).find(example => example.id === corrected.id)?.editConsent, consent);
  const promote = () => w.project.improvementChange(id(), JSON.stringify({
    action: 'promote', startVersion: 1, sourceChatIds: [ARCHIVE_SOURCE],
    archiveSources: [{ id: corrected.id, chatId: task.id, editConsent: consent }],
    attempt: { at: NOW, outcome: 'promoted', jobId: 'job' }, version: { number: 2, jobId: 'job', status: 'kept', binding: {} },
  })).then(JSON.parse);
  assert.equal((await promote()).conflict, undefined);
  await w.project.put('improvementSettings', JSON.stringify({ paused: false, scheduleConsent: seed.improvementSettings.scheduleConsent }));
  assert.deepEqual(collectExamples(await w.read(), [task.id]), []);
  assert.equal((await promote()).conflict, 'sources');
});

test('older archive schemas do not re-export unproved digest text or examples', () => {
  const chatId = id();
  const records = { memoryArchive: {
    chats: [{ chatId, schemaVersion: 2, title: 'Unproved title', asked: ['Unproved request'] }],
    examples: [{ id: 'b'.repeat(32), request: 'Unproved request', response: 'Unproved reply', source: 'good', chatId }],
  } };
  const exported = workspaceRecords(records).records.memoryArchive;
  assert.equal(exported.chats[0].title, 'Older chat');
  assert.deepEqual(exported.chats[0].asked, []);
  assert.deepEqual(exported.examples, []);
});

test('older chats travel in an authenticated encrypted archive and restored examples cannot teach', async () => {
  const chatId = id(), turnId = id();
  const input = { memoryArchive: { chats: [{ chatId, schemaVersion: 3, title: 'Note to Sam', recipeKind: 'general', modelId: id(), lastAt: 5, turnCount: 2, asked: ['Draft a note'], summaries: [] }],
    examples: [{ id: 'b'.repeat(32), request: 'Draft a note', response: 'Hi Sam.', source: 'edited', consent: 'local', chatId, turnId, at: 5 }] } };
  const mapped = new Map();
  const map = value => { if (!mapped.has(value)) mapped.set(value, id()); return mapped.get(value); };
  const exported = workspaceRecords(input).records;
  const passphrase = 'synthetic archive phrase';
  const sealed = await sealWorkspace({ records: exported }, new Map(), passphrase);
  let opened;
  let records;
  try {
    await assert.rejects(openWorkspace(sealed.handle, 'incorrect phrase'), /passphrase is incorrect/);
    opened = await openWorkspace(sealed.handle, passphrase);
    records = workspaceRecords(opened.manifest.records, { map, importing: true }).records;
  } finally {
    await opened?.plain.close();
    await sealed.handle.close();
  }
  assert.equal(records.memoryArchive.chats[0].chatId, mapped.get(chatId));
  assert.equal(records.memoryArchive.chats[0].modelId, null);
  assert.equal(records.memoryArchive.examples[0].chatId, mapped.get(chatId));
  assert.equal(records.memoryArchive.examples[0].turnId, mapped.get(turnId));
  assert.equal('consent' in records.memoryArchive.examples[0], false);
  assert.equal(records.memoryArchive.examples[0].editDerived, true);
  assert.equal(records.memoryArchive.chats[0].imported, true);
  assert.notEqual(records.memoryArchive.examples[0].id, input.memoryArchive.examples[0].id);
  const { Project } = await actors();
  const target = new Project();
  target.state = JSON.stringify(input);
  await target.workspaceRestore('begin', 'restore', 'receipt', '{}');
  await target.workspaceRestore('commit', 'restore', 'receipt', JSON.stringify(records));
  const saved = JSON.parse(await target.read());
  const restoredChat = archiveView(saved, { now: NOW }).chats.find(chat => chat.chatId === mapped.get(chatId));
  assert.equal(restoredChat.title, 'Note to Sam');
  assert.equal(restoredChat.keptExamples, 1, 'the destination’s existing copy cannot take the restored example ID');
  assert.deepEqual(collectExamples(saved, [mapped.get(chatId)]), []);
});

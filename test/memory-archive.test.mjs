// Compacting older chats (memory layer 2, lib/memory-archive.mjs): with the
// setting on, a chat not used for keepChatsDays is replaced by a summary and
// its good exchanges, which every model keeps learning from. Private chats,
// chats with memory off and busy chats are never compacted, and nothing is
// deleted unless what is kept was saved first. Nothing here runs a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { compactionPlan, compactChats, chatSignature, chatDigest, compactionSettings, DAY_MS } from '../lib/memory-archive.mjs';
import { collectExamples, learningChatIds, sourceChatIdsOf, fromOtherModel, ARCHIVE_SOURCE } from '../lib/model-improvement.mjs';
import { defaultSettings } from '../lib/memory.mjs';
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
const on = (records, days = 30) => ({ ...records, memory: { items: [], settings: { ...defaultSettings(), compactOlderChats: true, keepChatsDays: days } } });

test('compacting is off by default and keeps chats whole for 30 days', () => {
  assert.equal(defaultSettings().compactOlderChats, false);
  assert.deepEqual(compactionSettings({}), { compactOlderChats: false, keepChatsDays: 30 });
  assert.equal(compactionSettings({ memory: { settings: { keepChatsDays: 3 } } }).keepChatsDays, 30, 'out of range falls back to the default');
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
  assert.equal(plan[0].signature, chatSignature(old));
  assert.deepEqual(compactionPlan(records, { now: NOW, policy: { personal: true, allowed: false } }), [], 'account memory off: nothing');
});

test('a private reply is never copied into the summary', () => {
  const task = chat({ daysAgo: 60, turns: [{ ...plain('My bank PIN is…', 'Noted.', 1), privateTurn: true }, plain('Plan a trip', 'Day 1…', 2)] });
  assert.deepEqual(chatDigest(task).asked, ['Plan a trip']);
});

test('a pass keeps first and deletes after; a chat that changed or was not kept is left alone', async () => {
  const first = chat({ daysAgo: 60 }), second = chat({ daysAgo: 50 });
  const records = on(asRecords(first, second));
  const calls = [];
  const deps = {
    now: () => NOW, policy: { personal: true, allowed: true }, read: async () => records,
    change: async input => { calls.push(['change', input.action, input.chat?.chatId]); return input.action === 'pass' ? {} : { archived: input.chat.chatId === first.id }; },
    forgetChat: async (chatId, input) => { calls.push(['forget', chatId, input.compacted]); return { deleted: true }; },
  };
  assert.deepEqual(await compactChats({ manual: true }, deps), { compacted: 1, skipped: 1 });
  assert.deepEqual(calls, [['change', 'archive-chat', first.id], ['forget', first.id, true], ['change', 'archive-chat', second.id], ['change', 'pass', undefined]],
    'the second chat was not kept, so it is not deleted');

  calls.length = 0;
  assert.equal((await compactChats({}, { ...deps, read: async () => ({ ...records, memory: { items: [], settings: {} } }) })).reason, 'off');
  assert.equal((await compactChats({}, { ...deps, read: async () => ({ ...records, memoryArchive: { lastPassAt: NOW - 1000 } }) })).reason, 'interval');
  assert.equal((await compactChats({ manual: true }, { ...deps, read: async () => ({ ...records, ['job:' + id()]: { kind: 'model-improve', status: 'running' } }) })).reason, 'busy');
  assert.deepEqual(calls, [], 'nothing changes when it does not run');
});

test('a model keeps learning from its own compacted chats; another model only with consent and only scoped replies', () => {
  const smallModel = { id: id(), kind: 'chat', recipeKind: 'general', chatIds: [], chats: [] };
  const live = chat({ daysAgo: 1, turns: [good('Plan my week', 'Monday: …', NOW)] });
  smallModel.chatIds = [live.id]; smallModel.chats = [{ id: live.id, recipeKind: 'general' }];
  const mineId = id(), otherId = id();
  const kept = (chatId, letter, request, extra = {}) => ({ id: letter.repeat(32), request, response: 'Done.', source: 'good', chatId, turnId: id(), at: 5, ...extra });
  const records = {
    ...asRecords(live), ['forgottenChat:' + mineId]: true, ['forgottenChat:' + otherId]: true,
    memoryArchive: { chats: [{ chatId: mineId, recipeKind: 'general', modelId: smallModel.id, lastAt: 6 }, { chatId: otherId, recipeKind: 'general', modelId: id(), lastAt: 5 }],
      examples: [kept(mineId, 'a', 'Draft a note to Sam'), kept(otherId, 'b', 'Scoped reply', { scoped: true }), kept(otherId, 'c', 'Older unscoped reply')] },
  };
  const requests = recs => collectExamples(recs, learningChatIds(recs, smallModel), undefined, { model: smallModel }).map(example => example.request);
  assert.deepEqual(learningChatIds(records, smallModel), [live.id, mineId], 'without consent: own live and own compacted chats');
  assert.deepEqual(requests(records), ['Plan my week', 'Draft a note to Sam']);

  const shared = { ...records, memory: { items: [], settings: { learnAcrossModels: true, learnAcrossModelsConsent: id() } } };
  assert.deepEqual(learningChatIds(shared, smallModel), [live.id, mineId, otherId]);
  assert.deepEqual(requests(shared), ['Plan my week', 'Draft a note to Sam', 'Scoped reply'], 'another model’s unscoped reply never teaches');

  const examples = collectExamples(shared, learningChatIds(shared, smallModel), undefined, { model: smallModel });
  assert.deepEqual(sourceChatIdsOf(examples), [live.id, ARCHIVE_SOURCE]);
  assert.deepEqual(examples.map(example => fromOtherModel(example, smallModel)), [false, false, true]);
  assert.equal(collectExamples(records, [mineId], { personal: true, allowed: false }).length, 0, 'account memory off: kept exchanges are not used');
  const edited = { ...records, memoryArchive: { ...records.memoryArchive, examples: [{ ...records.memoryArchive.examples[0], source: 'edited', consent: 'old' }] } };
  assert.equal(collectExamples(edited, [mineId]).length, 0, 'a kept edit counts only while its permission stands');
});

test('the store keeps a chat only if it is unchanged, never a private one, and deletes on request', async () => {
  const { Project } = await actors();
  const project = new Project();
  const task = chat({ daysAgo: 60 });
  project.state = JSON.stringify(asRecords(task));
  const [item] = compactionPlan(on(asRecords(task)), { now: NOW });
  const archive = input => project.archiveChange(JSON.stringify(input)).then(JSON.parse);

  assert.deepEqual(await archive({ action: 'archive-chat', chat: item.digest, examples: item.examples, signature: 'stale' }), { archived: false, reason: 'changed' });
  assert.equal(JSON.parse(project.state).memoryArchive?.chats?.length ?? 0, 0);
  assert.equal((await archive({ action: 'archive-chat', chat: item.digest, examples: item.examples, signature: item.signature })).archived, true);
  await project.forgetConversation(task.id);
  let saved = JSON.parse(project.state);
  assert.equal(saved['task:' + task.id], undefined);
  assert.equal(saved.memoryArchive.examples.length, 1);
  await assert.rejects(project.put('memoryArchive', '{}'), /own endpoint/);

  // A run that learned from kept exchanges can name the archive as its source.
  const promote = sourceChatIds => project.improvementChange(id(), JSON.stringify({ action: 'promote', startVersion: 1, sourceChatIds,
    attempt: { at: 1, outcome: 'promoted', jobId: 'j' }, version: { number: 2, jobId: 'j', status: 'kept', binding: {} } })).then(JSON.parse);
  assert.equal((await promote([ARCHIVE_SOURCE])).conflict, undefined);

  await archive({ action: 'delete-example', id: item.examples[0].id });
  assert.equal(JSON.parse(project.state).memoryArchive.examples.length, 0);
  assert.equal((await promote([ARCHIVE_SOURCE])).conflict, 'sources', 'nothing kept: the archive is no longer a valid source');
  await archive({ action: 'delete-chat', chatId: task.id });
  saved = JSON.parse(project.state);
  assert.deepEqual([saved.memoryArchive.chats.length, saved.memoryArchive.examples.length], [0, 0]);

  const hidden = chat({ daysAgo: 60, useModelMemory: false });
  project.state = JSON.stringify(asRecords(hidden));
  assert.deepEqual(await archive({ action: 'archive-chat', chat: chatDigest(hidden), examples: [], signature: chatSignature(hidden) }), { archived: false, reason: 'private' });
});

test('older chats travel with a workspace archive, with new ids and without this Mac’s edit permission', () => {
  const chatId = id(), turnId = id();
  const input = { memoryArchive: { chats: [{ chatId, title: 'Note to Sam', recipeKind: 'general', modelId: id(), lastAt: 5, turnCount: 2, asked: ['Draft a note'], summaries: [] }],
    examples: [{ id: 'b'.repeat(32), request: 'Draft a note', response: 'Hi Sam.', source: 'edited', consent: 'local', chatId, turnId, at: 5 }] } };
  const mapped = new Map();
  const map = value => { if (!mapped.has(value)) mapped.set(value, id()); return mapped.get(value); };
  const { records } = workspaceRecords(input, { map, importing: true });
  assert.equal(records.memoryArchive.chats[0].chatId, mapped.get(chatId));
  assert.equal(records.memoryArchive.chats[0].modelId, null);
  assert.equal(records.memoryArchive.examples[0].chatId, mapped.get(chatId));
  assert.equal(records.memoryArchive.examples[0].turnId, mapped.get(turnId));
  assert.equal('consent' in records.memoryArchive.examples[0], false);
  assert.equal(records.memoryArchive.examples[0].scoped, false, 'other models need new consent on this Mac');
});

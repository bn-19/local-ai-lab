// Memory is one store per person, not per model: a model the person switches
// to recalls their earlier chats and learns from the replies they rated,
// edited or pinned with any other model. Only the model's own improvement
// record (versions, example ids, scores) stays with it. Nothing here runs a
// model or touches the actors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectExamples, learningChatIds } from '../lib/model-improvement.mjs';
import { recallCandidates } from '../lib/history-recall.mjs';
import { memoryKey } from '../lib/chat-settings.mjs';
import { defaultSettings } from '../lib/memory.mjs';

const id = () => crypto.randomUUID();
const big = { id: 'qwen3-4b', runtime: 'mlx', revision: 'r4' };
const small = { id: 'qwen3-1.7b', runtime: 'mlx', revision: 'r17' };

function chat(model, { recipeKind = 'general', turns = [], at = 1, ...rest } = {}) {
  return { id: id(), kind: 'conversation', recipeKind, personalChat: true, model, createdAt: at, turns, ...rest };
}
const good = (request, text, at) => ({ id: id(), at, request, answer: { kind: 'text', text }, feedback: { rating: 'good', at } });
const consent = id();
const shared = { memory: { items: [], settings: { learnAcrossModels: true, learnAcrossModelsConsent: consent } } };
const asRecords = (...tasks) => Object.fromEntries(tasks.map(task => ['task:' + task.id, task]));
const modelOf = (...tasks) => ({ id: id(), kind: 'chat', chatIds: tasks.map(task => task.id), chats: tasks.map(task => ({ id: task.id, recipeKind: task.recipeKind })) });

test('learning across models is off, including unstamped true settings from an older build', () => {
  assert.equal(defaultSettings().learnAcrossModels, false);
  const own = chat(small), earlier = chat(big);
  const records = asRecords(own, earlier);
  for (const settings of [{}, { learnAcrossModels: true }]) {
    assert.deepEqual(learningChatIds({ ...records, memory: { settings } }, modelOf(own)), [own.id]);
  }
});

test('a model learns from its own chats first, then the person’s other chats of the same kind, newest first', () => {
  const mine = chat(small, { at: 1 });
  const older = chat(big, { at: 2, turns: [good('Draft a status note', 'Short note.', 2)] });
  const newer = chat(big, { at: 3, turns: [good('Plan my week', 'Monday: …', 9)] });
  const email = chat(big, { recipeKind: 'email', at: 4 });
  const profile = chat(big, { at: 5, personalProfile: { id: id(), name: 'Work' } });
  const gone = chat(big, { at: 6 });
  const records = { ...shared, ...asRecords(mine, older, newer, email, profile, gone), ['forgottenChat:' + gone.id]: true };
  const model = modelOf(mine);
  assert.deepEqual(learningChatIds(records, model), [mine.id, newer.id, older.id],
    'other general chats are added; email, personal-profile and deleted chats are not');

  records.memory = { items: [], settings: { learnAcrossModels: false } };
  assert.deepEqual(learningChatIds(records, model), [mine.id], 'off: only the model’s own chats');
  assert.deepEqual(learningChatIds(asRecords(mine), { ...model, kind: 'tool' }), [mine.id], 'tools and reports keep their own chats');
});

test('switching from the 4B to the 1.7B keeps the Good replies as examples, but never a private chat’s', () => {
  const before = chat(big, { at: 1, turns: [good('Summarise this memo', 'Three bullet points.', 1), good('Reply to Sam', 'Thanks Sam, Friday works.', 2)] });
  const hidden = chat(big, { at: 2, useModelMemory: false, turns: [good('Private plan', 'Secret answer.', 3)] });
  const after = chat(small, { at: 3, turns: [good('Name ideas', 'Ember, Slate.', 4)] });
  for (const turn of before.turns) turn.memoryScope = memoryKey(before);
  const records = { ...shared, ...asRecords(before, hidden, after) };
  const smallModel = modelOf(after);

  const examples = collectExamples(records, learningChatIds(records, smallModel), undefined, { model: smallModel });
  assert.deepEqual(examples.map(example => example.request).sort(), ['Name ideas', 'Reply to Sam', 'Summarise this memo']);
  assert.ok(examples.every(example => example.chatId !== hidden.id), 'a private chat never becomes an example');
  assert.deepEqual(new Set(examples.map(example => example.chatId)), new Set([before.id, after.id]), 'each example keeps its source chat');

  records.memory = { items: [], settings: { learnAcrossModels: false } };
  assert.deepEqual(collectExamples(records, learningChatIds(records, smallModel), undefined, { model: smallModel }).map(example => example.request), ['Name ideas']);
});

test('recall reaches chats of another model, never chats or turns whose memory is off', () => {
  const current = chat(small, { at: 10 });
  const other = chat(big, { at: 1 });
  other.turns.push({ id: id(), at: 1, request: 'We booked the Alder hall for the launch.', answer: { kind: 'text', text: 'Noted.' }, memoryScope: memoryKey(other) });
  const muted = chat(big, { at: 2 });
  muted.turns.push({ id: id(), at: 2, request: 'Muted venue: the Birch room.', answer: { kind: 'text', text: 'ok' }, memoryScope: memoryKey(muted) });
  const privateOne = chat(big, { at: 3, useModelMemory: false });
  privateOne.turns.push({ id: id(), at: 3, request: 'Secret venue: the Cedar room.', answer: { kind: 'text', text: 'ok' } });
  const privateTurn = chat(big, { at: 4 });
  privateTurn.turns.push({ id: id(), at: 4, request: 'Private place: the Elm room.', privateTurn: true, answer: { kind: 'text', text: 'ok' } });
  const records = { ...shared, ...asRecords(current, other, muted, privateOne, privateTurn) };
  const policy = { enabled: true, accountAllows: true, includeEarlierChats: false };

  assert.deepEqual(recallCandidates(records, current, policy).map(item => item.chatId).sort(), [muted.id, other.id].sort(),
    'with no model memory turned off, both earlier chats of the 4B are recalled from a 1.7B chat');

  // The person turned the 4B's memory off for the scope the muted turn ran under.
  const turnedOff = { ...records, [memoryKey(muted)]: { enabled: false, notes: '' } };
  assert.deepEqual(recallCandidates(turnedOff, current, policy), [], 'a turned-off model memory is never recalled');

  const separate = { ...records, memory: { items: [], settings: { learnAcrossModels: false } } };
  assert.deepEqual(recallCandidates(separate, current, policy), [], 'off: only chats of the same model');
  assert.deepEqual(recallCandidates(records, current, { ...policy, accountAllows: false }), [], 'account memory off');
});

test('a chat not made in a personal account is recalled only when its own memory was turned on', () => {
  const current = chat(small, { at: 10 });
  const plain = chat(big, { at: 1, personalChat: false });
  plain.turns.push({ id: id(), at: 1, request: 'The launch venue is the Alder hall.', answer: { kind: 'text', text: 'ok' } });
  const policy = { enabled: true, accountAllows: true, includeEarlierChats: true };
  assert.deepEqual(recallCandidates(asRecords(current, plain), current, policy), [], 'memory is off by default outside a personal account');
  const on = { ...shared, ...asRecords(current, plain), [memoryKey(plain)]: { enabled: true, notes: '' } };
  assert.deepEqual(recallCandidates(on, current, policy), [], 'unstamped turns never cross models');
  plain.turns[0].memoryScope = memoryKey(plain);
  assert.deepEqual(recallCandidates(on, current, policy).map(item => item.chatId), [plain.id]);
});

test('explicit sharing keeps email, unstamped turns, attachments and account memory off out of general recall and learning', () => {
  const current = chat(small), email = chat(big, { recipeKind: 'email' }), legacy = chat(big);
  const attached = chat(big, { attachmentHistory: true }), eligible = chat(big);
  for (const task of [email, legacy, attached, eligible]) {
    const turn = good('Fixture request ' + task.id, 'Fixture reply', 2);
    if (task !== legacy) turn.memoryScope = memoryKey(task);
    task.turns.push(turn);
  }
  const records = { ...shared, ...asRecords(current, email, legacy, attached, eligible) };
  const policy = { enabled: true, accountAllows: true, includeEarlierChats: false };
  assert.deepEqual(recallCandidates(records, current, policy).map(item => item.chatId), [eligible.id]);
  assert.deepEqual(collectExamples(records, learningChatIds(records, modelOf(current)), undefined, { model: modelOf(current) }).map(item => item.chatId), [eligible.id]);
  assert.deepEqual(collectExamples(records, learningChatIds(records, modelOf(current)), { personal: true, allowed: false }, { model: modelOf(current) }), []);
});

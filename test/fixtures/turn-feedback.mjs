// Runs the real Project actor (src/actor.ts, transpiled without the Terse
// runtime) behind lib/turn-feedback.mjs.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../../src/actor.ts', import.meta.url), 'utf8');
const stand = 'class Actor {}\nconst Persisted = () => {};\n';
const shimmed = source.replace(/^import \{ Actor, Persisted \} from "terse-sdk\/actor";$/m, stand);
assert.notEqual(shimmed, source, 'the actor imports its base class from terse-sdk/actor');
const { outputText } = ts.transpileModule(shimmed, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { Project } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
const actor = new Project();
mock.module('../../lib/actors.mjs', { namedExports: {
  project: { turnFeedback: (...args) => actor.turnFeedback(...args), put: (...args) => actor.put(...args) },
  state: async () => JSON.parse(await actor.read()),
  save: (key, value) => actor.put(key, JSON.stringify(value)),
} });
const { setTurnFeedback, checkFeedback } = await import('../../lib/turn-feedback.mjs');

const chat = crypto.randomUUID(), first = crypto.randomUUID(), second = crypto.randomUUID();
const task = { id: chat, kind: 'conversation', recipeKind: 'general', request: 'Hello', turns: [
  { id: first, request: 'Hello', answer: { kind: 'text', text: 'Hi there.' } },
  { id: second, request: 'Again', answer: { kind: 'text', text: 'Hello again.' } },
] };
await actor.put('task:' + chat, JSON.stringify(task));
const turn = async id => JSON.parse(await actor.read())['task:' + chat].turns.find(item => item.id === id);

// Validation happens before the actor is reached.
for (const [id, turnId, body] of [
  ['not-a-chat', first, { rating: 'good' }], [chat, 'x', { rating: 'good' }],
  [chat, first, { rating: 'great' }], [chat, first, {}], [chat, first, null], [chat, first, ['good']],
  [chat, first, { rating: 'good', note: 'free text is not accepted' }], [chat, first, { rating: undefined }],
]) assert.throws(() => checkFeedback(id, turnId, body), /Invalid conversation|Choose good/);
assert.equal(checkFeedback(chat, first, { rating: null }), null);

// Set, repeat (idempotent, keeps the first time), change, clear, clear again.
assert.deepEqual(await setTurnFeedback(chat, first, { rating: 'good' }, 1000), { turnId: first, feedback: { rating: 'good', at: 1000 } });
assert.deepEqual(await setTurnFeedback(chat, first, { rating: 'good' }, 2000), { turnId: first, feedback: { rating: 'good', at: 1000 } });
assert.deepEqual((await turn(first)).feedback, { rating: 'good', at: 1000 });
assert.deepEqual((await setTurnFeedback(chat, first, { rating: 'needs-work' }, 3000)).feedback, { rating: 'needs-work', at: 3000 });
assert.equal((await turn(second)).feedback, undefined, 'only the rated turn changes');
assert.deepEqual(await setTurnFeedback(chat, first, { rating: null }, 4000), { turnId: first, feedback: null });
assert.equal(Object.hasOwn(await turn(first), 'feedback'), false, 'null removes the rating');
assert.deepEqual(await setTurnFeedback(chat, first, { rating: null }, 5000), { turnId: first, feedback: null });
assert.equal((await turn(first)).answer.text, 'Hi there.', 'the reply itself is untouched');

// Unknown chats and messages are refused; deleted chats too.
await assert.rejects(setTurnFeedback(chat, crypto.randomUUID(), { rating: 'good' }), /Message not found/);
await assert.rejects(setTurnFeedback(crypto.randomUUID(), first, { rating: 'good' }), /Conversation not found/);
await assert.rejects(actor.turnFeedback(chat, first, JSON.stringify({ rating: 'great', at: 1 })), /Invalid feedback/);

// A reply saved from a snapshot read before the rating keeps the rating.
const stale = JSON.parse(await actor.read())['task:' + chat];
await setTurnFeedback(chat, second, { rating: 'good' }, 6000);
const third = crypto.randomUUID();
await actor.put('task:' + chat, JSON.stringify({ ...stale, turns: [...stale.turns, { id: third, request: 'More', answer: { kind: 'text', text: 'More.' } }] }));
assert.deepEqual((await turn(second)).feedback, { rating: 'good', at: 6000 }, 'a stale save cannot erase feedback');
assert.equal((await turn(third)).answer.text, 'More.');
// ...and a save cannot invent or alter feedback either.
const current = JSON.parse(await actor.read())['task:' + chat];
await actor.put('task:' + chat, JSON.stringify({ ...current, turns: current.turns.map(item => ({ ...item, feedback: { rating: 'needs-work', at: 1 } })) }));
assert.deepEqual((await turn(second)).feedback, { rating: 'good', at: 6000 });
assert.equal((await turn(first)).feedback, undefined);

await actor.forgetConversation(chat);
await assert.rejects(setTurnFeedback(chat, second, { rating: 'good' }), /Conversation not found/);
console.log('turn feedback ok');

// The HTTP route: bad JSON, an oversized body and invalid input answer 400.
{
  const { Readable } = await import('node:stream');
  const { feedbackRoute } = await import('../../lib/turn-feedback.mjs');
  const live = crypto.randomUUID(), turnId = crypto.randomUUID();
  await actor.put('task:' + live, JSON.stringify({ id: live, kind: 'conversation', recipeKind: 'general', request: 'Hi',
    turns: [{ id: turnId, request: 'Hi', answer: { kind: 'text', text: 'Hello.' } }] }));
  const request = body => Readable.from([Buffer.from(body)]);
  const path = `/api/conversations/${live}/turns/${turnId}/feedback`;
  assert.equal(await feedbackRoute('POST', '/api/conversations/' + live + '/turns', request('{}')), null, 'other paths pass through');
  assert.equal(await feedbackRoute('GET', path, request('')), null);
  let answer = await feedbackRoute('POST', path, request('{"rating":'));
  assert.deepEqual(answer, { status: 400, body: { error: 'The request body is not valid JSON.' } });
  answer = await feedbackRoute('POST', path, request(JSON.stringify({ rating: 'good', note: 'x'.repeat(40000) })));
  assert.deepEqual(answer, { status: 400, body: { error: 'Request too large' } });
  answer = await feedbackRoute('POST', path, request('{"rating":"great"}'));
  assert.equal(answer.status, 400);
  answer = await feedbackRoute('POST', `/api/conversations/${live}/turns/${crypto.randomUUID()}/feedback`, request('{"rating":"good"}'));
  assert.equal(answer.status, 404);
  answer = await feedbackRoute('POST', `/api/conversations/${crypto.randomUUID()}/turns/${turnId}/feedback`, request('{"rating":"good"}'));
  assert.equal(answer.status, 404, 'an unknown chat');
  answer = await feedbackRoute('POST', path, request('{"rating":"good"}'), 7000);
  assert.deepEqual(answer, { status: 200, body: { turnId, feedback: { rating: 'good', at: 7000 } } });
}

// The first save of a record cannot carry feedback in. An archive restore
// keeps the person's own ratings, validated, with the tuning exclusion
// worked out again.
{
  const fresh = crypto.randomUUID(), turnId = crypto.randomUUID();
  await actor.put('task:' + fresh, JSON.stringify({ id: fresh, kind: 'conversation', recipeKind: 'general', request: 'Hi',
    turns: [{ id: turnId, request: 'Hi', answer: { kind: 'text', text: 'Hello.' }, feedback: { rating: 'good', at: 1 } }] }));
  assert.equal(Object.hasOwn(JSON.parse(await actor.read())['task:' + fresh].turns[0], 'feedback'), false, 'a first put drops feedback');
  const restored = crypto.randomUUID(), ticket = crypto.randomUUID(), receipt = crypto.randomUUID();
  const bad = crypto.randomUUID(), privateOne = crypto.randomUUID(), privateChat = crypto.randomUUID();
  await actor.workspaceRestore('begin', ticket, receipt, '{}');
  await actor.workspaceRestore('commit', ticket, receipt, JSON.stringify({
    ['task:' + restored]: { id: restored, kind: 'conversation', request: 'Hi', turns: [
      { id: turnId, request: 'Hi', answer: { kind: 'text', text: 'Hello.' }, feedback: { rating: 'needs-work', at: 1, note: 'extra' } },
      { id: bad, request: 'Odd', answer: { kind: 'text', text: 'x' }, feedback: { rating: 'great', at: 2 } },
      { id: privateOne, request: 'P', privateTurn: true, answer: { kind: 'text', text: 'x' }, feedback: { rating: 'good', at: 3 } }] },
    ['task:' + privateChat]: { id: privateChat, kind: 'conversation', request: 'Hi', useModelMemory: false, turns: [
      { id: turnId, request: 'Hi', answer: { kind: 'text', text: 'Hello.' }, feedback: { rating: 'good', at: 4, excludedFromTuning: false } }] } }));
  const after = JSON.parse(await actor.read());
  assert.deepEqual(after['task:' + restored].turns[0].feedback, { rating: 'needs-work', at: 1 }, 'a restore keeps archived feedback');
  assert.equal(Object.hasOwn(after['task:' + restored].turns[1], 'feedback'), false, 'malformed feedback is dropped');
  assert.deepEqual(after['task:' + restored].turns[2].feedback, { rating: 'good', at: 3, excludedFromTuning: true });
  assert.deepEqual(after['task:' + privateChat].turns[0].feedback, { rating: 'good', at: 4, excludedFromTuning: true }, 'the exclusion is recomputed');
}

// Ratings on private chats and private turns are marked for exclusion from tuning.
{
  const secret = crypto.randomUUID(), plain = crypto.randomUUID(), privateTurn = crypto.randomUUID();
  await actor.put('task:' + secret, JSON.stringify({ id: secret, kind: 'conversation', recipeKind: 'general', request: 'Hi', useModelMemory: false,
    turns: [{ id: plain, request: 'Hi', answer: { kind: 'text', text: 'Hello.' } }] }));
  assert.deepEqual((await setTurnFeedback(secret, plain, { rating: 'good' }, 10)).feedback, { rating: 'good', at: 10, excludedFromTuning: true });
  const open = crypto.randomUUID();
  await actor.put('task:' + open, JSON.stringify({ id: open, kind: 'conversation', recipeKind: 'general', request: 'Hi',
    turns: [{ id: privateTurn, request: 'Hi', privateTurn: true, answer: { kind: 'text', text: 'Hello.' } }] }));
  assert.deepEqual((await setTurnFeedback(open, privateTurn, { rating: 'needs-work' }, 11)).feedback, { rating: 'needs-work', at: 11, excludedFromTuning: true });
}
console.log('turn feedback route ok');

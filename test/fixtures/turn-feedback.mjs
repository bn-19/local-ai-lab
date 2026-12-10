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

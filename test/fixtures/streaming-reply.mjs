// Runs one general chat reply twice, with and without a streamed preview, and
// checks that the saved answer is the same and only the plain-text reply streams.
import assert from 'node:assert/strict';
import { mock } from 'node:test';

const calls = [];
// The model writes this reply in pieces. Leading space and the trailing
// newline are removed by the usual validation, so the preview and the saved
// reply differ while the saved reply matches the non-streamed path.
const pieces = [' Pack', ' a rain', ' jacket and', ' good boots.\n'];
mock.module('../../lib/conversation-model.mjs', { namedExports: {
  localTextSetup: async () => ({}),
  textModelBinding: async () => ({ prepared: null, binding: { base: { fingerprint: 'base' } } }),
  generateText: async (job, model, binding, brief, signal, instructions, format, outputTokens, messages, onText) => {
    calls.push({ messages: Boolean(messages), onText: typeof onText });
    // Structured steps (task brief, exact-answer review) return JSON.
    if (!messages) return { value: {}, elapsedMs: 1 };
    let text = '';
    for (const piece of pieces) {
      signal.throwIfAborted();
      text += piece;
      onText?.(text, { done: false });
      await new Promise(resolve => setImmediate(resolve));
    }
    onText?.(text, { done: true });
    return { value: text, elapsedMs: 4 };
  },
} });

const { generalTurn } = await import('../../lib/general-conversation.mjs');
const model = { id: 'fixture-model', digest: 'fixture', runtime: 'ollama', context: 8192 };
const task = () => ({ id: 'chat', request: 'Plan a walk', taskPlan: { key: 'k' }, turns: [], model, prepared: null });
// Digits make the exact-answer review run, which must not stream.
const job = { id: 'job', payload: { mode: 'respond', request: 'What should I bring for a 2 hour walk in 10 degree rain?', parent: null } };
const signal = new AbortController().signal;

const plain = await generalTurn(job, task(), signal, async () => {});
const plainCalls = calls.splice(0);
assert.ok(plainCalls.every(call => call.onText === 'undefined'), 'nothing streams without a preview');

const pushes = [];
const preview = { push: (text, state) => pushes.push({ text, done: Boolean(state?.done) }) };
const streamed = await generalTurn(job, task(), signal, async () => {}, { preview });
assert.deepEqual(streamed.answer, plain.answer, 'the saved reply equals the non-streamed reply');
assert.equal(streamed.answer.text, 'Pack a rain jacket and good boots.');
assert.deepEqual(pushes.map(p => p.text), [' Pack', ' Pack a rain', ' Pack a rain jacket and', ' Pack a rain jacket and good boots.\n', ' Pack a rain jacket and good boots.\n']);
assert.equal(pushes.at(-1).done, true);
// Only the plain-text reply received the preview; the brief and review did not.
assert.ok(calls.some(call => !call.messages), 'a structured step ran');
for (const call of calls) assert.equal(call.onText, call.messages ? 'function' : 'undefined');

// Stopping mid-reply ends the stream and saves nothing.
const stop = new AbortController();
const stopped = [];
await assert.rejects(generalTurn(job, task(), stop.signal, async () => {}, { preview: { push: text => { stopped.push(text); if (stopped.length === 2) stop.abort(Error('Stopped')); } } }), /Stopped/);
assert.equal(stopped.length, 2);
console.log('ok');

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ndjsonValues, readChatStream, liveReplyPublisher, liveReply, withLiveReply } from '../lib/reply-stream.mjs';
import { generate } from '../lib/model.mjs';
import { catalog } from '../lib/model-catalog.mjs';

const bytes = text => new TextEncoder().encode(text);
async function* chunks(...parts) { for (const part of parts) yield typeof part === 'string' ? bytes(part) : part; }
const collect = async iterable => { const out = []; for await (const value of iterable) out.push(value); return out; };

test('NDJSON lines are read across split chunks and split multi-byte characters', async () => {
  const encoded = bytes('{"a":"café ☕"}\n\n{"b":2}');
  // Split inside the two-byte é, inside the three-byte ☕ and before the last line.
  const values = await collect(ndjsonValues(chunks(encoded.slice(0, 10), encoded.slice(10, 15), encoded.slice(15, 17), encoded.slice(17))));
  assert.deepEqual(values, [{ a: 'café ☕' }, { b: 2 }]);
  await assert.rejects(collect(ndjsonValues(chunks('{"a":1}\n{not json}\n'))), /unreadable response/);
});

test('an Ollama chat stream returns the same shape as one response and reports errors honestly', async () => {
  const seen = [];
  const result = await readChatStream(chunks(
    '{"message":{"role":"assistant","content":"Hel"},"done":false}\n{"message":{"role":"assistant","con',
    'tent":"lo."},"done":false}\n',
    '{"message":{"role":"assistant","content":""},"done":true,"done_reason":"stop","eval_count":3,"prompt_eval_count":9}\n',
  ), (text, state) => seen.push([text, state.done]));
  assert.equal(result.message.content, 'Hello.');
  assert.equal(result.done_reason, 'stop');
  assert.equal(result.eval_count, 3);
  assert.deepEqual(seen, [['Hel', false], ['Hello.', false], ['Hello.', true]]);
  await assert.rejects(readChatStream(chunks('{"message":{"content":"Hi"}}\n{"error":"model unloaded"}\n')), /model unloaded/);
  await assert.rejects(readChatStream(chunks('{"message":{"content":"Hi"},"done":false}\n')), /did not finish/);
  // A failing preview never stops the reply.
  const kept = await readChatStream(chunks('{"message":{"content":"Ok"},"done":true,"done_reason":"stop"}\n'), () => { throw Error('view'); });
  assert.equal(kept.message.content, 'Ok');
});

test('previews are throttled, keep the newest text, are bounded and end with the job', () => {
  let clock = 1000, timer = null;
  const id = 'job-throttle';
  const preview = liveReplyPublisher(id, { intervalMs: 200, maxChars: 10, now: () => clock,
    schedule: (fn, ms) => (timer = { fn, at: clock + ms }), cancel: () => { timer = null; } });
  preview.push('One');
  assert.deepEqual(liveReply(id), { text: 'One', truncated: false, done: false, updatedAt: 1000 });
  clock += 50; preview.push('One two');
  clock += 50; preview.push('One two th');
  assert.equal(liveReply(id).text, 'One', 'updates inside the interval wait');
  assert.equal(timer.at, 1200);
  clock = timer.at; timer.fn();
  assert.equal(liveReply(id).text, 'One two th', 'the newest text is published');
  clock += 10; preview.push('One two three four');
  clock += 10; preview.push('One two three four five', { done: true });
  assert.deepEqual(liveReply(id), { text: 'One two th', truncated: true, done: true, updatedAt: 1220 }, 'the end of a generation is shown at once, bounded');
  assert.equal(timer, null);
  assert.equal(withLiveReply({ id, status: 'running' }).live.text, 'One two th');
  assert.equal(withLiveReply({ id, status: 'ready' }).live, undefined, 'only a running job shows a preview');
  preview.close();
  assert.equal(liveReply(id), null);
  preview.push('late');
  assert.equal(liveReply(id), null, 'nothing is published after the job ends');
});

// A fake Ollama: /api/tags lists the reviewed model, /api/chat answers either
// as one JSON response or as NDJSON pieces.
function fakeOllama(t, reply, { hold } = {}) {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const model = catalog.find(item => item.id === 'qwen3:4b');
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === '/api/tags') return Response.json({ models: [{ name: model.id, digest: model.digest, size: 1 }] });
    const body = JSON.parse(init.body);
    requests.push(body);
    const final = { model: model.id, done: true, done_reason: 'stop', eval_count: 7, prompt_eval_count: 11, load_duration: 2e6 };
    if (!body.stream) return Response.json({ ...final, message: { role: 'assistant', content: reply.join('') } });
    const encoder = new TextEncoder();
    const lines = [...reply.map(content => JSON.stringify({ model: model.id, message: { role: 'assistant', content }, done: false }) + '\n'),
      JSON.stringify({ ...final, message: { role: 'assistant', content: '' } }) + '\n'];
    const stream = new ReadableStream({
      async pull(controller) {
        if (!lines.length) return controller.close();
        if (hold && lines.length === 1) await hold(init.signal);
        controller.enqueue(encoder.encode(lines.shift()));
      },
    });
    init.signal?.addEventListener('abort', () => stream.cancel().catch(() => {}), { once: true });
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
  };
  return { model, requests };
}

test('a streamed plain-text reply equals the non-streamed reply; JSON replies never stream', async t => {
  const { model, requests } = fakeOllama(t, ['Fold ', 'the map', ' along\nthe crease.']);
  const binding = { id: model.id, digest: model.digest, context: 8192 };
  const messages = [{ role: 'system', content: 'Help.' }, { role: 'user', content: 'How do I fold a map?' }];
  const once = await generate('Help.', null, undefined, undefined, binding, undefined, messages);
  const seen = [];
  const streamed = await generate('Help.', null, undefined, undefined, binding, undefined, messages, { onText: text => seen.push(text) });
  assert.deepEqual(requests.map(r => r.stream), [false, true]);
  const { elapsedMs: _a, ...expected } = once, { elapsedMs: _b, ...actual } = streamed;
  assert.deepEqual(actual, expected);
  assert.equal(streamed.value, 'Fold the map along\nthe crease.');
  assert.deepEqual(seen, ['Fold ', 'Fold the map', 'Fold the map along\nthe crease.', 'Fold the map along\nthe crease.']);
  // A schema reply (no messages) is JSON: an onText callback is ignored.
  const json = fakeOllama(t, ['{"text":"Hi"}']);
  const structured = await generate('Help.', { request: 'Hi' }, { type: 'object' }, undefined, binding, undefined, undefined, { onText: () => assert.fail('JSON streamed') });
  assert.deepEqual(structured.value, { text: 'Hi' });
  assert.equal(json.requests[0].stream, false);
});

test('stopping a streamed reply ends the request and returns no answer', async t => {
  const controller = new AbortController();
  const { model } = fakeOllama(t, ['Half ', 'an answer'], {
    hold: signal => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  });
  const seen = [];
  const run = generate('Help.', null, undefined, controller.signal, { id: model.id, digest: model.digest }, undefined,
    [{ role: 'user', content: 'Hi' }], { onText: text => { seen.push(text); if (text === 'Half an answer') controller.abort(Error('Stopped by the person')); } });
  await assert.rejects(run);
  assert.deepEqual(seen, ['Half ', 'Half an answer'], 'no text after the stop');
});

test('a general chat reply saves the same answer with or without streaming, and only the reply streams', () => {
  const probe = spawnSync(process.execPath, ['--experimental-test-module-mocks', fileURLToPath(new URL('./fixtures/streaming-reply.mjs', import.meta.url))], { encoding: 'utf8', timeout: 15000 });
  assert.equal(probe.status, 0, probe.stdout + probe.stderr);
});

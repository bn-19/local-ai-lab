// Loading, error-with-retry and readable context excerpts on the pages that
// fetch their own data (redesign phase 7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { excerptText, summaryRangeLabel } from '../src/chat-context.js';
import { modelsPage } from '../src/models-page.js';
import { modelPage } from '../src/model-page.js';
import { personalisationPanel } from '../src/memory.js';

function dom(t) {
  const { document, window } = parseHTML('<!doctype html><html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  window.HTMLElement.prototype.focus = function () {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
const MODEL = '9a1c2b3d-4e5f-5a6b-8c7d-0e1f2a3b4c5d';

test('context: recalled passages are cut at word boundaries and summaries are numbered for people', () => {
  const text = 'We agreed the budget would stay under four thousand pounds. Then the venue moved.';
  const cut = excerptText(text, [15, 18]);
  assert.equal(cut, '…budget would stay under…', 'whole words, with an ellipsis where text continues');
  assert.equal(excerptText(text, [0, 59]), 'We agreed the budget would stay under four thousand pounds.', 'a full sentence needs no ellipsis');
  assert.equal(excerptText('', [0, 10]), '');
  assert.equal(summaryRangeLabel({ from: 0, to: 4 }), 'Messages 1–5', 'never "turns 0–4"');
  assert.equal(summaryRangeLabel({ from: 3, to: 3 }), 'Message 3');
  assert.equal(summaryRangeLabel({}), 'Earlier messages');
});

test('Models: a skeleton while the first list loads, and the storage error with Try again', async t => {
  dom(t);
  let retried = 0;
  const page = modelsPage({ onRetryStorage: async () => { retried++; } });
  document.body.append(page.element);
  page.update([], { lifecycle: true, loading: true });
  const loading = page.element.querySelector('.models-loading');
  assert.equal(loading.hidden, false);
  assert.ok(loading.querySelector('[role=status][aria-busy=true]'));
  assert.equal(page.element.querySelector('.state-empty, .models-empty:not([hidden])') === null, true, 'not "no models" while loading');
  page.update([], { lifecycle: true, loading: false, storageError: 'Local request failed (503).' });
  assert.equal(loading.hidden, true);
  const error = page.element.querySelector('.models-storage-error');
  assert.equal(error.hidden, false);
  assert.match(error.textContent, /Local request failed \(503\)\./);
  error.querySelector('button').click(); await flush();
  assert.equal(retried, 1);
});

test('Model page: loading, then the real error with Try again, then the model', async t => {
  dom(t);
  let fail = true;
  const calls = [];
  const api = { get: async path => { calls.push(path); if (fail) throw new Error('Local request failed (500).'); return { id: MODEL, name: 'Weekly update writer', kind: 'chat', status: 'saved', chatIds: [], chats: [] }; } };
  const page = modelPage(api, { now: () => Date.now() });
  document.body.append(page.element);
  const pending = page.show(MODEL);
  assert.ok(page.element.querySelector('[role=status][aria-busy=true]'), 'a skeleton while it loads');
  await pending;
  const alert = page.element.querySelector('[role=alert]');
  assert.ok(alert, 'a failure is an alert');
  assert.match(alert.textContent, /This model couldn’t be loaded/);
  assert.match(alert.textContent, /Local request failed \(500\)\./);
  fail = false;
  alert.querySelector('button').click(); await flush();
  assert.equal(calls.length, 2, 'Try again loads it again');
  assert.equal(page.element.querySelector('[role=alert]') === null, true);
  assert.match(page.element.textContent, /Weekly update writer/);
});

test('Settings › Personalisation: a failed memory load shows the error and Try again, not "Nothing saved yet"', async t => {
  dom(t);
  let fail = true;
  const api = { get: async () => { if (fail) throw new Error('Local request failed (502).'); return { items: [], settings: { enabled: true } }; } };
  const panel = personalisationPanel(api, { available: () => true });
  document.body.append(panel.element);
  await panel.load();
  const alert = panel.element.querySelector('[role=alert]');
  assert.ok(alert);
  assert.match(alert.textContent, /Memory couldn’t be loaded/);
  assert.match(alert.textContent, /502/);
  assert.equal(panel.element.querySelector('.memory-body').hidden, true, 'the empty list is not shown as if nothing was saved');
  fail = false;
  alert.querySelector('button').click(); await flush();
  assert.equal(panel.element.querySelector('[role=alert]') === null, true);
  assert.equal(panel.element.querySelector('.memory-body').hidden, false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { modelCheckPanel } from '../src/model-checks.js';

test('model fit shows actual scores, gives new chats the results and keeps checks cancellable', async t => {
  const { document, window } = parseHTML('<html></html>');
  Object.assign(globalThis, { document, Node: window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.Node; });
  const calls = [];
  const panel = modelCheckPanel({ post: async (...args) => { calls.push(args); return { jobId: 'job-1' }; } });
  const plan = { capability: 'general-text', version: 'new', scores: [], pending: true };
  const button = panel.element.querySelector('button');
  panel.update(plan);
  assert.equal(button.hidden, true);
  panel.update(plan, 'task-1');
  assert.match(panel.element.textContent, /Optional: compare your installed models/);
  assert.equal(calls.length, 0);
  button.click(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0][0], '/api/conversations/task-1/model-checks');
  assert.equal(button.textContent, 'Stop model checks');
  button.click(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[1][0], '/api/jobs/job-1/cancel');
  const oldScore = { modelId: 'qwen', passed: 4, total: 4 };
  panel.update({ ...plan, version: undefined, scores: [oldScore] }, 'task-1',
    { status: 'ready', result: { version: 'old', scores: [oldScore] } }, 'new');
  assert.doesNotMatch(panel.element.textContent, /4\/4 checks passed/);
  panel.update(plan, 'task-1', { status: 'ready', result: { version: 'new', scores: [{ modelId: 'qwen', passed: 2, total: 4 }] } });
  assert.match(panel.element.textContent, /2\/4 checks passed/);
  assert.equal(button.textContent, 'Check installed models');
  panel.update(undefined);
  assert.equal(panel.element.hidden, true);
});

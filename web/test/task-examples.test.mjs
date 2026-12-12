import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { taskExamples } from '../src/task-examples.js';

test('approved edits retain draft receipts and only manually typed cases fill the final two slots', async t => {
  const { document, window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  const requests = [];
  const drafts = Array.from({ length: 4 }, (_, i) => ({ request: 'Draft question ' + i, response: 'Draft answer ' + i }));
  const jobId = '12345678-1234-1234-1234-123456789012';
  let sent;
  const api = { post: async (path, body) => { requests.push(body); return { jobId }; },
    get: async () => ({ status: 'ready', result: { examples: drafts } }) };
  const editor = taskExamples(api, examples => { sent = examples; }, () => {});
  const root = editor.element;
  document.body.append(root);
  const task = { id: 'chat-fixture', recipeKind: 'general', taskPlan: {}, prepared: {}, model: { runtime: 'mlx' } };
  editor.update(task, false);
  const button = name => [...root.querySelectorAll('button')].find(node => node.textContent === name);
  const input = (label, value) => {
    const element = root.querySelector('[aria-label="' + label + '"]');
    element.value = value;
    element.dispatchEvent(new window.Event('input'));
  };
  input('Example request', 'Independent holdout 1');
  input('Preferred answer', 'Independent answer 1');
  button('Add example').click();
  button('Draft examples from my task').click();
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, [{ avoid: [] }], 'user-written questions stay out of drafting');
  input('Draft request 2', 'Edited draft question');
  for (let i = 2; i <= 5; i++) root.querySelector('[aria-label="Approve example ' + i + '"]').click();
  assert.equal(button('Test and tune on this Mac').disabled, true);
  input('Example request', 'Independent holdout 2');
  input('Preferred answer', 'Independent answer 2');
  button('Add example').click();
  editor.update(task, false, { tier: 'none', ready: false, summary: 'This Mac cannot tune weights.' });
  assert.equal(button('Test and tune on this Mac').disabled, true);
  assert.equal(root.querySelector('.tuning-note').textContent, 'This Mac cannot tune weights.');
  editor.update(task, false, { tier: 'compact', ready: true, summary: 'Lighter recipe. Training memory is unmeasured.' });
  assert.equal(root.querySelector('.tuning-note').textContent, 'Lighter recipe. Training memory is unmeasured.');
  assert.equal(button('Test and tune on this Mac').disabled, false);
  button('Test and tune on this Mac').click();
  assert.equal(sent[0].request, 'Edited draft question');
  assert.deepEqual(sent[0].draft, { jobId, index: 0 });
  assert.deepEqual(sent.slice(-2).map(({ request, draft }) => [request, draft]),
    [['Independent holdout 1', undefined], ['Independent holdout 2', undefined]]);
});

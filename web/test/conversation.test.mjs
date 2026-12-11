import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { salesConversation } from '../src/conversation.js';

test('the first answer waits for checks, retry keeps the question and follow-up keeps its parent', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  globalThis.document = document;
  globalThis.Node = window.Node;
  t.after(() => {
    delete globalThis.document;
    delete globalThis.Node;
  });
  const posts = [];
  let task,
    uploads = 0;
  let state = { tasks: [], jobs: [] };
  const api = {
    get: async (path) =>
      path.endsWith('/setup') ? { runtimeReady: true, modelCached: false, downloadGB: 2.5 } : state,
    upload: async () => {
      uploads++;
      return { id: 'file' };
    },
    post: async (path, body) => {
      posts.push(body);
      task ??= {
        id: path.split('/')[3],
        datasetId: 'file',
        filename: 'sales.csv',
        turns: [],
        model: { id: 'local model' },
      };
      return { jobId: 'job-' + posts.length };
    },
  };
  const selectedChats = [];
  const chat = salesConversation(api, { onChatSelected: id => selectedChats.push(id) });
  document.body.append(chat.element);
  const file = chat.element.querySelector('[aria-label="File to attach"]');
  const prompt = chat.element.querySelector('[aria-label="Your question"]');
  const send = chat.element.querySelector('[type=submit]');
  const status = chat.element.querySelector('.chat-status');
  const submit = async () => {
    chat.element
      .querySelector('form')
      .dispatchEvent(new window.Event('submit', { cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
  };
  const update = (job, record = task) =>
    chat.observe(
      (state = { tasks: [record], jobs: [{ taskId: task.id, kind: 'conversation-turn', ...job }] }),
    );
  const card = chat.element.querySelector('.setup-card');
  const approve = async () => {
    [...card.querySelectorAll('button')].find((b) => b.textContent === 'Download and continue').click();
    await new Promise((resolve) => setImmediate(resolve));
  };
  Object.defineProperty(file, 'files', { value: [{ name: 'sales.csv' }] });
  prompt.value = 'Which product sold the most last quarter?';
  await submit();
  assert.match(status.textContent, /2.50 GB/);
  assert.equal(card.hidden, false);
  assert.match(card.textContent, /2\.5 GB download · runs on this Mac/);
  assert.equal(uploads, 0);
  assert.equal(posts.length, 0);
  await submit();
  assert.equal(posts.length, 0, 'a second Send is not an approval');
  await approve();
  assert.equal(card.dataset.state, 'downloading', 'the same card shows the download');
  assert.equal(uploads, 1);
  assert.equal(posts[0].allowSetup, true);
  const current = { id: 'job-1', createdAt: 1, payload: posts[0] };
  update({ ...current, status: 'running', stage: 'Testing the local model' });
  assert.equal(send.disabled, true);
  assert.equal(prompt.readOnly, true, 'keep keyboard focus while the local model is working');
  assert.equal(chat.element.querySelector('.chat-answer'), null);
  const preview = chat.element.querySelector('.chat-reply-live');
  assert.equal(preview.hidden, true);
  update({ ...current, status: 'running', stage: 'Responding on this Mac', live: { text: 'Draft words' } });
  assert.equal(preview.hidden, false);
  assert.equal(preview.textContent, 'Draft words');
  assert.equal(chat.element.querySelector('.chat-answer'), null);
  update({ ...current, status: 'failed', error: 'Model checks did not pass' });
  assert.equal(preview.hidden, true);
  assert.equal(preview.textContent, '');
  assert.equal(prompt.value, posts[0].request);
  assert.match(status.textContent, /checks did not pass/);
  assert.equal(chat.element.querySelector('.chat-answer'), null);
  assert.equal(chat.element.querySelector('.chat-notice').dataset.kind, 'error');
  assert.equal([...chat.element.querySelectorAll('.chat-notice button')].find((b) => b.textContent === 'Retry').hidden, false,
    'a failed reply offers Retry');
  await submit();
  await submit();
  assert.equal(posts.length, 1);
  await approve();
  assert.equal(posts.length, 2);
  assert.notEqual(posts[1].turnId, posts[0].turnId);
  assert.equal(send.disabled, true, 'a stale failed snapshot must not release the retry');
  task = {
    ...task,
    prepared: { selected: 'baseline', evidence: { base: 6, tuned: 5, total: 6 } },
    turns: [
      {
        id: posts[1].turnId,
        request: posts[1].request,
        answer: { text: 'Almanac led with 28 net units.' },
      },
    ],
  };
  update({ id: 'job-2', createdAt: 2, status: 'running', stage: 'Responding on this Mac',
    payload: { turnId: posts[1].turnId }, live: { text: 'Stale draft' } });
  assert.equal(preview.hidden, true, 'a saved turn displaces even a stale active preview');
  update({ id: 'job-2', createdAt: 2, status: 'ready' });
  assert.match(chat.element.querySelector('.chat-answer').textContent, /28 net units/);
  assert.deepEqual(selectedChats, [task.id]);
  assert.match(chat.element.querySelector('.chat-checks').textContent, /Base 6\/6/);
  prompt.value = 'How did that compare with the previous quarter?';
  await submit();
  assert.equal(posts[2].parent, posts[1].turnId);
  assert.equal(uploads, 1);
  assert.equal(send.disabled, true);
});

test('a monthly CSV question carries its original attachment into the report review', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  globalThis.document = document;
  globalThis.Node = window.Node;
  t.after(() => {
    delete globalThis.document;
    delete globalThis.Node;
  });
  const uploaded = { id: 'source-id', name: 'hours.csv', rows: 3, columns: [{ name: 'hours' }] };
  const attachment = { name: uploaded.name };
  const selected = [attachment];
  const calls = [];
  const chat = salesConversation(
    {
      upload: async (file, options) => {
        assert.equal(file, attachment);
        assert.deepEqual(options, { trend: true });
        calls.push('upload');
        return uploaded;
      },
      get: assert.fail,
      post: assert.fail,
    },
    {
      onMonthlyReport: (source, request, files) => {
        assert.equal(source, uploaded);
        assert.equal(request, 'Total hours each month');
        assert.equal(files, selected);
        calls.push('review');
      },
    },
  );
  document.body.append(chat.element);
  Object.defineProperty(chat.element.querySelector('[aria-label="File to attach"]'), 'files', { value: selected });
  chat.element.querySelector('[aria-label="Your question"]').value = 'Total hours each month';
  chat.element
    .querySelector('form')
    .dispatchEvent(new window.Event('submit', { cancelable: true }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['upload', 'review']);
  assert.equal(chat.element.querySelector('[aria-label="Your question"]').value, '');
});

test('a plain-language email starts without a file and reopened replies keep the same parent', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, Node: window.Node });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.Node;
  });
  let state = { tasks: [], jobs: [] };
  const requests = [],
    lookups = [];
  const chat = salesConversation({
    get: async (path) => {
      lookups.push(path);
      return path.includes('/setup') ? { modelCached: true, runtimeReady: true } : state;
    },
    post: async (url, input) => {
      requests.push({ url, input });
      return { jobId: 'job-' + requests.length };
    },
    upload: assert.fail,
  });
  const root = chat.element;
  const prompt = root.querySelector('[aria-label="Your question"]');
  const quote = root.querySelector('[aria-label="Original email"]');
  const submit = async (text) => {
    prompt.value = text;
    prompt.dispatchEvent(new window.Event('input'));
    root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
  };
  assert.equal(root.querySelector('[aria-label="File to attach"]').hasAttribute('required'), false);
  quote.value = 'Which day works?';
  await submit('Reply to Kim that Friday works.');
  assert.equal(lookups[0], '/api/conversations/setup?kind=email');
  const { url, input } = requests[0];
  assert.equal(input.kind, 'email');
  assert.equal(input.incoming, quote.value);
  assert.equal(input.parent, null);
  assert.equal(root.querySelector('.chat-answer'), null);
  const task = {
    id: url.split('/')[3],
    kind: 'conversation',
    recipeKind: 'email',
    incoming: quote.value,
    model: { id: 'tested' },
    prepared: { evidence: { total: 1, checks: [{ label: 'Grounding' }] } },
    turns: [
      {
        id: input.turnId,
        request: input.request,
        answer: { kind: 'draft', text: 'Hi Kim, Friday works.' },
      },
    ],
  };
  state = {
    tasks: [task],
    jobs: [
      { id: 'job-1', kind: 'conversation-turn', taskId: task.id, status: 'ready', createdAt: 1 },
    ],
  };
  chat.observe(state);
  chat.open(task);
  assert.equal(quote.readOnly, true);
  assert.equal(quote.value, 'Which day works?');
  assert.equal(root.querySelector('.chat-answer').textContent, 'Hi Kim, Friday works.');
  assert.match(root.querySelector('.chat-checks').textContent, /1\/1 passed/);
  await submit('Make it Thursday.');
  assert.equal(requests[1].url, url);
  assert.equal(requests[1].input.parent, input.turnId);
  assert.equal(requests[1].input.kind, 'email');
  assert.equal(requests[1].input.incoming, undefined);
  assert.equal(lookups.filter((p) => p.includes('/setup')).length, 1);
});

test('Enter sends a chat, but Shift+Enter, IME composition and model approval never auto-send', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  const previous = [globalThis.document, globalThis.Node];
  globalThis.document = document;
  globalThis.Node = window.Node;
  t.after(() => {
    if (previous[0] === undefined) delete globalThis.document; else globalThis.document = previous[0];
    if (previous[1] === undefined) delete globalThis.Node; else globalThis.Node = previous[1];
  });
  const posts = [];
  let setupChecks = 0;
  const api = {
    get: async path => {
      if (path.includes('/setup')) { setupChecks++; return { runtimeReady: true, modelCached: false, downloadGB: 2.5 }; }
      return { tasks: [], jobs: [] };
    },
    post: async (path, input) => { posts.push(input); return { jobId:'job-enter' }; },
  };
  const chat = salesConversation(api, { canChat: () => true });
  document.body.append(chat.element);
  const prompt = chat.element.querySelector('[aria-label="Your question"]');
  const form = chat.element.querySelector('.chat-composer');
  const send = form.querySelector('[type=submit]');
  form.requestSubmit = () => form.dispatchEvent(new window.Event('submit', { cancelable:true }));
  prompt.value = 'Help me brainstorm some workshop ideas.';
  prompt.dispatchEvent(new window.Event('input'));
  const key = async (values = {}) => {
    const event = new window.Event('keydown', { cancelable:true });
    Object.assign(event, { key:'Enter', ...values });
    prompt.dispatchEvent(event);
    await new Promise(resolve => setImmediate(resolve));
    return event.defaultPrevented;
  };
  assert.equal(send.textContent, 'Send');
  assert.equal(await key({shiftKey:true}), false);
  assert.equal(await key({isComposing:true}), false);
  assert.equal(await key({repeat:true}), true);
  assert.equal(setupChecks, 0);
  assert.equal(await key(), true);
  assert.equal(setupChecks, 1);
  const card = chat.element.querySelector('.setup-card');
  assert.equal(card.hidden, false);
  assert.match(card.textContent, /This chat needs a local model/);
  assert.match(card.textContent, /2\.5 GB download · runs on this Mac/);
  assert.equal(send.disabled, true, 'Send waits while the card asks for approval');
  assert.equal(await key(), true);
  assert.equal(posts.length, 0);
  assert.equal(prompt.value, 'Help me brainstorm some workshop ideas.');
  form.requestSubmit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posts.length, 0, 'a plain submit is not an approval');
  [...card.querySelectorAll('button')].find(b => b.textContent === 'Not now').click();
  assert.equal(card.hidden, true);
  assert.equal(prompt.value, 'Help me brainstorm some workshop ideas.', 'Not now keeps the message');
  assert.equal(await key(), true);
  assert.equal(setupChecks, 2);
  [...card.querySelectorAll('button')].find(b => b.textContent === 'Download and continue').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].allowSetup, true);
});

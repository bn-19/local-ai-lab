import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { conversationWorkspace } from '../src/conversation.js';
import { trendWorkspace } from '../src/trends.js';
import { csvText, trendResultCard, salesResultCard } from '../src/result-card.js';

// Phase 4, Files in chat: composer attachments, result cards and the inline
// monthly review card. No browser: linkedom only.
function dom(t) {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  let active = null;
  window.HTMLElement.prototype.focus = function () { active = this; };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => active || document.body });
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { configurable: true,
    get() { return this.querySelector('option[selected]')?.value || ''; },
    set(v) { for (const o of this.querySelectorAll('option')) o.toggleAttribute('selected', o.value === v); } });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
const button = (root, text) => [...root.querySelectorAll('button')].find(node => node.textContent.trim() === text);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const CHAT = '6f1d8f62-6a4b-4d0f-9d4e-2f9a3c1b7e10';
const DATASET = { id: 'csv', name: 'sales.csv', rows: 7, columns: ['Date', 'Product', 'Units'].map(name => ({ name, type: 'VARCHAR' })) };

function chatFixture(t, options = {}, apiOverrides = {}) {
  const { window } = dom(t);
  const uploads = [], posts = [];
  let pending = null;
  const api = {
    uploads, posts,
    upload: async (file, opts) => { uploads.push({ name: file.name, opts }); pending = deferred(); return pending.promise; },
    get: async () => ({ tasks: [], jobs: [] }),
    post: async (url, body) => { posts.push({ url, body }); return { jobId: 'job-' + posts.length }; },
    ...apiOverrides,
  };
  const chat = conversationWorkspace(api, { canChat: () => true, canUseSalesCsv: () => true, ...options });
  document.body.append(chat.element);
  const root = chat.element;
  const input = root.querySelector('input[aria-label="File to attach"]');
  const pick = files => { Object.defineProperty(input, 'files', { configurable: true, value: files }); input.dispatchEvent(new window.Event('change')); };
  const chip = () => root.querySelector('.file-chip');
  return { window, api, chat, root, input, pick, chip, settle: value => pending.resolve(value), fail: error => pending.reject(error) };
}

test('an attached CSV is a chip that uploads on Send, shows its state and can be removed', async t => {
  const { window, api, root, pick, chip, settle } = chatFixture(t, {}, {
    get: async path => path.startsWith('/api/conversations/setup') ? { runtimeReady: true, modelCached: true } : { tasks: [], jobs: [] } });
  assert.equal(chip().hidden, true, 'no chip before a file');
  // The + menu offers Attach file.
  assert.ok([...root.querySelectorAll('.composer-popover button, .composer-popover [role=menuitem]')].some(node => /Attach file/.test(node.textContent)));
  pick([{ name: 'sales.csv', size: 2048 }]);
  assert.equal(api.uploads.length, 0, 'nothing is uploaded until the message is sent');
  assert.equal(chip().hidden, false);
  assert.equal(chip().dataset.state, 'chosen');
  assert.equal(chip().querySelector('.file-chip-name').textContent, 'sales.csv');
  assert.equal(chip().querySelector('.file-chip-meta').textContent, '2 KB');
  assert.equal(root.querySelector('.composer-file-note').hidden, false);
  assert.equal(root.querySelector('.composer-file-note').textContent, 'Processed on this Mac · Excluded from training');
  // Removing the chip leaves nothing behind on the Mac.
  const remove = chip().querySelector('.file-chip-remove');
  assert.equal(remove.getAttribute('aria-label'), 'Remove sales.csv');
  remove.click(); await flush();
  assert.equal(chip().hidden, true);
  assert.equal(root.querySelector('.composer-file-note').hidden, true);
  assert.equal(api.uploads.length, 0, 'a removed chip was never uploaded');
  // Attach again and send: the file uploads once, as text columns for the chat.
  pick([{ name: 'sales.csv', size: 2048 }]);
  const prompt = root.querySelector('[aria-label="Your question"]');
  prompt.value = 'Top products last quarter'; prompt.dispatchEvent(new window.Event('input'));
  root.querySelector('form.chat-composer').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(api.uploads.length, 1);
  assert.deepEqual(api.uploads[0], { name: 'sales.csv', opts: { trend: true } });
  assert.equal(chip().dataset.state, 'uploading');
  assert.equal(chip().querySelector('.file-chip-meta').textContent, 'Uploading…');
  assert.equal(root.querySelector('.composer-send').disabled, true, 'Send waits for the upload');
  settle(DATASET); await flush();
  assert.equal(api.uploads.length, 1, 'uploaded once');
  assert.ok(api.posts.some(({ url, body }) => /\/turns$/.test(url) && body.datasetId === 'csv'), 'the chat uses the uploaded file');
});

test('a new chat or a switched chat drops an attached file without uploading it', async t => {
  const { api, chat, pick, chip } = chatFixture(t);
  pick([{ name: 'sales.csv', size: 10 }]);
  chat.newChat(); await flush();
  assert.equal(chip().hidden, true);
  pick([{ name: 'sales.csv', size: 10 }]);
  const task = { id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Hi', createdAt: 1, turns: [] };
  chat.observe({ tasks: [task], jobs: [] }); chat.selectChat(CHAT); await flush();
  assert.equal(chip().hidden, true);
  assert.equal(api.uploads.length, 0, 'never uploaded');
});

test('a CSV over the companion’s 500 MB limit is refused on the chip, before any upload', async t => {
  const { window, api, root, pick, chip } = chatFixture(t);
  pick([{ name: 'huge.csv', size: 500 * 1024 * 1024 + 1 }]);
  assert.equal(chip().dataset.state, 'error');
  assert.equal(chip().querySelector('.file-chip-meta').textContent, 'Couldn’t attach');
  assert.match(root.querySelector('.composer-file-note').textContent, /larger than 500 MB/);
  const prompt = root.querySelector('[aria-label="Your question"]');
  prompt.value = 'Top products'; prompt.dispatchEvent(new window.Event('input'));
  root.querySelector('form.chat-composer').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(api.uploads.length, 0);
  assert.equal(api.posts.length, 0);
  // Exactly the limit is accepted.
  pick([{ name: 'big.csv', size: 500 * 1024 * 1024 }]);
  assert.equal(chip().dataset.state, 'chosen');
});

test('the composer input is the first file input in the workspace, and a programmatic change shows the chip', async t => {
  const { window, root, chip } = chatFixture(t);
  const first = root.querySelector('input[type=file]');
  assert.equal(first.getAttribute('aria-label'), 'File to attach', 'not the personal-profile reporting input in the drawer');
  Object.defineProperty(first, 'files', { configurable: true, value: [{ name: 'set-in-code.csv', size: 3 }] });
  first.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(chip().hidden, false);
  assert.equal(chip().querySelector('.file-chip-name').textContent, 'set-in-code.csv');
});

test('an unsupported, empty or failed file shows an error chip and is never sent', async t => {
  const { window, api, root, pick, chip, fail } = chatFixture(t, {}, {
    get: async path => path.startsWith('/api/conversations/setup') ? { runtimeReady: true, modelCached: true } : { tasks: [], jobs: [] } });
  const prompt = root.querySelector('[aria-label="Your question"]');
  const form = root.querySelector('form.chat-composer');
  pick([{ name: 'notes.pdf', size: 900 }]);
  assert.equal(api.uploads.length, 0, 'a non-CSV file is not uploaded');
  assert.equal(chip().dataset.state, 'error');
  assert.equal(chip().querySelector('.file-chip-meta').textContent, 'Couldn’t attach');
  assert.match(root.textContent, /This chat reads CSV files/);
  prompt.value = 'Top products last quarter'; prompt.dispatchEvent(new window.Event('input'));
  form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(api.posts.length, 0, 'an error chip blocks sending');
  pick([{ name: 'empty.csv', size: 0 }]);
  assert.equal(api.uploads.length, 0);
  assert.match(root.textContent, /This file is empty/);
  pick([{ name: 'sales.csv', size: 10 }]);
  assert.equal(api.uploads.length, 0);
  form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(api.uploads.length, 1, 'uploaded on Send');
  fail(Error('The CSV could not be read on this Mac.')); await flush();
  assert.equal(chip().dataset.state, 'error');
  assert.match(root.textContent, /The CSV could not be read on this Mac/);
  form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(api.posts.length, 0);
  assert.equal(api.uploads.length, 1, 'an error chip is not uploaded again');
});

test('dragging a file shows Drop to attach; dropping or pasting attaches it', async t => {
  const { window, api, root, chip } = chatFixture(t);
  const overlay = root.querySelector('.chat-drop');
  const drag = (type, files = []) => {
    const event = new window.Event(type, { cancelable: true, bubbles: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files, dropEffect: 'none' } });
    root.dispatchEvent(event); return event;
  };
  assert.equal(overlay.hidden, true);
  assert.equal(overlay.textContent, 'Drop to attach');
  assert.equal(drag('dragenter').defaultPrevented, true);
  assert.equal(overlay.hidden, false);
  drag('dragleave');
  assert.equal(overlay.hidden, true, 'leaving hides the overlay');
  // Text dragged from the page is not a file: no overlay.
  const text = new window.Event('dragenter', { cancelable: true });
  Object.defineProperty(text, 'dataTransfer', { value: { types: ['text/plain'] } });
  root.dispatchEvent(text);
  assert.equal(overlay.hidden, true);
  drag('dragenter');
  drag('drop', [{ name: 'a.csv', size: 1 }, { name: 'b.csv', size: 1 }]);
  assert.equal(overlay.hidden, true);
  assert.equal(api.uploads.length, 0);
  assert.match(root.textContent, /Attach one file at a time/);
  drag('drop', [{ name: 'dropped.csv', size: 1 }]);
  assert.equal(api.uploads.length, 0);
  assert.equal(chip().querySelector('.file-chip-name').textContent, 'dropped.csv');
  // Paste attaches too, replacing the chip.
  const prompt = root.querySelector('[aria-label="Your question"]');
  const paste = new window.Event('paste', { cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: { files: [{ name: 'pasted.csv', size: 5 }] } });
  prompt.dispatchEvent(paste);
  assert.equal(paste.defaultPrevented, true);
  assert.equal(api.uploads.length, 0);
  assert.equal(chip().querySelector('.file-chip-name').textContent, 'pasted.csv');
  // Pasting text is left alone.
  const plain = new window.Event('paste', { cancelable: true });
  Object.defineProperty(plain, 'clipboardData', { value: { files: [] } });
  prompt.dispatchEvent(plain);
  assert.equal(plain.defaultPrevented, false);
});

test('a code, PDF or Word file joins an ordinary chat, is sent once with one message and shows on that message', async t => {
  const DOC = '0b8c4f3e-2d7a-4e91-8f6b-1c2d3e4f5a6b';
  const { window, api, chat, root, pick, chip, settle } = chatFixture(t, { canAttachDocuments: () => true, chatDocumentReaders: () => ({ pdf: true, docx: false }) });
  const record = { id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Hi', createdAt: 1, status: 'ready',
    model: { id: 'qwen3:4b' }, prepared: { selected: 'baseline' }, turns: [] };
  chat.observe({ tasks: [record], jobs: [] }); chat.selectChat(CHAT); await flush();
  const note = () => root.querySelector('.composer-file-note').textContent;
  pick([{ name: 'photo.png', size: 900 }]);
  assert.equal(chip().dataset.state, 'error');
  assert.match(note(), /Images, audio, video/);
  assert.match(root.querySelector('input[type=file]').getAttribute('accept'), /\.pdf/);
  assert.doesNotMatch(root.querySelector('input[type=file]').getAttribute('accept'), /\.docx/);
  pick([{ name: 'notes.docx', size: 100 }]);
  assert.match(note(), /Word reader is unavailable/);
  assert.equal(api.uploads.length, 0);
  pick([{ name: 'thesis.pdf', size: 10 * 1024 * 1024 + 1 }]);
  assert.match(note(), /larger than 10 MB/);
  pick([{ name: 'sales.csv', size: 10 }]);
  assert.match(note(), /CSV in a new chat/, 'a CSV keeps its own new-chat path');
  pick([{ name: 'bug.py', size: 1200 }]);
  assert.equal(chip().dataset.state, 'chosen');
  assert.equal(api.uploads.length, 0, 'nothing is read until Send');
  const prompt = root.querySelector('[aria-label="Your question"]');
  prompt.value = 'Why does this crash?'; prompt.dispatchEvent(new window.Event('input'));
  root.querySelector('form.chat-composer').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(api.uploads.length, 1);
  assert.equal(api.uploads[0].name, 'bug.py');
  settle({ id: DOC, name: 'bug.py', kind: 'document', bytes: 1200, characters: 1100 }); await flush();
  const sent = api.posts.find(({ url }) => url === '/api/conversations/' + CHAT + '/turns');
  assert.ok(sent, 'the message was sent to the open chat');
  assert.equal(sent.body.attachmentId, DOC);
  assert.equal(sent.body.kind, 'general');
  assert.equal(sent.body.datasetId, undefined, 'not the CSV path');
  assert.equal(api.uploads.length, 1, 'read once');
  // The saved message shows its file and whether it was read whole.
  chat.open({ ...record, turns: [{ id: 'e1a7c0de-0000-4000-8000-000000000001', request: 'Why does this crash?', at: 2, action: 'respond',
    answer: { kind: 'text', text: 'Line 3 divides by zero.' }, attachment: { id: DOC, name: 'bug.py', bytes: 1200, scope: 'passages', excerpts: 2 } }] });
  const shown = root.querySelector('.chat-turn .chat-attachment');
  assert.ok(shown);
  assert.match(shown.textContent, /bug\.py/);
  assert.match(shown.textContent, /Too long to read whole: 2 excerpts used/);
});

test('a CSV answer renders as a result card with Download CSV and Save as a model', async t => {
  const reusable = [];
  const { window, chat, root } = chatFixture(t, {
    canBuildTools: () => true,
    onReusableModel: (source, request, file) => { reusable.push({ source, request, file }); return Object.assign(document.createElement('section'), { className: 'fixture-tool-card' }); },
  });
  const task = { id: CHAT, kind: 'conversation', recipeKind: null, datasetId: 'csv', filename: 'sales.csv', request: 'Top products last quarter', createdAt: 1,
    turns: [{ id: 't1', request: 'Top products last quarter', answer: { kind: 'text', text: 'Widget sold the most net units in Q3 2026.',
      leaders: [{ product: 'Widget', units: 40, prior: 30 }, { product: '=cmd()', units: 25, prior: null }], periods: { last: '2026-07-01', previous: '2026-04-01' } } }] };
  chat.observe({ tasks: [task], jobs: [], datasets: [DATASET] });
  chat.open(task); await flush();
  const card = root.querySelector('.result-card[data-kind=sales]');
  assert.ok(card, 'the answer is a result card');
  assert.equal(card.querySelector('.result-card-title').textContent, 'Top products · Q3 2026');
  assert.equal(card.querySelector('.result-card-summary').textContent, 'Widget sold the most net units in Q3 2026.');
  assert.ok(card.querySelector('.result-card-summary').classList.contains('chat-answer'), 'copy and share keep reading the answer text');
  assert.ok(card.querySelector('.result-kpis'));
  assert.ok(card.querySelector('.result-chart, svg'), 'with a chart');
  const table = card.querySelector('details.result-table');
  assert.ok(table && !table.open, 'the table is collapsed');
  assert.equal(card.querySelectorAll('tbody tr').length, 2);
  assert.equal(card.querySelector('tbody tr:nth-child(2) th').textContent, '=cmd()', 'file text is shown as text');
  assert.deepEqual([...card.querySelectorAll('.result-card-actions button:not([hidden])')].map(node => node.textContent), ['Save as a model', 'Download CSV']);
  button(card, 'Download CSV').click(); await flush();
  assert.match(card.querySelector('.result-card-status').textContent, /Downloaded the table as CSV|Downloading is not available/);
  button(card, 'Save as a model').click(); await flush();
  assert.equal(reusable.length, 1);
  assert.equal(reusable[0].source.id, 'csv');
  assert.equal(reusable[0].request, 'Top products last quarter');
  const flow = root.querySelector('.chat-flow');
  assert.equal(flow.hidden, false);
  assert.ok(flow.querySelector('.fixture-tool-card'), 'Make this a reusable model opens as a chat card');
  assert.match(flow.querySelector('.chat-attachment').textContent, /sales\.csv/);
  // Without reusable tools the action is hidden.
  const { chat: older, root: olderRoot } = chatFixture(t, { canBuildTools: () => false, onReusableModel: () => null });
  older.observe({ tasks: [task], jobs: [], datasets: [DATASET] }); older.open(task); await flush();
  const offered = button(olderRoot.querySelector('.result-card'), 'Save as a model');
  assert.ok(!offered || offered.hidden, 'Save as a model is not offered without reusable tools');
  void window;
});

test('result cards write safe CSV and describe a monthly report from its values', t => {
  dom(t);
  assert.equal(csvText(['Product', 'Units'], [['=SUM(A1)', 3], ['a,"b"', null], ['+1', Infinity]]),
    'Product,Units\r\n\'=SUM(A1),3\r\n"a,""b""",\r\n\'+1,\r\n');
  const runs = [];
  const card = trendResultCard({ trendResult: { definition: { metricLabel: 'Hours' }, datasetName: 'hours.csv', total: 30, counts: { included: 9 },
    months: [{ month: '2026-01', value: 10 }, { month: '2026-02', value: null }, { month: '2026-03', value: 20 }],
    comparisons: [{ change: null, percent: null }, { change: null, percent: null }] } },
  { actions: [{ id: 'open-report', label: 'Open full report', run: () => runs.push('open') }] });
  assert.equal(card.element.querySelector('.result-card-title').textContent, 'Hours by month');
  assert.equal(card.element.querySelector('.result-card-summary').textContent, 'Hours came to 30 across 3 months. Mar 2026 was 20. 1 month has no usable values.');
  assert.ok(card.element.querySelector('svg'), 'the trend chart');
  card.element.querySelector('[data-action=open-report]').click();
  assert.deepEqual(runs, ['open']);
  assert.equal(salesResultCard({ text: 'No rows.', leaders: [] }), null, 'no table, no card');
});

test('a monthly question reviews the report in a chat card: no calculation before confirmation', async t => {
  const calls = [], opened = [];
  const review = { jobId: 'review', plan: { intent: 'monthly_total', dateColumn: 'Date', valueMode: 'column', amountColumn: 'Hours' },
    dateHints: { dateFormat: 'iso', start: '2026-01-01', end: '2026-03-01', note: 'Confirm dates' }, dataset: { name: 'hours.csv', columns: ['Date', 'Hours'].map(name => ({ name })) } };
  let calculated = false;
  const api = {
    upload: async () => ({ id: 'hours', name: 'hours.csv', rows: 3, columns: [{ name: 'Date' }, { name: 'Hours' }] }),
    get: async path => {
      calls.push(['GET', path]);
      if (path === '/api/trends/setup') return { compatible: true, runtimeReady: true, modelCached: true };
      if (path === '/api/jobs/review') return { id: 'review', kind: 'trend-plan', status: 'ready' };
      if (path === '/api/jobs/calc') return { id: 'calc', kind: 'trend-calculate', status: 'ready' };
      if (path === '/api/tasks/trend-id') return { id: 'trend-id', kind: 'trend', request: 'Total hours by month', trendReview: review,
        ...(calculated ? { trendResult: { jobId: 'calc', datasetName: 'hours.csv', definition: { metricLabel: 'Hours' }, total: 30,
          months: [{ month: '2026-01', value: 10 }, { month: '2026-02', value: 20 }], comparisons: [{ change: 10, percent: 100 }] } } : {}) };
      return { tasks: [], jobs: [], trendTools: [] };
    },
    post: async (path, body) => {
      calls.push(['POST', path, body]);
      if (path === '/api/trends') return { taskId: 'trend-id', jobId: 'review' };
      if (path === '/api/trends/trend-id/calculate') { calculated = true; return { jobId: 'calc' }; }
      throw Error('unexpected ' + path);
    },
  };
  const { window } = dom(t);
  const trends = trendWorkspace(api, { card: true, renderResult: (task, { actions }) => trendResultCard(task, { actions }), onOpenReport: task => opened.push(task.id) });
  trends.setConnected(true);
  t.after(() => trends.dispose());
  const chat = conversationWorkspace(api, { canChat: () => true, canReviewCsv: () => true,
    onMonthlyReport: (source, request, files) => { trends.startMonthly(source, request, files); return trends.element; } });
  document.body.append(chat.element);
  const root = chat.element;
  const input = root.querySelector('input[aria-label="File to attach"]');
  Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'hours.csv', size: 300 }] });
  input.dispatchEvent(new window.Event('change')); await flush();
  const prompt = root.querySelector('[aria-label="Your question"]');
  prompt.value = 'Total hours by month'; prompt.dispatchEvent(new window.Event('input'));
  root.querySelector('form.chat-composer').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  const flow = root.querySelector('.chat-flow');
  assert.equal(flow.hidden, false, 'the review is a chat card');
  assert.equal(flow.querySelector('.chat-question').textContent, 'Total hours by month');
  assert.match(flow.querySelector('.chat-attachment').textContent, /hours\.csv/);
  assert.ok(flow.querySelector('.trend-workspace'));
  assert.equal(flow.querySelector('.trend-workspace h1'), null, 'card headings sit below the page heading');
  assert.ok(calls.some(([method, path]) => method === 'POST' && path === '/api/trends'));
  // Same validation as the page: Calculate without the confirmation does nothing.
  const form = flow.querySelector('form');
  form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(calls.some(([, path]) => path.endsWith('/calculate')), false, 'never calculates without explicit confirmation');
  assert.match(flow.textContent, /Confirm the definition/);
  flow.querySelector('[aria-label="I confirm this monthly definition"]').checked = true;
  form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  const calculate = calls.find(([, path]) => path === '/api/trends/trend-id/calculate');
  assert.equal(calculate[2].confirm, true);
  // The result appears in the chat as a result card.
  const card = flow.querySelector('.result-card[data-kind=trend]');
  assert.ok(card, 'the result is a card in the chat');
  assert.deepEqual([...card.querySelectorAll('.result-card-actions button:not([hidden])')].map(node => node.textContent),
    ['Save as a model', 'Download CSV', 'Open full report', 'Edit definition']);
  button(card, 'Open full report').click();
  assert.deepEqual(opened, ['trend-id']);
});

test('editing a failed message without planning sends the edit and asks for the download again', async t => {
  const { window } = dom(t);
  const posts = [];
  let fail = true;
  const api = {
    get: async path => path.startsWith('/api/conversations/setup')
      ? { runtimeReady: true, modelCached: false, downloadGB: 2.1, model: 'mlx-community/Qwen3-4B-4bit' } : { tasks: [], jobs: [] },
    post: async (url, body) => { posts.push({ url, body }); if (fail) throw Error('The Mac stopped responding.'); return { jobId: 'job' }; },
  };
  const chat = conversationWorkspace(api, { canChat: () => true, canPlanTasks: () => false });
  document.body.append(chat.element);
  const root = chat.element, form = root.querySelector('form');
  const prompt = root.querySelector('[aria-label="Your question"]');
  const submit = async () => { form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush(); };
  prompt.value = 'Explain tides'; prompt.dispatchEvent(new window.Event('input'));
  await submit();
  button(root.querySelector('.setup-card'), 'Download and continue').click(); await flush();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.request, 'Explain tides');
  assert.equal(posts[0].body.allowSetup, true);
  // The question is edited in place (no input event, as when a draft is restored).
  fail = false;
  prompt.value = 'Explain spring tides';
  await submit();
  assert.equal(posts.length, 1, 'the earlier download approval is not reused for a different message');
  assert.equal(root.querySelector('.setup-card').hidden, false, 'the download needs approval again');
  button(root.querySelector('.setup-card'), 'Download and continue').click(); await flush();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].body.request, 'Explain spring tides', 'the edit is what is sent');
});

test('a public lookup consent on the card covers only the question it was shown for', async t => {
  const { window } = dom(t);
  const posts = [];
  const task = { id: 'lookup-chat', kind: 'conversation', recipeKind: 'general', prepared: {}, model: { id: 'local' },
    turns: [{ id: 'draft', request: 'Revise the label', answer: { kind: 'text', text: 'Draft text.' } }] };
  const chat = conversationWorkspace({ post: async (url, body) => { posts.push({ url, body }); return { jobId: 'lookup' }; }, get: async () => ({ tasks: [task], jobs: [] }) },
    { canChat: () => true, canResearch: () => true, canFactCheck: () => true, canPlanTasks: () => true });
  document.body.append(chat.element);
  chat.open(task);
  const form = chat.element.querySelector('form');
  const prompt = chat.element.querySelector('[aria-label="Your question"]');
  const card = chat.element.querySelector('.lookup-card');
  prompt.value = 'Fact-check the Apollo 11 lunar landing date with NASA.';
  form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(card.hidden, false);
  // Editing the question withdraws the card: its Search button cannot send the new text.
  prompt.value = 'Fact-check the Apollo 12 crew with NASA.'; prompt.dispatchEvent(new window.Event('input'));
  assert.equal(card.hidden, true, 'the card closes when the question changes');
  assert.equal(posts.length, 0);
  form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(card.hidden, false);
  assert.equal(posts.length, 0, 'the new question needs its own consent');
  button(card, [...card.querySelectorAll('button')].find(node => /^Search /.test(node.textContent)).textContent).click(); await flush();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.request, 'Fact-check the Apollo 12 crew with NASA.');
  assert.equal(posts[0].body.confirmPublicLookup, true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
const button = (root, text) => [...root.querySelectorAll('button')].find(node => node.textContent.trim() === text);

// The retired CSV trends, Create a tool and Tools & tasks pages: deep links
// start a chat with a file, saved reports reopen as chat cards, and Open full
// report shows the read-only report view.
test('retired pages redirect to the chat, and a saved report reopens as a result card with its full report', async t => {
  const { document, window } = parseHTML(html);
  Object.assign(globalThis, { document, window, Node: window.Node });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  // LinkeDOM omits the browser select.value setter.
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { configurable: true,
    get() { return this.querySelector('option[selected]')?.value || ''; },
    set(v) { for (const o of this.querySelectorAll('option')) o.toggleAttribute('selected', o.value === v); } });
  const hadLocation = 'location' in globalThis;
  globalThis.location = { hash: '#csv-trends' };
  const now = Date.now();
  const report = { id: 'trend-1', kind: 'trend', request: 'Total hours by month', status: 'ready', createdAt: now,
    trendReview: { jobId: 'review' },
    trendResult: { jobId: 'calc', datasetName: 'hours.csv', definition: { metricLabel: 'Hours' }, total: 30,
      months: [{ month: '2026-01', value: 10 }, { month: '2026-02', value: 20 }], comparisons: [{ change: 10, percent: 100 }] } };
  const state = { tasks: [report], jobs: [], trendTools: [] };
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    const path = new URL(url).pathname;
    const body = path === '/api/health'
      ? { machine: { chip: 'Apple M4', memoryGB: 32 }, runtimes: {}, models: [], features: { generalConversations: true, csvTrends: true, salesConversations: true, reusableTools: true } }
      : path === '/api/tasks/trend-1' ? report : state;
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  };
  const $ = id => document.getElementById(id);
  t.after(() => {
    $('disconnect').click(); globalThis.fetch = original;
    if (!hadLocation) delete globalThis.location;
    delete globalThis.document; delete globalThis.window; delete globalThis.Node;
  });
  await import('../src/app.js');
  $('pair-token').value = 'fixture';
  $('pair-form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  // #csv-trends: a new chat that asks for a file.
  assert.equal($('conversation-view').hidden, false);
  assert.match($('conversation-view').querySelector('[aria-label="Your question"]').placeholder, /Ask about your file/);
  assert.equal($('trends-view'), null, 'the CSV trends page is gone');
  // The one-off report is Other saved work on Models.
  document.querySelector('.sidebar-heading[data-view=models]').click(); await flush();
  const row = $('other-work-list').querySelector('.other-work-row');
  assert.equal(row.querySelector('h3').textContent, 'Total hours by month');
  assert.equal(row.querySelector('p').textContent, 'Monthly report');
  const open = button(row, 'Total hours by month');
  assert.equal(open.getAttribute('aria-label'), 'Open Total hours by month');
  open.click(); await flush();
  // It reopens in the chat as a result card, without running a model.
  assert.equal($('conversation-view').hidden, false);
  const flow = $('conversation-view').querySelector('.chat-flow');
  assert.equal(flow.hidden, false);
  assert.equal(flow.querySelector('.chat-question').textContent, 'Total hours by month');
  const card = flow.querySelector('.result-card[data-kind=trend]');
  assert.ok(card);
  assert.equal(card.querySelector('.result-card-title').textContent, 'Hours by month');
  // Open full report: the read-only report view with a way back.
  button(card, 'Open full report').click(); await flush();
  assert.equal($('report-view').hidden, false);
  assert.equal($('page-name').textContent, 'Report');
  assert.ok($('report-view').querySelector('.trend-result table'));
  button($('report-view'), '← Back to chat').click(); await flush();
  assert.equal($('conversation-view').hidden, false);
  assert.ok($('conversation-view').querySelector('.chat-flow .result-card'), 'the card is still in the chat');
  // A new chat clears the card.
  $('new-chat').click(); await flush();
  assert.equal($('conversation-view').querySelector('.chat-flow').hidden, true);
});

test('Save as a model on a CSV answer opens the reusable model card and asks for the CSV again when only text columns are stored', async t => {
  const { document, window } = parseHTML(html);
  Object.assign(globalThis, { document, window, Node: window.Node });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { configurable: true,
    get() { return this.querySelector('option[selected]')?.value || ''; },
    set(v) { for (const o of this.querySelectorAll('option')) o.toggleAttribute('selected', o.value === v); } });
  const now = Date.now();
  const names = ['InvoiceNo', 'StockCode', 'Quantity', 'UnitPrice'];
  const chat = { id: 'sales-chat', kind: 'conversation', recipeKind: null, datasetId: 'csv-text', filename: 'sales.csv', request: 'Which product sold most last quarter?', createdAt: now,
    turns: [{ id: 't1', request: 'Which product sold most last quarter?', answer: { kind: 'text', text: 'Widget sold the most.', leaders: [{ product: 'Widget', units: 40 }], periods: { last: '2026-07-01' } } }] };
  const state = { tasks: [chat], jobs: [], trendTools: [], datasets: [{ id: 'csv-text', name: 'sales.csv', rows: 7, columns: names.map(name => ({ name, type: 'VARCHAR' })) }] };
  const typed = []; const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = path === '/api/health'
      ? { machine: {}, runtimes: {}, models: [], features: { generalConversations: true, salesConversations: true, reusableTools: true } }
      : path === '/api/datasets' && init.method === 'POST' ? (typed.push(path), { id: 'csv', name: 'sales.csv', rows: 7, columns: names.map(name => ({ name, type: 'INTEGER' })) })
      : path === '/api/tasks/sales-chat' ? chat : state;
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  };
  const $ = id => document.getElementById(id);
  t.after(() => { $('disconnect').click(); globalThis.fetch = original; delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  await import('../src/app.js?save-as-model');
  $('pair-token').value = 'fixture';
  $('pair-form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  $('sidebar').querySelector('[data-chat-id="sales-chat"]').click(); await flush();
  const answer = $('conversation-view').querySelector('.result-card[data-kind=sales]');
  assert.ok(answer, 'the CSV answer is a result card');
  button(answer, 'Save as a model').click(); await flush();
  const card = $('conversation-view').querySelector('.chat-flow .chat-tool-card');
  assert.ok(card, 'Make this a reusable model opens in the chat');
  assert.equal(card.querySelector('input[aria-label="Tool description"]').value, 'Which product sold most last quarter?');
  const row = card.querySelector('.chat-tool-file');
  assert.equal(row.hidden, false, 'text-only columns cannot train a sales model: choose the CSV again');
  assert.match(card.querySelector('.builder-columns').textContent, /No sales CSV attached/);
  const input = row.querySelector('input[type=file]');
  Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'sales.csv', size: 120 }] });
  input.dispatchEvent(new window.Event('change')); await flush();
  assert.deepEqual(typed, ['/api/datasets']);
  assert.match(row.textContent, /sales\.csv · ready/);
  assert.equal(card.querySelectorAll('.builder-columns select').length, 4, 'the column mapping uses the typed file');
});

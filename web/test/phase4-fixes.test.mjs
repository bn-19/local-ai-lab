import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { conversationWorkspace, REPEATABLE_REPORT } from '../src/conversation.js';
import { trendWorkspace, } from '../src/trends.js';
import { trendResultCard, resultCard } from '../src/result-card.js';

// Phase 4 review fixes: card drop zones, repeat intent, a running monthly card
// that is parked (not dropped), links without a user gesture, result card
// labelling and focus, and the background poller stopping when detached.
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

test('repeat intent: only an explicit ask to run again builds a reusable model', () => {
  const repeat = [
    'Make me a reusable sales report I can run every week',
    'Total sales by product for every new export',
    'Run this on each new file I upload',
    'I want weekly runs of the top products',
    'Monthly runs of revenue by region',
    'Automate the product summary',
    'Save this as a report I can use again',
    'Rerun this on next quarter’s export',
    'Top products, run it every week',
    'Whenever I get a new CSV, show the top products',
    'Each time I download the sales file, total it by product',
    'A repeatable report of refunds',
  ];
  const once = [
    'What were sales each quarter',
    'What were sales every quarter last year',
    'Create a report of the top products last quarter',
    'Make a table of weekly sales',
    'Show quarterly revenue',
    'Build a chart of daily totals',
    'Top products last quarter',
    'Which product sold most each week',
    'Create a model of churn',
    'Save the top products',
  ];
  for (const text of repeat) assert.equal(REPEATABLE_REPORT.test(text), true, 'repeat: ' + text);
  for (const text of once) assert.equal(REPEATABLE_REPORT.test(text), false, 'one answer: ' + text);
});

function chat(t, options = {}) {
  const { window } = dom(t);
  const uploads = [], posts = [];
  const api = {
    upload: async (file, opts) => { uploads.push({ name: file.name, opts }); return { id: 'csv', name: file.name, rows: 3, columns: [{ name: 'Date', type: 'VARCHAR' }] }; },
    get: async path => path.startsWith('/api/conversations/setup') ? { runtimeReady: true, modelCached: true } : { tasks: [], jobs: [] },
    post: async (url, body) => { posts.push({ url, body }); return { jobId: 'job' }; },
  };
  const workspace = conversationWorkspace(api, { canChat: () => true, canUseSalesCsv: () => true, ...options });
  document.body.append(workspace.element);
  const root = workspace.element;
  const prompt = root.querySelector('[aria-label="Your question"]');
  const input = root.querySelector('input[type=file]');
  const pick = files => { Object.defineProperty(input, 'files', { configurable: true, value: files }); input.dispatchEvent(new window.Event('change')); };
  const send = async text => { prompt.value = text; prompt.dispatchEvent(new window.Event('input')); root.querySelector('form.chat-composer').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush(); };
  return { window, api, uploads, posts, workspace, root, prompt, pick, send };
}

test('a drop on a card’s own drop zone does not start a new chat or attach to the composer', async t => {
  const { window, workspace, root } = chat(t);
  const zone = document.createElement('div');
  zone.className = 'fixture-drop';
  zone.addEventListener('drop', event => event.preventDefault());
  const card = document.createElement('section');
  const plain = document.createElement('p');
  card.append(zone, plain);
  workspace.showFlow({ request: 'Run Hours on a new file', card, kind: 'monthly' });
  const drop = target => {
    const event = new window.Event('drop', { cancelable: true, bubbles: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [{ name: 'next.csv', size: 4 }] } });
    target.dispatchEvent(event);
    return event;
  };
  drop(zone);
  assert.equal(workspace.inFlow(), true, 'the card stays');
  assert.equal(root.querySelector('.file-chip').hidden, true, 'the composer did not take the file');
  assert.doesNotMatch(root.textContent, /Started a new chat/);
  // Anywhere else inside the card attaches nothing, but the file never opens
  // in place of the app.
  assert.equal(drop(plain).defaultPrevented, true, 'the WebView does not navigate to the file');
  assert.equal(workspace.inFlow(), true);
  assert.equal(root.querySelector('.file-chip').hidden, true);
  // Outside the card, a drop starts a new chat with the file.
  drop(root.querySelector('.chat-dock'));
  assert.equal(workspace.inFlow(), false);
  assert.equal(root.querySelector('.file-chip-name').textContent, 'next.csv');
});

test('a running monthly card is locked, parked when the person moves on, and can be opened again', async t => {
  let running = true;
  const shown = [], monthly = [];
  const { workspace, root, uploads, pick, send } = chat(t, {
    canReviewCsv: () => true,
    flowLocked: kind => kind === 'monthly' && running,
    onFlowShown: kind => shown.push(kind),
    onMonthlyReport: (source, request) => { monthly.push(request); return document.createElement('section'); },
  });
  const review = document.createElement('section');
  review.className = 'fixture-review';
  workspace.showFlow({ request: 'Total hours by month', title: 'Total hours by month', card: review, kind: 'monthly' });
  assert.deepEqual(shown, ['monthly']);
  // Locked: a message sent under it does not drop it.
  await send('Something else');
  assert.equal(workspace.inFlow(), true);
  assert.match(root.querySelector('.chat-status').textContent, /Wait for the monthly report to finish/);
  // Moving on parks it, with an inline notice.
  workspace.newChat();
  const notice = root.querySelector('.chat-running-notice');
  assert.equal(workspace.inFlow(), false);
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /Monthly report still running · Open/);
  // A new monthly question offers the running one instead of failing.
  pick([{ name: 'hours.csv', size: 20 }]);
  await send('Total hours by month again');
  assert.equal(uploads.length, 0, 'no upload for a report that cannot start');
  assert.deepEqual(monthly, []);
  assert.match(root.querySelector('.chat-status').textContent, /still running\. Open it above/);
  // Open brings the same card back.
  [...notice.querySelectorAll('button')].find(node => node.textContent === 'Open').click();
  assert.equal(workspace.inFlow(), true);
  assert.ok(root.querySelector('.chat-flow .fixture-review'));
  assert.equal(notice.hidden, true);
  assert.deepEqual(shown, ['monthly', 'monthly']);
  // Once it finishes, moving on drops it and the notice stays away.
  running = false;
  workspace.newChat();
  assert.equal(root.querySelector('.chat-running-notice').hidden, true);
  // A parked card that finishes later clears its notice on the next update.
  running = true;
  workspace.showFlow({ request: 'Total hours by month', card: review, kind: 'monthly' });
  workspace.newChat();
  assert.equal(notice.hidden, false);
  running = false;
  workspace.observe({ tasks: [], jobs: [] });
  assert.equal(notice.hidden, true);
});

test('an old link focuses the composer with a hint instead of opening the file picker', t => {
  const { workspace, root, prompt } = chat(t);
  const input = root.querySelector('input[type=file]');
  let clicks = 0;
  input.click = () => { clicks++; };
  workspace.startWithFile('Ask about your file', { pick: false });
  assert.equal(clicks, 0, 'no file picker without a user gesture');
  assert.equal(document.activeElement, prompt);
  assert.equal(root.querySelector('.chat-status').textContent, 'Attach a file with +.');
  assert.equal(prompt.placeholder, 'Ask about your file');
  // A click on a starter still opens it.
  workspace.startWithFile('Ask about your file');
  assert.equal(clicks, 1);
});

test('result cards are labelled by their heading', t => {
  dom(t);
  const one = resultCard({ title: 'Hours by month', summary: 'Hours came to 30.' });
  const two = resultCard({ title: 'Top products', summary: 'Widget.' });
  for (const card of [one, two]) {
    const id = card.element.getAttribute('aria-labelledby');
    assert.ok(id);
    assert.equal(card.element.querySelector('.result-card-title').id, id);
  }
  assert.notEqual(one.element.getAttribute('aria-labelledby'), two.element.getAttribute('aria-labelledby'));
});

test('Edit definition moves focus to the review heading; the background poll stops when detached and resumes when shown', async t => {
  dom(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const planner = { id: 'model', kind: 'trend-plan', taskId: 'report', status: 'running', stage: 'Downloading the local model · 50 MB received' };
  const definition = { metricLabel: 'Sales', start: '2026-01-01', end: '2026-03-01', dateColumn: 'sale_date', valueMode: 'column', amountColumn: 'net_sales', dateFormat: 'iso' };
  const columns = ['sale_date', 'net_sales'].map(name => ({ name }));
  const saved = { id: 'report', kind: 'trend', request: 'Monthly sales',
    trendDraft: { confirmedOperation: 'monthly-sum', dataset: { name: 'sales.csv', columns }, plan: { intent: 'monthly_total', dateColumn: 'sale_date', valueMode: 'column', amountColumn: 'net_sales' } },
    trendResult: { jobId: 'calc', backgroundPlanJobId: 'model', definition, datasetName: 'sales.csv', total: 250, months: [], comparisons: [] } };
  let polls = 0;
  const flow = trendWorkspace({
    get: async route => { if (route === '/api/state') return { jobs: [planner], trendTools: [] }; polls++; return planner; },
    post: async () => ({}),
  }, { card: true, renderResult: (task, { actions }) => trendResultCard(task, { actions }) });
  t.after(() => flow.dispose());
  document.body.append(flow.element);
  flow.setConnected(true); await flow.open(saved); await flush();
  assert.equal(flow.active(), false, 'a saved result is not running');
  const before = polls;
  assert.ok(before >= 1);
  t.mock.timers.tick(1000); await flush();
  assert.equal(polls, before + 1, 'polls while shown');
  flow.element.remove();
  t.mock.timers.tick(1000); await flush();
  t.mock.timers.tick(5000); await flush();
  assert.equal(polls, before + 1, 'stops while detached');
  document.body.append(flow.element);
  flow.resume(); await flush();
  assert.equal(polls, before + 2, 'resumes when shown again');
  t.mock.timers.tick(1000); await flush();
  assert.equal(polls, before + 3);
  // Edit definition replaces the card with the review form: focus follows.
  const edit = flow.element.querySelector('[data-action=edit-definition]');
  assert.ok(edit);
  edit.click(); await flush();
  const heading = flow.element.querySelector('.trend-heading h2');
  assert.equal(heading.textContent, 'Review columns');
  assert.equal(document.activeElement, heading);
  assert.equal(heading.getAttribute('tabindex'), '-1');
});

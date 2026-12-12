import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
function dom(t, markup = '<!doctype html><html><body></body></html>') {
  const { document, window } = parseHTML(markup);
  Object.assign(globalThis, { document, window, Node: window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const { usagePanel, checkedDate, formatUsd, savedLine, SIZE_KEY } = await import('../src/usage-panel.js');

const base = { source: 'https://platform.claude.com/docs/en/about-claude/pricing', checked: '2026-12-12', verified: true };
const sonnet = { ...base, id: 'claude-sonnet-5-5', provider: 'Anthropic', product: 'Claude', model: 'Claude Sonnet 5.5', size: 'mid', inputPerMillion: 2, outputPerMillion: 10 };
const haiku = { ...base, id: 'claude-haiku-5-5', provider: 'Anthropic', product: 'Claude', model: 'Claude Haiku 5.5', size: 'small', inputPerMillion: 0.1, outputPerMillion: 0.5 };
const sol = { ...base, id: 'gpt-6-2-sol', provider: 'OpenAI', product: 'ChatGPT', model: 'GPT-6.2 Sol', size: 'mid', inputPerMillion: 2, outputPerMillion: 10, source: 'https://developers.openai.com/api/docs/pricing' };
const terra = { ...base, id: 'gpt-6-1-terra', provider: 'OpenAI', product: 'ChatGPT', model: 'GPT-6.1 Terra', size: 'small', inputPerMillion: 1, outputPerMillion: 5, source: 'https://developers.openai.com/api/docs/models/gpt-6.1-terra', verified: false };
const periods = {
  today: { inputTokens: 1500, outputTokens: 300, replies: 2, estimatedReplies: 1, usd: 0.006 },
  month: { inputTokens: 3500, outputTokens: 300, replies: 3, estimatedReplies: 1, usd: 0.01 },
  allTime: { inputTokens: 1003500, outputTokens: 1000300, replies: 4, estimatedReplies: 1, usd: 12.01 },
};
const totals = ({ hasUsage = true } = {}) => ({ basis: sonnet, bases: [sonnet, haiku, sol, terra], periods,
  savings: { estimate: true, hasUsage, pricing: 'pay-as-you-go API',
    localCost: { measured: false, usd: null },
    comparisons: [[sonnet, 0.01, 12.01], [haiku, 0.0005, 0.6], [sol, 0.01, 12.01], [terra, 0.005, 6.0]].map(([basis, month, allTime]) =>
      ({ basis, saved: hasUsage ? { today: month, month, allTime } : { today: null, month: null, allTime: null } })) } });
const memoryStorage = () => { const map = new Map(); return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), map }; };
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

test('Settings has a Savings tab of its own, hidden until the companion reports the meter', t => {
  const { document } = dom(t, html);
  const tab = document.getElementById('settings-tab-savings');
  assert.equal(tab.getAttribute('role'), 'tab');
  assert.equal(tab.hidden, true);
  const panel = document.getElementById('settings-panel-savings');
  assert.equal(panel.getAttribute('role'), 'tabpanel');
  assert.equal(panel.getAttribute('aria-labelledby'), 'settings-tab-savings');
  assert.ok(panel.querySelector('#settings-usage'));
  assert.equal(document.getElementById('settings-panel-general').querySelector('#settings-usage'), null);
});

test('copy helpers: checked date without a time zone shift, cents, and estimate headlines', () => {
  assert.equal(checkedDate('2026-12-12'), 'Dec 12, 2026');
  assert.equal(checkedDate(null), 'date not recorded');
  for (const [usd, text] of [[0, '$0.00'], [0.004, 'under $0.01'], [12.01, '$12.01'], [1234.5, '$1,234.50']]) assert.equal(formatUsd(usd), text);
  assert.equal(savedLine(12.01, 'allTime'), 'About $12.01 saved in total');
  assert.equal(savedLine(null, 'month'), 'No recorded usage this month yet');
});

test('the tab shows Claude and ChatGPT side by side, labelled Estimate, with the breakdown', async t => {
  dom(t);
  const calls = [], storage = memoryStorage();
  const panel = usagePanel({ get: async path => { calls.push(path); return totals(); } }, { storage });
  document.body.append(panel.element);
  await panel.load();
  assert.deepEqual(calls, ['/api/usage/cloud-cost']);
  const cards = [...panel.element.querySelectorAll('.savings-card')];
  assert.deepEqual(cards.map(card => card.querySelector('.savings-product').textContent), ['Claude Estimate', 'ChatGPT Estimate']);
  assert.equal(cards[0].querySelector('.savings-headline').textContent, 'About $0.01 saved this month');
  assert.equal(cards[0].querySelector('.savings-total').textContent, 'About $12.01 saved in total');
  const text = panel.element.textContent;
  assert.match(text, /Estimate: how it was worked out/);
  assert.match(text, /pay-as-you-go API prices for similar usage, not subscription plans/);
  assert.match(text, /Claude Sonnet 5\.5 \(Anthropic\): \$2\.00 per million tokens in, \$10\.00 per million tokens out, pay-as-you-go API price checked Dec 12, 2026\./);
  assert.match(text, /not measured, so it is not subtracted/);
  assert.equal(panel.element.querySelector('.usage-estimated').hidden, false);
  assert.equal(panel.element.querySelector('.savings-unverified'), null);
  // Smaller models: Terra's price is unverified and says so.
  const small = panel.element.querySelector('input[value=small]');
  small.checked = true;
  small.dispatchEvent(new window.Event('change', { bubbles: true }));
  await flush();
  assert.equal(storage.map.get(SIZE_KEY), 'small');
  assert.match(panel.element.textContent, /Compared with GPT-6\.1 Terra API prices/);
  assert.match(panel.element.querySelector('.savings-unverified').textContent, /Price unverified/);
  assert.match(panel.element.textContent, /Unverified: this price could not be confirmed/);
  assert.doesNotMatch(panel.element.textContent, /carbon|CO2|energy|green|planet|emission|climate/i);
});

test('no recorded usage: a plain empty state, not $0 as a saving', async t => {
  dom(t);
  const panel = usagePanel({ get: async () => totals({ hasUsage: false }) }, { storage: memoryStorage() });
  document.body.append(panel.element);
  await panel.load();
  assert.equal(panel.element.querySelector('.savings-empty').hidden, false);
  assert.equal(panel.element.querySelectorAll('.savings-card').length, 0);
  assert.doesNotMatch(panel.element.textContent, /\$0\.00/);
});

test('unavailable before connecting, and a failed load offers Try again', async t => {
  dom(t);
  let connected = false, fail = true;
  const api = { get: async () => { if (fail) throw Error('Local Lab is not running'); return totals(); } };
  const panel = usagePanel(api, { available: () => connected, storage: memoryStorage() });
  document.body.append(panel.element);
  await panel.load();
  assert.match(panel.element.textContent, /Connect your Mac to see this estimate/);
  connected = true;
  await panel.load();
  assert.match(panel.element.textContent, /Savings couldn’t be loaded/);
  fail = false;
  panel.element.querySelector('.state-actions button').click();
  await flush();
  assert.match(panel.element.textContent, /About \$12\.01 saved in total/);
});

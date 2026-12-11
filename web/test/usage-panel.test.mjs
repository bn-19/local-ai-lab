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
const { usagePanel, costLine, checkedDate, formatUsd, BASIS_KEY } = await import('../src/usage-panel.js');

const sonnet = { id: 'claude-sonnet-5-5', provider: 'Anthropic', model: 'Claude Sonnet 5.5', inputPerMillion: 2, outputPerMillion: 10,
  source: 'https://platform.claude.com/docs/en/about-claude/pricing', checked: '2026-12-11', note: 'Base prices.' };
const mini = { id: 'gpt-5-mini', provider: 'OpenAI', model: 'GPT-5 mini', inputPerMillion: 0.25, outputPerMillion: 2,
  source: 'https://developers.openai.com/api/docs/models/gpt-5-mini', checked: '2026-12-11' };
const totals = (basis = sonnet, estimatedReplies = 1) => ({ basis, bases: [sonnet, mini],
  periods: {
    today: { inputTokens: 1500, outputTokens: 300, replies: 2, estimatedReplies, usd: 0.006 },
    month: { inputTokens: 3500, outputTokens: 300, replies: 3, estimatedReplies, usd: 0.01 },
    allTime: { inputTokens: 1003500, outputTokens: 1000300, replies: 4, estimatedReplies, usd: 12.01 },
  },
  note: 'An estimate from tokens processed on this Mac, priced at the listed API prices. It excludes the cost of the Mac and its electricity.' });
const memoryStorage = () => { const map = new Map(); return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), map }; };
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

test('Settings › General mounts the cloud price comparison next to Your data', t => {
  const { document } = dom(t, html);
  const general = document.getElementById('settings-panel-general');
  assert.ok(general.querySelector('#settings-usage'));
});

test('copy helpers: checked date without a time zone shift, cents and the one-line summary', () => {
  assert.equal(checkedDate('2026-12-11'), 'Dec 11, 2026');
  assert.equal(checkedDate('2026-01-01'), 'Jan 1, 2026');
  assert.equal(checkedDate(null), 'date not recorded');
  assert.equal(checkedDate('2026-13-01'), 'date not recorded');
  for (const [usd, text] of [[0, '$0.00'], [0.004, 'under $0.01'], [0.006, '$0.01'], [12.01, '$12.01'], [1234.5, '$1,234.50']])
    assert.equal(formatUsd(usd), text);
  assert.equal(costLine(12.01, sonnet), 'About $12.01 at Claude Sonnet 5.5 list prices (checked Dec 11, 2026)');
  assert.match(costLine(1, null), /No checked price/);
});

test('the panel shows totals, the basis and its source, and the estimate note when counts were estimated', async t => {
  dom(t);
  const calls = [], storage = memoryStorage();
  const api = { get: async path => { calls.push(path); return path.includes('basis=gpt-5-mini') ? totals(mini, 0) : totals(); } };
  const panel = usagePanel(api, { storage });
  document.body.append(panel.element);
  assert.equal(panel.element.querySelector('h4').textContent, 'Cloud price comparison');
  await panel.load();
  assert.deepEqual(calls, ['/api/usage/cloud-cost']);
  const text = panel.element.textContent;
  assert.match(text, /About \$12\.01 at Claude Sonnet 5\.5 list prices \(checked Dec 11, 2026\)/);
  assert.match(text, /Today\$0\.01 · 1,800 tokens/);
  assert.match(text, /This month\$0\.01 · 3,800 tokens/);
  assert.match(text, /All time\$12\.01 · 2,003,800 tokens/);
  assert.match(text, /\$2\.00 input and \$10\.00 output per million tokens, list price/);
  assert.match(text, /excludes the cost of the Mac and its electricity/);
  assert.equal(panel.element.querySelector('.usage-estimated').hidden, false);
  assert.equal(panel.element.querySelector('.usage-source').getAttribute('href'), sonnet.source);
  assert.equal(panel.element.querySelector('.usage-source').getAttribute('rel'), 'noopener noreferrer');
  const select = panel.element.querySelector('#usage-basis');
  assert.deepEqual([...select.querySelectorAll('option')].map(option => option.value), ['claude-sonnet-5-5', 'gpt-5-mini']);

  select.value = 'gpt-5-mini';
  select.dispatchEvent(new window.Event('change'));
  await flush();
  assert.equal(storage.map.get(BASIS_KEY), 'gpt-5-mini', 'the choice is kept on this device');
  assert.equal(calls.at(-1), '/api/usage/cloud-cost?basis=gpt-5-mini');
  assert.match(panel.element.textContent, /at GPT-5 mini list prices/);
  assert.equal(panel.element.querySelector('.usage-estimated').hidden, true);
  assert.doesNotMatch(panel.element.textContent, /carbon|CO2|energy|green|planet|emission|climate/i);
});

test('unavailable before connecting, and a failed load offers Try again', async t => {
  dom(t);
  let connected = false, fail = true;
  const api = { get: async () => { if (fail) throw Error('Local Lab is not running'); return totals(); } };
  const panel = usagePanel(api, { available: () => connected, storage: memoryStorage() });
  document.body.append(panel.element);
  await panel.load();
  assert.match(panel.element.textContent, /Connect your Mac to see this comparison/);
  assert.equal(panel.element.querySelector('.usage-body').hidden, true);
  connected = true;
  await panel.load();
  assert.match(panel.element.textContent, /Usage couldn’t be loaded/);
  fail = false;
  panel.element.querySelector('.state-actions button').click();
  await flush();
  assert.match(panel.element.textContent, /About \$12\.01/);
});

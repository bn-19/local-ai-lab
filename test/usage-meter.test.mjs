// The cloud price comparison: token capture from local runtime responses, the
// cost math, the price table, the totals route, and the turn tally through
// runConversation (fixtures/turn-usage.mjs). Nothing leaves this process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CHARS_PER_TOKEN, estimateTokens, callUsage, ollamaUsage, mlxUsage, beginUsage, recordUsage, endUsage,
  cloudCost, formatUsd, usageTotals, usageRoute,
} from '../lib/usage-meter.mjs';
import { CLOUD_PRICE_BASES, DEFAULT_PRICE_BASIS, priceBases, priceBasis } from '../lib/cloud-price-basis.mjs';

const basis = (inputPerMillion, outputPerMillion) => ({ inputPerMillion, outputPerMillion });

test('cost math: list price per million tokens, kept to a millionth of a dollar', () => {
  const cases = [
    { name: 'zero tokens', tokens: { inputTokens: 0, outputTokens: 0 }, rates: basis(2, 10), usd: 0 },
    { name: 'one million each', tokens: { inputTokens: 1e6, outputTokens: 1e6 }, rates: basis(2, 10), usd: 12 },
    { name: 'a typical reply', tokens: { inputTokens: 1200, outputTokens: 300 }, rates: basis(2, 10), usd: 0.0054 },
    { name: 'one input token', tokens: { inputTokens: 1, outputTokens: 0 }, rates: basis(0.1, 0.5), usd: 0 },
    { name: 'rounds to the nearest millionth', tokens: { inputTokens: 7, outputTokens: 3 }, rates: basis(0.25, 2), usd: 0.000008 },
    { name: 'a fractional price stays exact', tokens: { inputTokens: 1e6, outputTokens: 1e6 }, rates: basis(0.1, 0.5), usd: 0.6 },
    { name: 'missing fields count as zero', tokens: {}, rates: basis(2, 10), usd: 0 },
    { name: 'free basis', tokens: { inputTokens: 5000, outputTokens: 5000 }, rates: basis(0, 0), usd: 0 },
  ];
  for (const { name, tokens, rates, usd } of cases) assert.equal(cloudCost(tokens, rates), usd, name);
  assert.equal(cloudCost({ inputTokens: 10 }, null), null, 'no basis, no figure');
});

test('display: cents, "under $0.01" for a tiny non-zero amount, never negative', () => {
  const cases = [[0, '$0.00'], [-1, '$0.00'], [NaN, '$0.00'], [null, '$0.00'], [0.000008, 'under $0.01'], [0.0049, 'under $0.01'],
    [0.005, '$0.01'], [0.0054, '$0.01'], [0.125, '$0.13'], [12, '$12.00'], [1234.5, '$1,234.50']];
  for (const [usd, text] of cases) assert.equal(formatUsd(usd), text, String(usd));
});

test('token capture: runtime counts when reported, a labelled chars/4 estimate otherwise', () => {
  assert.equal(CHARS_PER_TOKEN, 4);
  const cases = [
    { name: 'Ollama counts', usage: ollamaUsage({ inputTokens: 812, tokens: 95, value: { text: 'x' } }, 'ignored'), expect: { inputTokens: 812, outputTokens: 95, estimated: false } },
    { name: 'Ollama without counts', usage: ollamaUsage({ value: { text: 'abcd' } }, 'x'.repeat(40)), expect: { inputTokens: 10, outputTokens: 4, estimated: true } },
    { name: 'Ollama with output count only', usage: ollamaUsage({ tokens: 7, value: 'yo' }, 'abcde'), expect: { inputTokens: 2, outputTokens: 7, estimated: true } },
    { name: 'MLX with counts', usage: mlxUsage({ raw: 'hi', promptTokens: 300, generationTokens: 20 }, 'x'), expect: { inputTokens: 300, outputTokens: 20, estimated: false } },
    { name: 'MLX worker today (no counts)', usage: mlxUsage({ raw: 'x'.repeat(9), complete: true }, 'y'.repeat(16)), expect: { inputTokens: 4, outputTokens: 3, estimated: true } },
    { name: 'nonsense counts are not trusted', usage: callUsage({ inputTokens: -5, outputTokens: 'many', input: 'abcd', output: '' }), expect: { inputTokens: 1, outputTokens: 0, estimated: true } },
    { name: 'zero counted tokens', usage: callUsage({ inputTokens: 0, outputTokens: 0 }), expect: { inputTokens: 0, outputTokens: 0, estimated: false } },
  ];
  for (const { name, usage, expect } of cases) assert.deepEqual(usage, expect, name);
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens('abcde'), 2, 'rounded up');
});

test('the per-reply tally adds calls only while it is open and forgets it when closed', () => {
  recordUsage('job-a', { inputTokens: 10, outputTokens: 1, estimated: false });
  assert.equal(endUsage('job-a'), null, 'nothing recorded without an open tally');
  beginUsage('job-a');
  recordUsage('job-a', { inputTokens: 100, outputTokens: 20, estimated: false });
  recordUsage('job-a', { inputTokens: 50, outputTokens: 5, estimated: true });
  recordUsage('job-b', { inputTokens: 999, outputTokens: 999, estimated: false });
  assert.deepEqual(endUsage('job-a'), { inputTokens: 150, outputTokens: 25, calls: 2, estimatedCalls: 1 });
  assert.equal(endUsage('job-a'), null, 'closed once');
  beginUsage('job-c');
  assert.equal(endUsage('job-c'), null, 'a reply without a model call records nothing');
});

test('generateText records Ollama prompt_eval_count and eval_count, including the longer retry', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const digest = '359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7';
  const replies = [
    { message: { content: 'Partial' }, done_reason: 'length', prompt_eval_count: 410, eval_count: 256 },
    { message: { content: 'Whole reply' }, done_reason: 'stop', prompt_eval_count: 410, eval_count: 300 },
  ];
  const urls = [];
  globalThis.fetch = async url => {
    urls.push(String(url));
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'qwen3:4b', digest: 'sha256:' + digest, size: 1 }] });
    return Response.json(replies.shift());
  };
  const { generateText } = await import('../lib/conversation-model.mjs');
  const job = { id: crypto.randomUUID() };
  beginUsage(job.id);
  const model = { id: 'qwen3:4b', digest, runtime: 'ollama', context: 8192 };
  const result = await generateText(job, model, null, null, new AbortController().signal, 'system', null, 256,
    [{ role: 'system', content: 'system' }, { role: 'user', content: 'Say hello' }]);
  assert.equal(result.value, 'Whole reply');
  assert.deepEqual(endUsage(job.id), { inputTokens: 820, outputTokens: 556, calls: 2, estimatedCalls: 0 });
  assert.ok(urls.every(url => url.startsWith('http://127.0.0.1:')), 'only the local runtime was contacted');
});

test('price table: every offered basis has a list price, an https source and the day it was checked', () => {
  const offered = priceBases();
  assert.ok(offered.length >= 2);
  for (const entry of offered) {
    assert.ok(entry.provider && entry.model && entry.id, entry.id);
    assert.ok(Number.isFinite(entry.inputPerMillion) && entry.inputPerMillion >= 0, entry.id);
    assert.ok(Number.isFinite(entry.outputPerMillion) && entry.outputPerMillion >= 0, entry.id);
    assert.match(entry.source, /^https:\/\//);
    assert.match(entry.checked, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(!Number.isNaN(Date.parse(entry.checked)));
  }
  const placeholders = CLOUD_PRICE_BASES.filter(entry => entry.placeholder);
  for (const entry of placeholders) {
    assert.equal(entry.inputPerMillion, null, 'a placeholder carries no guessed price');
    assert.ok(!offered.includes(entry), 'a placeholder is never offered');
  }
  const fallback = priceBasis(DEFAULT_PRICE_BASIS);
  assert.equal(fallback.id, DEFAULT_PRICE_BASIS);
  assert.equal(fallback.tier, 'mid-tier general model');
  assert.equal(priceBasis('unknown').id, DEFAULT_PRICE_BASIS);
  for (const entry of placeholders) assert.equal(priceBasis(entry.id).id, DEFAULT_PRICE_BASIS);
  assert.equal(priceBasis('gpt-5-mini').id, 'gpt-5-mini');
});

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const turn = (when, inputTokens, outputTokens, estimatedCalls = 0) => ({ id: crypto.randomUUID(), at: when, usage: { inputTokens, outputTokens, calls: 1, estimatedCalls } });
const records = () => ({
  'task:a': { kind: 'conversation', turns: [turn(at(2026, 12, 11, 9), 1000, 200), turn(at(2026, 12, 11, 10), 500, 100, 1), { id: 'instant', at: at(2026, 12, 11), answer: {} }] },
  'task:b': { kind: 'conversation', turns: [turn(at(2026, 12, 2), 2000, 0), turn(at(2026, 11, 30), 1e6, 1e6)] },
  'task:csv': { kind: 'csv', turns: [turn(at(2026, 12, 11), 9e9, 9e9)] },
  'job:x': { usage: { inputTokens: 9e9, outputTokens: 9e9, calls: 1 } },
  'task:broken': { kind: 'conversation', turns: [{ at: at(2026, 12, 11), usage: { inputTokens: 'lots' } }, null] },
});

test('totals for today, this month and all time come from saved chat turns in local time', () => {
  const now = at(2026, 12, 11, 15);
  const result = usageTotals(records(), { now });
  assert.equal(result.basis.id, DEFAULT_PRICE_BASIS);
  assert.deepEqual(result.periods.today, { inputTokens: 1500, outputTokens: 300, replies: 2, estimatedReplies: 1, usd: 0.006 });
  assert.deepEqual(result.periods.month, { inputTokens: 3500, outputTokens: 300, replies: 3, estimatedReplies: 1, usd: 0.01 });
  assert.equal(result.periods.allTime.replies, 4);
  assert.equal(result.periods.allTime.usd, 12.01);
  assert.match(result.note, /excludes the cost of the Mac and its electricity/);
  const cheaper = usageTotals(records(), { now, basisId: 'claude-haiku-5-5' });
  assert.equal(cheaper.periods.allTime.usd, Math.round((1003500 * 0.1 + 1000300 * 0.5)) / 1e6);
  const empty = usageTotals({}, { now });
  assert.deepEqual(empty.periods.allTime, { inputTokens: 0, outputTokens: 0, replies: 0, estimatedReplies: 0, usd: 0 });
  // A turn saved just after midnight belongs to the new day, one just before to the old.
  const midnight = usageTotals({ 'task:m': { kind: 'conversation', turns: [turn(at(2026, 12, 11, 0) + 1, 10, 0), turn(at(2026, 12, 11, 0) - 1, 20, 0)] } }, { now });
  assert.equal(midnight.periods.today.inputTokens, 10);
  assert.equal(midnight.periods.month.inputTokens, 30);
});

test('GET /api/usage/cloud-cost returns the totals, honours ?basis and refuses other methods', async () => {
  const read = async () => records(), now = at(2026, 12, 11, 15);
  assert.equal(await usageRoute({ method: 'GET', pathname: '/api/usage', read, now }), null, 'other paths pass through');
  const ok = await usageRoute({ method: 'GET', pathname: '/api/usage/cloud-cost', searchParams: new URLSearchParams(), read, now });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.basis.id, DEFAULT_PRICE_BASIS);
  assert.ok(ok.body.bases.every(entry => !entry.placeholder));
  assert.deepEqual(Object.keys(ok.body.periods), ['today', 'month', 'allTime']);
  const chosen = await usageRoute({ method: 'GET', pathname: '/api/usage/cloud-cost', searchParams: new URLSearchParams('basis=gpt-5-mini'), read, now });
  assert.equal(chosen.body.basis.id, 'gpt-5-mini');
  const placeholder = await usageRoute({ method: 'GET', pathname: '/api/usage/cloud-cost', searchParams: new URLSearchParams('basis=google-gemini-placeholder'), read, now });
  assert.equal(placeholder.body.basis.id, DEFAULT_PRICE_BASIS);
  for (const method of ['POST', 'DELETE', 'PATCH'])
    assert.equal((await usageRoute({ method, pathname: '/api/usage/cloud-cost', read, now })).status, 405, method);
});

test('the server routes the cost meter and the health check advertises it', async () => {
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /pathname === '\/api\/usage\/cloud-cost'/);
  const health = await readFile(new URL('../lib/health.mjs', import.meta.url), 'utf8');
  assert.match(health, /cloudCostMeter: true/);
});

test('a reply saves its token counts on the turn; failures and instant answers record nothing', () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', fileURLToPath(new URL('./fixtures/turn-usage.mjs', import.meta.url))], { encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('no environmental claims in the cost meter code or copy', async () => {
  const files = ['../lib/usage-meter.mjs', '../lib/cloud-price-basis.mjs', '../web/src/usage-panel.js'];
  for (const file of files) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /carbon|CO2|energy|green|planet|emission|climate|sustainab|eco-?friendly|environment/i, file);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { quarterTrainingData, passedQuarterChecks } from '../lib/quarter-recipe.mjs';

test('admission, failed checks, cancelled turns and changed files preserve saved history', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sales-chat-queue-'));
  try {
    const file = fileURLToPath(new URL('./fixtures/sales-conversation.mjs', import.meta.url));
    const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', file], {
      cwd: dir,
      timeout: 10000,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('only a selected model passing every independent intent check can answer', () => {
  const splits = quarterTrainingData();
  const requests = Object.values(splits)
    .flat()
    .map((c) => c.request);
  assert.equal(new Set(requests).size, requests.length);
  const cases = splits.final.map((c) => ({ ...c, passed: true, plan: c.expected }));
  const good = { score: cases.length, cases },
    bad = {
      score: cases.length - 1,
      cases: cases.map((c, i) => (i ? c : { ...c, passed: false })),
    };
  for (const selected of ['baseline', 'adapter']) {
    const key = selected === 'baseline' ? 'baseline' : 'adapted';
    assert.equal(passedQuarterChecks({ selected, total: cases.length, [key]: good }), true);
    assert.equal(passedQuarterChecks({ selected, total: cases.length, [key]: bad }), false);
    assert.equal(
      passedQuarterChecks({
        selected,
        total: cases.length,
        [key]: { ...good, cases: cases.slice(1) },
      }),
      false,
    );
  }
});
test('answers and follow-ups use the same net-unit leaders and completed quarters, including ties and absent history', async () => {
  const old = process.cwd(),
    dir = await mkdtemp(path.join(tmpdir(), 'sales-chat-'));
  process.chdir(dir);
  try {
    await mkdir('.local-lab/data', { recursive: true });
    const { profile } = await import('../lib/data.mjs');
    const { quarterAnswer, salesPeriods, salesColumns } = await import('../lib/quarter-sales.mjs');
    const periods = salesPeriods(new Date(2026, 0, 20));
    assert.deepEqual(periods, { previous: '2025-07-01', last: '2025-10-01', end: '2026-01-01' });
    const id = randomUUID();
    await writeFile(
      '.local-lab/data/' + id + '.csv',
      'date,product,units\n2025-07-01,A,3\n2025-10-01,A,12\n2025-12-01,A,-2\n2025-12-31,B,10\n2026-01-01,C,99\n',
    );
    const ds = await profile(id, 'example.csv', { textOnly: true });
    assert.throws(() => salesColumns({ columns: [...ds.columns, { name: 'OrderDate' }] }), /date/);
    const first = await quarterAnswer(ds, periods, 'rank'),
      second = await quarterAnswer(ds, periods, 'compare');
    assert.match(first.text, /A, B tied.*10 net units/);
    assert.match(second.text, /7 more units/);
    assert.match(second.text, /no recorded sales for this product in Q3/);
    const other = await quarterAnswer(ds, salesPeriods(new Date(2027, 3, 1)), 'rank');
    assert.equal(other.leaders.length, 0);
    const attach = async (rows) => {
      const datasetId = randomUUID();
      await writeFile('.local-lab/data/' + datasetId + '.csv', 'date,product,units\n' + rows);
      return profile(datasetId, 'quality.csv', { textOnly: true });
    };
    const badDate = await attach('2025-11-31,A,7\n');
    await assert.rejects(quarterAnswer(badDate, periods, 'rank'), /valid YYYY-MM-DD date/);
    const badHistory = await attach('2025-07-01,A,unknown\n2025-11-01,A,0\n');
    assert.equal((await quarterAnswer(badHistory, periods, 'rank')).leaders[0].units, 0);
    await assert.rejects(quarterAnswer(badHistory, periods, 'compare'), /whole-number quantity/);
  } finally {
    process.chdir(old);
    await rm(dir, { recursive: true, force: true });
  }
});

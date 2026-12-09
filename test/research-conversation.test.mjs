import test from 'node:test';
import assert from 'node:assert/strict';
import { researchSources, passagesFor } from '../lib/research-sources.mjs';
import { sourcedClaims } from '../lib/research-conversation.mjs';

test('answers are selected from the fetched passages even if the model also supplies fabricated prose or links', () => {
  const docs = [
    {
      text: 'The northern station measured 17 millimeters of rain in April. Records from the southern station reported 41 millimeters that month.',
    },
  ];
  const ps = passagesFor(docs, 'What did the northern station measure in April?', 'north rain');
  const [answer] = sourcedClaims(
    { passages: [ps[0].id], text: 'It measured 99 millimeters.', url: 'https://bogus.invalid' },
    ps,
  );
  assert.equal(answer.text, 'The northern station measured 17 millimeters of rain in April.');
  assert.ok(docs[0].text.includes(answer.quote));
  assert.equal(answer.source, 0);
  assert.throws(() => sourcedClaims({ passages: [300] }, ps), /IDs/);
  assert.deepEqual(sourcedClaims({ passages: [] }, ps), []);
});

test('source outages remain distinguishable from no matches, and a failed publisher can leave usable evidence', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let mode = 'offline';
  const read = [];
  globalThis.fetch = async (input, { redirect }) => {
    const url = new URL(input);
    read.push(url);
    assert.equal(redirect, 'error');
    if (mode === 'offline' || url.hostname === 'www.nasa.gov') throw Error('offline');
    if (url.searchParams.has('list'))
      return Response.json({ query: { search: mode === 'empty' ? [] : [{ pageid: 7 }] } });
    return Response.json({
      query: {
        pages: [
          {
            title: 'Basin',
            extract: 'The basin received rain during the winter season.',
            revisions: [{ revid: 120, timestamp: '2024-01-01T00:00:00Z' }],
          },
        ],
      },
    });
  };
  const run = () =>
    researchSources(
      { query: 'basin', subject: 'basin', question: 'what happened', space: mode === 'partial' },
      new AbortController().signal,
    );
  await assert.rejects(run(), /Could not read public sources/);
  mode = 'empty';
  assert.deepEqual((await run()).articles, []);
  mode = 'partial';
  const result = await run();
  assert.deepEqual(result.unavailable, ['NASA']);
  assert.equal(result.articles[0].url, 'https://en.wikipedia.org/w/index.php?oldid=120');
  assert.ok(read.every((r) => ['en.wikipedia.org', 'www.nasa.gov'].includes(r.host)));
});

test('a calendar follow-up keeps the date and event together, including across a month boundary', () => {
  const text =
    'The grand opening celebration in 1999 began on April 30 and ran all week. The next day, Mayor Marian A. Pearson announced the official start of vehicle traffic at noon.\nAs part of the twentieth anniversary the city again closed streets to traffic on April 30.';
  const ps = passagesFor(
    [{ title: 'Linden Crossing', text }],
    'When did it open to cars?',
    'Linden Crossing opening',
  );
  assert.match(ps[0].text, /Marian A\. Pearson/);
  const claims = sourcedClaims({ passages: [ps[0].id] }, ps);
  assert.equal(claims.length, 2);
  assert.match(claims[0].text, /April 30/);
  assert.equal(claims[1].inferredDate, 'May 1, 1999');
  assert.ok(ps.every((p) => !p.text.includes('anniversary')));
  const ambiguous = sourcedClaims({ passages: [1] }, [
    { id: 1, source: 0, text: ps[0].text, anchor: 'April 30, 1999 and May 5, 2000 were recorded.' },
  ]);
  assert.equal(ambiguous.at(-1).inferredDate, undefined);
});

test('a date reference stays in the same excerpt as the event and an unrelated open letter is excluded', () => {
  const source =
    'In 1961 the grand opening of Central Pier began on April 2 and lasted all week. The day before cars were allowed on the pier, the visitors crossed the water on foot.';
  const other = 'An organization published an open letter about Central Pier on May 4, 2001.';
  const passages = passagesFor(
    [
      { title: 'Central Pier', text: source },
      { title: 'Central Pier events', text: other },
    ],
    'When did Central Pier open to pedestrians?',
    'Central Pier opening pedestrian',
  );
  const matched = passages.find((p) => p.text.includes('on foot'));
  assert.equal(matched.text, source);
  assert.ok(passages.every((p) => p.source === 0));
  assert.deepEqual(
    sourcedClaims({ passages: [matched.id] }, passages).map((c) => c.text),
    [source],
  );
});

test('an explicit publisher gets only the approved query and cannot fall back to another publisher', async t => {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const calls = [];
  globalThis.fetch = async (input, { signal, redirect }) => {
    const url = new URL(input);
    calls.push(url);
    assert.equal(redirect, 'error');
    assert.equal(signal.aborted, false);
    if (url.hostname === 'www.nasa.gov') throw Error('NASA unavailable');
    return Response.json({ query:{ pages:[], search:[] } });
  };
  const signal = new AbortController().signal;
  await assert.rejects(researchSources({
    provider:'NASA', query:'Apollo 11 landing date', subject:'Apollo 11 landing date',
    question:'Apollo 11 landing date', context:'Private draft canary',
  }, signal), /from NASA/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].hostname, 'www.nasa.gov');
  assert.equal(calls[0].searchParams.get('search'), 'Apollo 11 landing date');
  assert.doesNotMatch(decodeURIComponent(calls[0].href), /Private|canary/i);
  await researchSources({ provider:'Wikipedia', space:true, query:'Apollo 11', subject:'Apollo 11', question:'Apollo 11' }, signal);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].hostname, 'en.wikipedia.org');
});

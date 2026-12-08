import test from 'node:test';
import assert from 'node:assert/strict';
import { tripDates, weeklyHours } from '../lib/trip-calendar.mjs';
import { planCity, savedTripSource } from '../lib/city-itinerary.mjs';
import { tripThemes, discoverCity, scheduleText, requiresGuidedTour } from '../lib/city-guide.mjs';
import { publicWebURL } from '../lib/trip-public-pages.mjs';

test('dates cross month boundaries, reject invalid ranges and leave undated weekends open', () => {
  assert.deepEqual(tripDates('August 31 to September 1, 2027'), ['2027-08-31', '2027-09-01']);
  assert.deepEqual(tripDates('December 5–6, 2026'), ['2026-12-05', '2026-12-06']);
  assert.deepEqual(tripDates('2027-02-28', 2), ['2027-02-28', '2027-03-01']);
  assert.deepEqual(tripDates('February 30, 2027'), []);
  assert.deepEqual(tripDates('2027-12-10 to 2027-12-15'), []);
  assert.equal(tripDates('a relaxed weekend'), null);
});
test('regular hours handle published weekday ranges, punctuated times, and conflicting branch hours', () => {
  const h = weeklyHours('Sun - Thu 10 AM - 5 PM Fri - Sat 11 a.m. - 7 p.m.');
  assert.deepEqual(h.sat, { open: 660, close: 1140 });
  assert.deepEqual(h.sun, { open: 600, close: 1020 });
  assert.equal(weeklyHours('Daily 9 am - 5 pm. Saturday 12 pm to 4 pm').sat, null);
  assert.equal(weeklyHours('Event on Saturday! 10 am to 2 pm').sat, undefined);
});
test('tour-only interiors and conflicting hours from another branch cannot stand in for a walk-in visit', () => {
  assert.ok(
    requiresGuidedTour(
      'Self-guided tours are not available. Public tours run Wednesday and Friday.',
    ),
  );
  const page =
    'Branches: 14 E. Lake St. Saturday Hours: 10am-5pm Sunday: CLOSED. 360 W. Main St. Saturday-Sunday: 11am-6pm.';
  assert.deepEqual(weeklyHours(scheduleText('14 E Lake St', page)).sat, { open: 600, close: 1020 });
  assert.equal(weeklyHours(scheduleText('14 E Lake St', page)).sun, undefined);
});
const guide = {
  city: 'Linden',
  topics: ['architecture', 'bookstore'],
  places: [],
  routes: {},
  source: 'https://example.org/guide',
};
for (const [id, setting, theme] of [
  ['a', 'indoor', 'bookstore'],
  ['b', 'outdoor', 'architecture'],
  ['c', 'indoor', 'architecture'],
  ['d', 'outdoor', 'architecture'],
  ['e', 'indoor', 'bookstore'],
  ['f', 'indoor', 'architecture'],
]) {
  guide.places.push({
    id,
    setting,
    tags: [theme],
    name: id,
    area: 'Square',
    coords: [12, 53],
    address: id + ' Main St',
    closed: [],
    hours: {},
    url: 'https://example.org/venue/' + id,
    wikiURL: guide.source,
  });
}
for (const a of guide.places)
  for (const b of guide.places)
    if (a !== b) guide.routes[a.id + '+' + b.id] = { minutes: 10, meters: 710 };
const dates = ['2026-12-05', '2026-12-06'];
const choose = async ({ options }) => ({ value: { walk: options[0].walk }, elapsedMs: 1 });
const input = { guide, dates, history: [], brief: { editDays: [] }, choose };
test('a reopened chat binds weekday and slot, preserving the exact other visits and their sources', async () => {
  const first = await planCity({
    ...input,
    request: 'Bookstores and architecture over the weekend.',
  });
  assert.equal(first.days.length, 2);
  const saved = structuredClone(first.days);
  const updated = await planCity({
    ...input,
    request: 'Rain Saturday afternoon. Move that part indoors and keep Sunday as planned.',
    previous: first,
  });
  assert.deepEqual(updated.days[1], saved[1]);
  assert.deepEqual(updated.days[0].stops[0], saved[0].stops[0]);
  assert.equal(updated.days[0].stops[1].setting, 'indoor');
  assert.notEqual(updated.days[0].stops[1].id, saved[0].stops[1].id);
  assert.deepEqual(first.days, saved);
  const repeat = await planCity({
    ...input,
    request: 'Move Saturday afternoon indoors and keep Sunday as planned.',
    previous: updated,
  });
  assert.deepEqual(repeat.days, updated.days);
  assert.match(repeat.note, /already indoors/);
  assert.match(updated.days[0].stops[1].hoursLabel, /unconfirmed/);
  const state = {
    'task:test': {
      recipeKind: 'trip',
      turns: [{ answer: { ...updated, kind: 'itinerary', guideSource: guide.source } }],
    },
  };
  assert.ok(savedTripSource(state, updated.days[0].stops[0].url));
  assert.ok(savedTripSource(state, updated.days[0].mapURL));
  assert.equal(savedTripSource(state, 'https://example.org/unrelated'), false);
});
test('missing walk or a requested interest never yields a partial itinerary', async () => {
  for (const g of [
    { ...guide, routes: {} },
    { ...guide, topics: ['science'] },
  ]) {
    const result = await planCity({ ...input, guide: g, request: 'Two days please' });
    assert.ok(result.question);
    assert.equal(result.days, undefined);
  }
});
test('visitor sources and themes are bounded before discovery', async () => {
  for (const url of [
    'http://127.0.0.1/x',
    'file:///tmp/example',
    'https://example.com:8000',
    'https://test.local/',
    'https://u:p@example.org/',
  ])
    assert.equal(publicWebURL(url), null);
  assert.deepEqual(tripThemes('Architecture and bookstores'), ['bookstore', 'architecture']);
  const saved = process.env.LOCAL_LAB_DEVELOPMENT_OFFLINE;
  try {
    process.env.LOCAL_LAB_DEVELOPMENT_OFFLINE = '1';
    await assert.rejects(discoverCity('Linden', [], new AbortController().signal), /online/);
  } finally {
    if (saved === undefined) delete process.env.LOCAL_LAB_DEVELOPMENT_OFFLINE;
    else process.env.LOCAL_LAB_DEVELOPMENT_OFFLINE = saved;
  }
});

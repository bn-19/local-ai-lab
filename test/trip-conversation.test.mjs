import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTrip } from '../lib/trip-conversation.mjs';
import { washington as guide } from '../lib/trip-guide.mjs';

test('rain revision only replaces the requested day with distinct indoor stops in one walking area', () => {
  const previous = [
    ['west', 'sculpture'],
    ['haupt', 'asian'],
  ];
  const opts = {
    guide,
    previous,
    request: 'Keep day one as it is; replace day two.',
    duration: 2,
    perDay: 2,
    editDays: [2],
    replaceDays: [2],
    indoorDays: [2],
  };
  const update = (stops, day = 2) => ({ kind: 'plan', length: 2, updates: [{ day, stops }] });
  assert.deepEqual(applyTrip(update(['american', 'portrait']), opts).plan, [
    previous[0],
    ['american', 'portrait'],
  ]);
  assert.throws(() => applyTrip(update(['east', 'west']), opts), /only once/);
  assert.throws(() => applyTrip(update(['east', 'portrait']), opts), /walking area/);
  assert.throws(() => applyTrip(update(['asian', 'american']), opts), /former stop/);
  assert.throws(() => applyTrip(update(['hirshhorn', 'hirshhorn-garden']), opts), /indoor/);
  assert.throws(
    () => applyTrip(update(['american', 'portrait'], 1), opts),
    /unchanged|requested days/,
  );
  assert.throws(() => applyTrip(update(['made-up', 'portrait']), opts), /guide IDs/);
  assert.throws(() => applyTrip(update(['portrait']), opts), /number of stops/);
  assert.deepEqual(previous, [
    ['west', 'sculpture'],
    ['haupt', 'asian'],
  ]);
});
test('a clarification can be saved without a partial itinerary', () => {
  assert.deepEqual(
    applyTrip({ kind: 'question', question: 'Which city are you visiting?' }, { guide }),
    { question: 'Which city are you visiting?' },
  );
  assert.throws(
    () => applyTrip({ kind: 'plan', length: 2, updates: [{ day: 2, stops: ['west'] }] }, { guide }),
    /every day/,
  );
});

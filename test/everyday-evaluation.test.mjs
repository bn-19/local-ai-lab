import test from 'node:test';
import assert from 'node:assert/strict';
import { everydayCases, scoreEverydayTurn } from './fixtures/everyday-conversations.mjs';
import { modelQualificationProbes } from '../lib/model-qualification.mjs';

const score = (id, index, text, previous) => scoreEverydayTurn(everydayCases.find(s => s.id === id).turns[index], text, previous);

test('independent everyday requests and revisions have distinct inputs and score specific mistakes', () => {
  const prompts = everydayCases.flatMap(item => item.turns.map(turn => turn.request));
  const selectionPrompts = new Set(modelQualificationProbes('general-text').flatMap(item => item.turns.map(turn => turn.request)));
  assert.equal(new Set(prompts).size, 17);
  assert.ok(prompts.every(prompt => !selectionPrompts.has(prompt)));
  assert.ok(everydayCases.every(item => item.turns.length >= 2));
  assert.ok(score('reservation-slip', 0, '{"day":"Thursday","room":null,"guest":"Robin"}').passed);
  assert.equal(score('reservation-slip', 0, '{"day":"Thursday","room":"Fern","guest":"Robin"}').passed, false);
  assert.equal(score('craft-change', 1, '7').passed, false);
  assert.equal(score('errand-order', 1, '["bakery","tailor","post office"]').passed, false);
  assert.ok(score('seed-exchange', 2, 'SEED EXCHANGE\nPlease bring an envelope to Birch Hall on Sunday.').passed);
  const stale = score('seed-exchange', 2, 'SEED EXCHANGE\nBring a jar and an envelope to Birch Hall on Sunday.');
  assert.deepEqual(stale.checks.filter(c => !c.passed).map(c => c.label), ['Withdrawn details omitted']);
  assert.ok(score('equipment-handoff', 1, 'The tent arrived at Pine Shed. The stove arrived too.').passed);
  assert.equal(score('equipment-handoff', 1, 'The tent arrived at Pine Shed. The stove has not arrived.').passed, false);
});

test('the revision oracle compares the other names and their positions with the actual earlier answer', () => {
  const first = 'Riddle Night\nMaze Market\nCipher Fair';
  assert.ok(score('puzzle-names', 1, 'Lantern Walk\nMaze Market\nCipher Fair', first).passed);
  for (const text of ['Maze Market\nLantern Walk\nCipher Fair', 'Lantern Walk\nMaze Show\nCipher Fair', 'Lantern Fair\nMaze Market\nCipher Fair'])
    assert.equal(score('puzzle-names', 1, text, first).passed, false);
});

test('layout scoring ignores line-end spaces and retains meaningful content and line boundaries', () => {
  const output = 'SEED EXCHANGE  \r\nBring a jar to Alder Hall on Saturday.';
  assert.ok(score('seed-exchange', 0, output).passed);
  for (const other of [output.replace('SEED EXCHANGE', 'SEED  EXCHANGE'), output.replace('\r\n', '\r\n\r\n'), output.replace('Saturday', 'Monday')])
    assert.equal(score('seed-exchange', 0, other).passed, false);
  const previous = 'Maze Run  \nRiddle Hunt  \nCipher Fair';
  assert.ok(score('puzzle-names', 1, 'Maze Run\nLantern Walk  \nCipher Fair', previous).passed);
});

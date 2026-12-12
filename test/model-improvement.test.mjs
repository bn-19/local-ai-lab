// Redesign phase 6: background improvement. Examples, the lowest-priority
// Device job and its preemption, gating, the evaluation gate, versions,
// rollback, retention and storage release. Training is stubbed: nothing here
// downloads or runs a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import {
  collectExamples, newExamples, splitExamples, promotionDecision, improvementGate, improvementStatus, runModelImprovement,
  processReleases, useVersion, checkedSettings, improvedBinding, defaultImprovementSettings, recordKey, FIXED_CHECKS,
  MIN_TOTAL_EXAMPLES, MIN_INTERVAL_MS, IDLE_MS, sourceOf, settingsOf, scheduledImprovementAllowed, saveImprovementSettings, answerOffer,
  improvementOffer, publicImprovementSettings,
} from '../lib/model-improvement.mjs';
import { powerSource, reclaimableMemoryBytes } from '../lib/health.mjs';
import { deriveModels } from '../lib/model-records.mjs';
import { recordArtifacts, releaseStorage, storageReferenceUpdates } from '../lib/personal-storage.mjs';
import { memoryKey } from '../lib/chat-settings.mjs';
import { modelIdsForChat, improvementLock, runLocalJudge } from '../lib/improvement-runtime.mjs';
import { withDeviceProcesses } from '../lib/device-processes.mjs';
import { workspaceChange, workspaceJobChange } from '../lib/account-workspace.mjs';
import { reportSlotJob } from '../lib/jobs.mjs';
import { tuningTier } from '../lib/tuning-tiers.mjs';
import { ALL_PROFILES, macFacts } from './fixtures/mac-profiles.mjs';
import { learnedFromText } from '../web/src/improvement.js';
import { editHint } from '../web/src/conversation.js';

async function actors() {
  const source = await readFile(new URL('../src/actor.ts', import.meta.url), 'utf8');
  const shimmed = source.replace(/^import \{ Actor, Persisted \} from "terse-sdk\/actor";$/m, 'class Actor {}\nconst Persisted = () => {};\n');
  const { outputText } = ts.transpileModule(shimmed, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  return import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64') + '#' + Math.random());
}
const id = () => crypto.randomUUID();
// The real Project actor holds the records: improvement changes go through
// improvementChange exactly as in the app.
async function store(records) {
  const { Project } = await actors();
  const project = new Project();
  project.state = JSON.stringify(records);
  return {
    project,
    read: async () => JSON.parse(await project.read()),
    change: async (modelId, value) => JSON.parse(await project.improvementChange(modelId, JSON.stringify(value))),
    put: async (key, value) => { const all = JSON.parse(await project.read()); all[key] = value; project.state = JSON.stringify(all); },
  };
}
const mlx = { id: 'mlx-community/Qwen3-4B-4bit', repository: 'mlx-community/Qwen3-4B-4bit', revision: 'r1', runtime: 'mlx' };
const base = { repository: mlx.repository, path: '/x/.local-lab/models/qwen', fingerprint: 'base-1' };
const DAY = 86400000;
const NOW = 100 * DAY;

// A chat with `good` turns marked Good, plus optional extras.
function chat(good, extra = {}) {
  const chatId = id();
  const turns = Array.from({ length: good }, (_, index) => ({ id: id(), at: 1000 + index, request: `Question ${chatId.slice(0, 4)} ${index}`,
    answer: { kind: 'text', text: `Answer ${index}` }, feedback: { rating: 'good', at: 2000 + index } }));
  return { id: chatId, kind: 'conversation', recipeKind: 'general', model: mlx, createdAt: 500, prepared: { selected: 'base', binding: { base } }, turns, ...extra };
}
function world({ good = 12, extraChats = [], settings = {}, improvement = null } = {}) {
  const main = chat(good);
  const chats = [main, ...extraChats];
  const records = Object.fromEntries(chats.map(item => ['task:' + item.id, item]));
  const model = { id: id(), kind: 'chat', chatIds: chats.map(item => item.id), createdAt: 400, status: 'in-use' };
  records.improvementSettings = { ...checkedSettings({ scheduleEnabled: true }, defaultImprovementSettings()), ...settings };
  if (improvement) records[recordKey(model.id)] = { modelId: model.id, ...improvement };
  return { records, model, main };
}
const idleMachine = { power: { source: 'ac' }, ...macFacts(32, 16, 100) };
const emptyDevice = { queue: [], active: null, history: [] };
const cases = (final, passed) => ({ score: passed.filter(Boolean).length, cases: final.map((item, index) => ({ id: item.id, passed: Boolean(passed[index]) })) });
// Only a local judge's verdict can keep a candidate. A stand-in judge that
// prefers the candidate in both orders, and a trainer wrapper that gives the
// two versions different reply text so there is something to judge.
const prefersCandidate = async prompts => prompts.map(prompt => ({ id: prompt.id, raw: prompt.id.endsWith('#current-first') ? '{"verdict":"B"}' : '{"verdict":"A"}' }));
const withReplies = train => async (...args) => {
  const result = await train(...args);
  const texts = (evidence, label) => ({ ...evidence, cases: evidence.cases.map(item => ({ ...item, plan: { text: label + ' ' + item.id } })) });
  return { ...result, baseline: texts(result.baseline, 'old'), ...(result.adapted ? { adapted: texts(result.adapted, 'new') } : {}) };
};

test('examples: Good replies, corrections and pins; never private chats, private turns, excluded ratings or forgotten chats', () => {
  const corrected = chat(0);
  corrected.turns = [
    { id: id(), at: 1, request: 'Write the summary', answer: { kind: 'text', text: 'Too long' }, feedback: { rating: 'needs-work', at: 5 } },
    { id: id(), at: 2, request: 'Shorter please', answer: { kind: 'text', text: 'Short summary' }, feedback: { rating: 'good', at: 6 } },
    { id: id(), at: 3, request: 'Pin me', answer: { kind: 'text', text: 'A pinned fact' } },
    { id: id(), at: 4, request: 'Secret', answer: { kind: 'text', text: 'Private' }, privateTurn: true, feedback: { rating: 'good' } },
    { id: id(), at: 5, request: 'Excluded', answer: { kind: 'text', text: 'Excluded' }, feedback: { rating: 'good', excludedFromTuning: true } },
  ];
  corrected.pins = [{ id: id(), text: 'A pinned fact', source: { role: 'assistant', turnId: corrected.turns[2].id } }];
  const privateChat = chat(3, { useModelMemory: false });
  const forgotten = chat(3);
  const duplicate = chat(0);
  duplicate.turns = [{ ...corrected.turns[1], id: id() }];
  const { records, model } = world({ good: 2, extraChats: [corrected, privateChat, forgotten, duplicate] });
  records['forgottenChat:' + forgotten.id] = { at: 1 };
  const examples = collectExamples(records, model.chatIds);
  const texts = examples.map(example => example.response);
  assert.deepEqual(examples.map(example => example.source).sort(), ['corrected', 'good', 'good', 'good', 'pinned']);
  assert.ok(texts.includes('Short summary') && texts.includes('A pinned fact'));
  assert.equal(examples.find(example => example.source === 'corrected').request, 'Write the summary', 'the correction answers the original request');
  for (const hidden of ['Private', 'Excluded', 'Too long']) assert.equal(texts.includes(hidden), false, hidden + ' is never an example');
  assert.equal(examples.some(example => [privateChat.id, forgotten.id].includes(example.chatId)), false);
  assert.equal(examples.filter(example => example.response === 'Short summary' && example.source === 'good').length, 1, 'same content once');
  for (const example of examples) assert.ok(example.chatId && example.turnId && example.id.length === 32, 'provenance kept');
});

const EDIT_CONSENT = id();
const enableEdits = records => { records.improvementSettings.editConsent = EDIT_CONSENT; };

test('examples: an edited reply teaches the rewrite, takes precedence for its turn and counts as its own source', () => {
  const edited = chat(0);
  const edit = (text, at = 50) => ({ edited: { text, at, consent: EDIT_CONSENT } });
  edited.turns = [
    // Edited and marked Good: one example, the rewrite.
    { id: id(), at: 1, request: 'Draft the agenda', answer: { kind: 'text', text: 'Model agenda' }, feedback: { rating: 'good', at: 5, ...edit('My agenda', 60) } },
    // Edited after Needs work: the rewrite, and no correction for the same request.
    { id: id(), at: 2, request: 'Write the intro', answer: { kind: 'text', text: 'Weak intro' }, feedback: { rating: 'needs-work', at: 6, ...edit('My intro') } },
    { id: id(), at: 3, request: 'Try again', answer: { kind: 'text', text: 'Better intro' }, feedback: { rating: 'good', at: 7 } },
    // Edited and pinned: the pin of the model's text is not used.
    { id: id(), at: 4, request: 'List the steps', answer: { kind: 'text', text: 'Model steps' }, feedback: edit('My steps') },
    // A correction whose follow-up the person rewrote teaches their text.
    { id: id(), at: 5, request: 'Summarize it', answer: { kind: 'text', text: 'Too long' }, feedback: { rating: 'needs-work', at: 8 } },
    { id: id(), at: 6, request: 'Shorter', answer: { kind: 'text', text: 'Short-ish' }, feedback: { rating: 'good', at: 9, ...edit('Short') } },
    // Exclusions still hold for edits.
    { id: id(), at: 7, request: 'Secret', answer: { kind: 'text', text: 'x' }, privateTurn: true, feedback: edit('Private edit') },
    { id: id(), at: 8, request: 'Excluded', answer: { kind: 'text', text: 'x' }, feedback: { ...edit('Excluded edit'), excludedFromTuning: true } },
    { id: id(), at: 9, request: 'Save my style', action: 'save-style', answer: { kind: 'text', text: 'x' }, feedback: edit('Style edit') },
    { id: id(), at: 10, request: 'Blank', answer: { kind: 'text', text: 'Kept' }, feedback: { rating: 'good', at: 10, edited: { text: '   ', at: 1 } } },
  ];
  edited.pins = [{ id: id(), text: 'Model steps', source: { role: 'assistant', turnId: edited.turns[3].id } }];
  const privateChat = chat(0, { useModelMemory: false });
  privateChat.turns = [{ id: id(), at: 1, request: 'Hidden', answer: { kind: 'text', text: 'x' }, feedback: edit('Hidden edit') }];
  const { records, model } = world({ good: 0, extraChats: [edited, privateChat] });
  enableEdits(records);
  const examples = collectExamples(records, model.chatIds);
  const pairs = examples.map(example => [example.source, example.request, example.response]);
  assert.deepEqual(pairs.filter(([source]) => source === 'edited').map(([, request, response]) => [request, response]).sort(),
    [['Draft the agenda', 'My agenda'], ['List the steps', 'My steps'], ['Shorter', 'Short'], ['Write the intro', 'My intro']].sort());
  for (const hidden of ['Model agenda', 'Weak intro', 'Model steps', 'Short-ish', 'Private edit', 'Excluded edit', 'Style edit', 'Hidden edit'])
    assert.equal(pairs.some(([, , response]) => response === hidden), false, hidden + ' is never an example');
  assert.equal(pairs.filter(([, request]) => request === 'Write the intro').length, 1, 'one example per request: the edit wins over the correction');
  assert.equal(pairs.filter(([, request]) => request === 'Draft the agenda').length, 1, 'the edit wins over Good');
  assert.deepEqual(pairs.find(([source]) => source === 'corrected'), ['corrected', 'Summarize it', 'Short'], 'a rewritten correction teaches the rewrite');
  assert.deepEqual(pairs.find(([, request]) => request === 'Blank'), ['good', 'Blank', 'Kept'], 'an empty edit is ignored');
  assert.equal(examples.find(example => example.response === 'My agenda').at, 60, 'an edit is dated when it was made');
  const counts = improvementStatus({ records, model, machine: idleMachine, now: NOW }).sources;
  assert.deepEqual(counts, { edited: 4, good: 2, corrected: 1, pinned: 0 });
  // A changed rewrite is a new example (so a finished run's examples are not reused).
  const before = new Set(examples.map(example => example.id));
  edited.turns[0].feedback.edited = { text: 'My agenda, revised', at: 70, consent: EDIT_CONSENT };
  assert.equal(collectExamples(records, model.chatIds).filter(example => !before.has(example.id)).length, 1);
});

test('the edit box promises learning only where an edit can become an example', () => {
  const edit = { edited: { text: 'Mine', at: 50, consent: EDIT_CONSENT } };
  const turnOf = (extra = {}) => ({ id: id(), at: 1, request: 'Draft it', answer: { kind: 'text', text: 'Model text' }, feedback: edit, ...extra });
  const cases = [
    ['ordinary', chat(0), {}, true],
    ['private chat', chat(0, { useModelMemory: false }), {}, false],
    ['private message', chat(0), { privateTurn: true }, false],
    ['personal profile', chat(0, { personalProfile: { id: 'p' } }), {}, false],
    ['attachment history', chat(0, { attachmentHistory: true }), {}, false],
    ['excluded rating', chat(0), { feedback: { ...edit, excludedFromTuning: true } }, false],
  ];
  for (const [name, record, extra, usable] of cases) {
    const turn = turnOf(extra);
    record.turns = [turn];
    const { records, model } = world({ good: 0, extraChats: [record] });
    enableEdits(records);
    assert.equal(collectExamples(records, model.chatIds).some(example => example.response === 'Mine'), usable, name + ': examples');
    assert.equal(/only if learning from future reply edits is on/.test(editHint(record, turn)), usable, name + ': hint');
    if (!usable) assert.match(editHint(record, turn), /never used to improve a model/, name);
  }
  // A chat with an attached file on any turn is excluded chat-wide.
  const withFile = chat(0), plain = turnOf();
  withFile.turns = [{ ...turnOf(), attachment: { name: 'notes.txt' } }, plain];
  assert.match(editHint(withFile, plain), /never used/);
});

test('edit consent is separate and renews without enrolling earlier edits', () => {
  const record = chat(0);
  const turn = { id: id(), at: 1, request: 'Draft it', answer: { kind: 'text', text: 'Model text' },
    feedback: { rating: 'good', at: 20, edited: { text: 'Mine', at: 50 } } };
  record.turns = [turn];
  const { records, model } = world({ good: 0, extraChats: [record], settings: { paused: true } });
  const change = input => { records.improvementSettings = checkedSettings(input, settingsOf(records)); };
  const used = () => collectExamples(records, model.chatIds).filter(example => example.chatId === record.id)
    .map(example => example.source + ':' + example.response);
  change({ scheduleEnabled: true });
  assert.equal(publicImprovementSettings(settingsOf(records)).includeEdits, false);
  assert.deepEqual(used(), ['good:Model text']);
  change({ includeEdits: true });
  const { editConsent } = settingsOf(records);
  assert.ok(editConsent);
  assert.equal(publicImprovementSettings(settingsOf(records)).editConsent, undefined);
  assert.deepEqual(used(), ['good:Model text']);
  turn.feedback.edited = { text: 'New revision', at: 60, consent: editConsent };
  assert.deepEqual(used(), ['edited:New revision']);
  assert.deepEqual(collectExamples(records, [record.id], undefined, { sources: ['good'] }).map(item => item.response), ['Model text']);
  change({ includeEdits: true });
  assert.equal(settingsOf(records).editConsent, editConsent);
  change({ includeEdits: false });
  assert.equal(turn.feedback.edited.text, 'New revision');
  assert.deepEqual(used(), ['good:Model text']);
  change({ includeEdits: true });
  assert.notEqual(settingsOf(records).editConsent, editConsent);
  assert.deepEqual(used(), ['good:Model text']);
  change({ scheduleEnabled: false });
  change({ scheduleEnabled: true });
  assert.equal(publicImprovementSettings(settingsOf(records)).includeEdits, false);
  assert.equal(settingsOf({ improvementSettings: { ...records.improvementSettings, includeEdits: true } }).editConsent, undefined);
  assert.throws(() => checkedSettings({ includeEdits: true }, defaultImprovementSettings()), /Turn on background improvement first/);
  assert.throws(() => change({ includeEdits: true, scheduleEnabled: true }), /Choose one/);
});

test('split normalization does not rename an existing Good example', () => {
  const record = chat(0);
  const request = 'Draft the cafe\u0301 note', response = 'Start with the opening date.';
  record.turns = [{ id:id(), at:1, request, answer:{kind:'text',text:response}, feedback:{rating:'good',at:1} }];
  const { records, model } = world({ good:0, extraChats:[record] });
  const existing = createHash('sha256').update(request.toLowerCase() + '\0' + response).digest('hex').slice(0,32);
  assert.equal(collectExamples(records, model.chatIds)[0].id, existing);
});

test('repeated normalized requests and related source turns stay in one split', () => {
  const example = (id, turnId, request, source='good') => ({ id, chatId:'chat', turnId, request, response:id, source });
  const group = [
    example('a', 't1', 'Order the Bowls'),
    example('b', 't2', ' order   the ＢＯＷＬＳ ', 'edited'),
    example('c', 't2', 'Shorter, please', 'corrected'),
    example('d', 't3', 'shorter, please'),
  ];
  const more = Array.from({length:10}, (_, i) => example('n'+i, 'other'+i, 'Request '+i));
  const split = splitExamples([...group, ...more]);
  const counts = [split.train, split.valid, split.final].map(items => items.filter(item => group.some(({id}) => item.id.endsWith('-'+id))).length);
  assert.deepEqual(counts.filter(Boolean), [group.length]);
  assert.ok(split.train.length && split.valid.length && split.heldOut >= 2);
  const onlyOne = splitExamples(Array.from({length:10}, (_, i) => example('id'+i, 't'+i, 'The same request')));
  assert.equal(onlyOne.heldOut, 0);
});

test('split keeps held-out examples apart from training and always adds the fixed checks', () => {
  const { records, model } = world({ good: 20 });
  const examples = collectExamples(records, model.chatIds);
  const split = splitExamples(examples);
  assert.ok(split.heldOut >= 2);
  const trainIds = new Set([...split.train, ...split.valid].map(item => item.id.replace(/^\w+-/, '')));
  for (const item of split.final.filter(item => item.id.startsWith('heldout-'))) assert.equal(trainIds.has(item.id.slice(8)), false);
  for (const check of FIXED_CHECKS) assert.ok(split.final.some(item => item.id === check.id && item.critical));
  assert.deepEqual(splitExamples(examples).final.map(item => item.id), split.final.map(item => item.id), 'stable across runs');
});

test('evaluation gate: changed weights and every fixed check first; word overlap alone never promotes', () => {
  const final = [{ id: 'heldout-1', critical: false }, { id: 'heldout-2', critical: false },
    { id: 'heldout-3', critical: false }, { id: 'fixed-isolation', critical: true }];
  const run = (before, after, weights = 10) => {
    const original = cases(final, before), changed = cases(final, after);
    changed.cases.forEach(item => { item.raw = 'A synthetic candidate reply'; });
    return promotionDecision({ baseline: original, adapted: { ...changed, nonzeroLoRABParameters: weights } }, final);
  };
  // An overlap gain with nothing lost used to promote: without a judge verdict it is inconclusive.
  const gain = run([1, 0, 0, 1], [1, 1, 0, 1]);
  assert.equal(gain.promoted, false); assert.equal(gain.inconclusive, true);
  assert.equal(gain.reason, 'The local judge couldn’t decide which replies were better, so the current version was kept.');
  assert.deepEqual(gain.overlap, { candidate: 3, current: 2, total: 4, gain: true, lost: 0 }, 'overlap is still recorded');
  for (const [before, after] of [[[1, 0, 0, 1], [1, 0, 0, 1]], [[1, 0, 0, 1], [0, 1, 1, 1]]])
    assert.equal(run(before, after).promoted, false);
  const fixed = run([0, 0, 0, 0], [1, 1, 1, 0]);
  assert.equal(fixed.promoted, false); assert.match(fixed.reason, /fixed check/);
  assert.equal(run([0, 0, 0, 1], [1, 1, 1, 1], 0).promoted, false, 'unchanged weights are never promoted');
  assert.throws(() => promotionDecision({ baseline: { score: 1, cases: [] } }, final), /incomplete/);
});

test('the worker’s overlap gate is recorded with both fixed checks; the server never promotes on it', () => {
  const final = [
    { id: 'heldout-1', critical: false, expected: { text: 'Sent on Monday' } },
    { id: 'heldout-2', critical: false, expected: { text: 'Order by date' } },
    ...FIXED_CHECKS,
  ];
  const evidence = bits => ({ score: bits.filter(Boolean).length, cases: final.map((item, index) => ({
    id: item.id, expected: item.expected, plan: { text: bits[index] ? item.expected.text : 'different' }, passed: Boolean(bits[index]),
  })) });
  for (const [before, after, expected] of [
    [[0, 0, 1, 0], [0, 0, 1, 1], false],
    [[0, 0, 1, 0], [1, 0, 1, 1], true],
    [[1, 0, 1, 0], [0, 1, 1, 1], false],
    [[0, 0, 1, 1], [1, 0, 1, 0], false],
  ]) {
    const baseline = evidence(before), adapted = { ...evidence(after), nonzeroLoRABParameters: 2 };
    const decision = promotionDecision({ baseline, adapted }, final);
    assert.equal(decision.promoted, false, 'word overlap never keeps a candidate');
    if (decision.stage === 'heldout') assert.equal(decision.overlap.gain && !decision.overlap.lost, expected, 'the server records the same overlap result');
    const worker = spawnSync('python3', ['-I', 'scripts/finetune-worker.py', 'gate'], { encoding: 'utf8',
      input: JSON.stringify({ baseline, adapted, final, requireCriticalGate: true, modelImprovement: true }) });
    assert.equal(worker.status, 0, worker.stderr);
    assert.equal(JSON.parse(worker.stdout).promoted, expected);
  }
});

test('gating: pause, examples, interval, idle, power (unknown waits unless allowed) and memory', () => {
  const base = world();
  const gate = (overrides = {}, extra = {}) => improvementGate({ records: base.records, model: base.model, device: emptyDevice, machine: idleMachine, now: NOW, ...overrides, ...extra });
  assert.equal(gate().code, 'ready');
  assert.equal(gate({ machine: { ...idleMachine, power: { source: 'battery' } } }).code, 'power');
  assert.equal(gate({ machine: { ...idleMachine, power: { source: 'unknown' } } }).code, 'power-unknown');
  assert.equal(gate({ machine: { ...idleMachine, power: undefined } }).code, 'power-unknown', 'no reading counts as unknown');
  assert.equal(gate({ records: { ...base.records, improvementSettings: { ...base.records.improvementSettings, runWhenPowerUnknown: true } }, machine: { ...idleMachine, power: { source: 'unknown' } } }).code, 'ready');
  assert.equal(gate({ records: { ...base.records, improvementSettings: { ...base.records.improvementSettings, onlyOnPower: false } }, machine: { ...idleMachine, power: { source: 'battery' } } }).code, 'ready');
  assert.equal(gate({ records: { ...base.records, improvementSettings: { ...defaultImprovementSettings(), paused: true } } }).code, 'paused');
  assert.equal(gate({ records: { ...base.records, [recordKey(base.model.id)]: { paused: true } } }).code, 'model-paused');
  assert.equal(gate({ machine: { ...idleMachine, ...macFacts(8, 4, 100) } }).code, 'resources');
  assert.equal(gate({ machine: { ...idleMachine, ...macFacts(16, 16, 100) } }).code, 'ready', 'a 16 GB Mac improves, with settings fitted to its free memory');
  // Interactive work recently or waiting: not idle. Background jobs never count.
  const reply = { id: id(), kind: 'conversation-turn', status: 'ready', finishedAt: NOW - IDLE_MS / 2 };
  assert.equal(gate({ device: { ...emptyDevice, history: [reply] } }).code, 'busy');
  assert.equal(gate({ device: { ...emptyDevice, history: [{ ...reply, finishedAt: NOW - IDLE_MS - 1 }] } }).code, 'ready');
  assert.equal(gate({ device: { ...emptyDevice, queue: [{ ...reply, status: 'queued', finishedAt: 0 }] } }).code, 'busy');
  assert.equal(gate({ device: { ...emptyDevice, history: [{ ...reply, kind: 'chat-summary' }] } }).code, 'ready');
  // Minimum interval since the last run.
  assert.equal(gate({ records: { ...base.records, [recordKey(base.model.id)]: { lastCompletedAt: NOW - MIN_INTERVAL_MS / 2 } } }).code, 'too-soon');
  // Not enough examples, and examples already used.
  const few = world({ good: MIN_TOTAL_EXAMPLES - 1 });
  assert.equal(improvementGate({ records: few.records, model: few.model, device: emptyDevice, machine: idleMachine, now: NOW }).code, 'collecting');
  const examples = collectExamples(base.records, base.model.chatIds);
  const used = { ...base.records, [recordKey(base.model.id)]: { attempts: [{ outcome: 'kept-current', exampleIds: examples.map(item => item.id) }] } };
  assert.equal(gate({ records: used }).code, 'up-to-date');
  // Improve now skips pause, idle, interval and power, but not waiting work.
  assert.equal(gate({ records: { ...used, improvementSettings: { ...defaultImprovementSettings(), paused: true } }, machine: { ...idleMachine, power: { source: 'battery' } } }, { manual: true }).code, 'ready');
  assert.equal(gate({ device: { ...emptyDevice, queue: [{ ...reply, status: 'queued' }] } }, { manual: true }).code, 'busy');
  // Email models and non-MLX chats are not supported.
  const email = world(); email.records['task:' + email.main.id] = { ...email.main, recipeKind: 'email' };
  assert.equal(improvementGate({ records: email.records, model: email.model, machine: idleMachine, now: NOW }).code, 'unsupported');
});

test('scheduled improvement starts and stops only on this account’s current explicit opt-in', () => {
  const child = spawnSync(process.execPath, ['--experimental-test-module-mocks', 'test/fixtures/scheduled-improvement.mjs'],
    { encoding: 'utf8', timeout: 15000 });
  assert.equal(child.status, 0, child.stdout + child.stderr);
});

test('adopted pre-account chats obey the owning account memory policy when collecting examples', () => {
  const { records, model, main } = world({ good: 12 });
  main.personalChat = false;
  assert.equal(collectExamples(records, model.chatIds, { personal: true, allowed: false }).length, 0);
  assert.equal(collectExamples(records, model.chatIds, { personal: true, allowed: true }).length, 12);
});

test('an already tuned original is the baseline and an unverified current version never trains', async () => {
  const { records, model, main } = world({ good: 12 });
  const original = { base, adapter: { path: '/original' }, fingerprint: 'original' };
  main.prepared = { binding: original, selected: 'adapter' };
  const db = await store(records);
  let checked = [];
  const deps = {
    read: db.read, change: db.change, model: () => model, verify: async binding => checked.push(binding.fingerprint),
    train: async (_job, _signal, _progress, { data, baselineAdapter }) => {
      assert.equal(baselineAdapter, '/original');
      return { baseline: cases(data.final, data.final.map(() => true)) };
    },
  };
  const signal = new AbortController().signal;
  const reply = await runModelImprovement({ id: 'v1', payload: { modelRecordId: model.id } }, signal, async () => {}, deps);
  assert.equal(reply.promoted, false);
  assert.deepEqual(checked, ['original']);
  await db.put(recordKey(model.id), { current: 2, versions: [{ number: 2, status: 'kept',
    binding: { ...original, base: { ...base, fingerprint: 'foreign' } } }] });
  await assert.rejects(runModelImprovement({ id: 'unverified', payload: { modelRecordId: model.id } }, signal, async () => {}, {
    ...deps, train: async () => assert.fail('must verify the active adapter first'),
  }), /active model version cannot be verified/);
  assert.deepEqual(checked, ['original']);
});

test('Device: model-improve runs last, an interactive request drops a waiting run and stops a running one', async () => {
  const { Device } = await actors();
  const device = new Device();
  device.alarm = { set: async () => {} };
  const job = (kind, at) => ({ id: id(), kind, accountId: 'a', taskId: id(), payload: {}, status: 'queued', createdAt: at, notBefore: 0 });
  await device.enqueue(JSON.stringify(job('model-improve', 1)));
  await device.enqueue(JSON.stringify(job('chat-summary', 2)));
  assert.equal(JSON.parse(await device.reserve('e', 'a1')).kind, 'chat-summary', 'other background work goes before improvement');
  await device.finish('a1', JSON.stringify({ status: 'ready' }));
  const reply = job('conversation-turn', 3);
  await device.enqueue(JSON.stringify(reply));
  let state = JSON.parse(await device.read());
  assert.equal(state.queue.some(item => item.kind === 'model-improve'), false, 'a waiting run is cancelled for a reply');
  assert.equal(state.history.find(item => item.kind === 'model-improve')?.status, 'cancelled');
  assert.equal(JSON.parse(await device.reserve('e', 'a2')).kind, 'conversation-turn');
  await device.finish('a2', JSON.stringify({ status: 'ready' }));
  await device.enqueue(JSON.stringify(job('model-improve', 4)));
  assert.equal(JSON.parse(await device.reserve('e', 'a3')).kind, 'model-improve');
  await device.enqueue(JSON.stringify(job('chat-summary', 5)));
  state = JSON.parse(await device.read());
  assert.equal(state.active.cancel, true, 'even a background summary stops a running improvement');
});

test('scheduling gate on simulated Macs: Macs with room can improve, smaller or busy Macs say why', () => {
  const { records, model } = world();
  for (const profile of ALL_PROFILES) {
    const { name, machine } = profile;
    const gate = improvementGate({ records, model, device: emptyDevice, machine: { ...machine, power: { source: 'ac' } }, now: NOW });
    // The chat is bound to the 4B, so the gate judges the 4B on every Mac.
    const expected = tuningTier(machine, { base: { repository: mlx.repository, revision: mlx.revision } });
    const idle = tuningTier(machine);
    const sameBase = idle.base?.id === expected.base?.id;
    const { tier, ready } = sameBase ? profile : expected;
    if (sameBase) assert.equal(expected.tier, profile.tier, name + ' matches the profile');
    if (ready) assert.equal(gate.code, 'ready', name);
    else {
      assert.equal(gate.code, 'resources', name);
      assert.equal(gate.text, expected.need, name + ' short status');
      assert.equal(gate.detail, expected.reason, name + ' full reason');
      assert.equal(gate.tier, tier, name);
    }
    const status = improvementStatus({ records, model, device: emptyDevice, machine: { ...machine, power: { source: 'ac' } }, now: NOW });
    assert.deepEqual(status.tuning, { tier, summary: expected.summary, settings: expected.recipe?.label ?? null }, name);
    if (!ready) assert.equal(status.reason, expected.reason, name + ' shows the full reason on the model page');
  }
  const legacy = { platform: 'darwin', arch: 'arm64', memoryGB: 32, availableMemoryGB: 16, freeDiskGB: 100, power: { source: 'ac' } };
  for (const manual of [false, true]) {
    const gate = improvementGate({ records, model, device: emptyDevice, machine: legacy, now: NOW, manual });
    assert.equal(gate.code, 'resources');
    assert.match(gate.detail, /didn’t report its memory/);
  }
  assert.equal(improvementGate({ records, model, device: emptyDevice, machine: null, now: NOW, manual: true }).code, 'resources');
});

test('a version records the settings it trained with, including a step-down', async () => {
  const { records, model } = world({ good: 12 });
  const db = await store(records);
  const compact = async (job, signal, progress, { data }) => ({ run: job.id, adapterBytes: 10,
    tuning: { tier: 'fitted', label: '16 of 36 layers, rank 16, up to 1024 tokens', mlxMemoryLimitGB: 6, used: { label: '12 of 36 layers, rank 12, up to 1024 tokens' } },
    baseline: cases(data.final, data.final.map(item => item.critical)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } });
  const result = await runModelImprovement({ id: 'compact-run', payload: { modelRecordId: model.id } }, new AbortController().signal, async () => {}, {
    read: db.read, change: db.change, model: () => model, train: withReplies(compact), judge: prefersCandidate, now: () => NOW,
    bind: async result => ({ base, adapter: { path: '/x/.local-lab/finetune/' + result.run + '/adapter' } }), runArtifact: async jobId => 'adapter:' + jobId });
  assert.equal(result.promoted, true);
  const sixteen = ALL_PROFILES.find(profile => profile.machine.memoryGB === 16 && profile.ready).machine;
  const status = improvementStatus({ records: await db.read(), model, machine: { ...sixteen, power: { source: 'ac' } }, now: NOW });
  assert.equal(status.versions.find(version => version.number === 2).recipe, '12 of 36 layers, rank 12, up to 1024 tokens');
  assert.equal(status.versions.find(version => version.number === 1).recipe, undefined, 'the original weights were not tuned');
  assert.equal(status.tuning.tier, 'fitted');
  assert.equal(status.tuning.settings, tuningTier(sixteen).recipe.label);
});

test('a run with a stubbed trainer: promotion, notice, retention journal, then a regression is discarded', async () => {
  const { records, model } = world({ good: 12, settings: { keepVersions: 1 } });
  const db = await store(records);
  let clock = NOW;
  const written = [];
  const deps = (train, judge = prefersCandidate) => ({
    read: db.read, change: db.change, model: () => model, train: withReplies(train), now: () => clock, judge,
    bind: async result => ({ base, adapter: { path: '/x/.local-lab/finetune/' + result.run + '/adapter' } }),
    runArtifact: async jobId => 'adapter:' + jobId,
  });
  const better = async (job, signal, progress, { data, examples }) => {
    written.push(examples.length);
    return { run: job.id, adapterBytes: 1000,
      baseline: cases(data.final, data.final.map(item => item.critical)),
      adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } };
  };
  const signal = new AbortController().signal, progress = async () => {};
  const first = await runModelImprovement({ id: 'run1', payload: { modelRecordId: model.id } }, signal, progress, deps(better));
  assert.equal(first.promoted, true); assert.equal(first.version, 2);
  assert.equal(written[0], 12, 'the trainer receives the selected examples for provenance');
  let saved = await db.read(), record = saved[recordKey(model.id)];
  assert.equal(record.current, 2); assert.equal(record.notice.number, 2);
  // The notice names only what this version actually learned from.
  assert.deepEqual(record.notice.sources, { edited: 0, good: 12, corrected: 0, pinned: 0 });
  assert.equal(learnedFromText(record.notice.sources), 'Replies it learned from: 12 marked Good.');
  assert.equal(learnedFromText({ edited: 3, good: 7, corrected: 0, pinned: 2 }), 'Replies it learned from: 3 edited by you, 7 marked Good and 2 pinned.');
  assert.equal(learnedFromText(undefined), 'It learned from replies you marked Good, corrected or pinned.', 'a notice from before edits existed');
  assert.equal(learnedFromText({ edited: 0, good: 0 }), '', 'no count, no claim');
  assert.equal(improvedBinding(saved, model.id, saved['task:' + model.chatIds[0]]).number, 2, 'chats now use v2 on their own base');
  // Two more promotions with keepVersions 1: v2 is retired and journalled.
  clock += MIN_INTERVAL_MS;
  for (const name of ['run2', 'run3']) { clock += 1; await runModelImprovement({ id: name, payload: { modelRecordId: model.id } }, signal, progress, deps(better)); }
  record = (await db.read())[recordKey(model.id)];
  assert.equal(record.current, 4);
  assert.deepEqual(record.versions.map(item => [item.number, item.status]), [[2, 'removing'], [3, 'kept'], [4, 'kept']], 'retired, not yet freed');
  assert.equal(record.versions[0].freedBytes, undefined, 'no freed bytes are claimed before the files go');
  assert.deepEqual(record.release.items.map(item => item.artifactId), ['adapter:run1']);
  // Release frees bytes once; a refusal is retried later.
  let refuse = true;
  const release = async () => refuse ? { released: false } : { released: true, deleted: true, reclaimedBytes: 1000, retainedBy: [] };
  assert.equal((await processReleases(model.id, { read: db.read, change: db.change, release })).freedBytes, 0);
  assert.equal((await db.read())[recordKey(model.id)].versions[0].status, 'removing');
  refuse = false;
  assert.equal((await processReleases(model.id, { read: db.read, change: db.change, release })).freedBytes, 1000);
  assert.equal((await processReleases(model.id, { read: db.read, change: db.change, release })).freedBytes, 0, 'never released twice');
  const freed = (await db.read())[recordKey(model.id)].versions.find(item => item.number === 2);
  assert.equal(freed.status, 'removed'); assert.equal(freed.freedBytes, 1000);
  // A worse candidate is discarded with its reason; the current version stays.
  const worse = async (job, signal, progress, { data }) => ({ run: job.id, baseline: cases(data.final, data.final.map(() => true)),
    adapted: { ...cases(data.final, data.final.map((item, index) => index !== 0)), nonzeroLoRABParameters: 4 } });
  const prefersCurrent = async prompts => (await prefersCandidate(prompts)).map(item => ({ ...item, raw: item.raw.includes('"B"') ? '{"verdict":"A"}' : '{"verdict":"B"}' }));
  const discarded = await runModelImprovement({ id: 'run4', payload: { modelRecordId: model.id } }, signal, progress, deps(worse, prefersCurrent));
  assert.equal(discarded.promoted, false);
  saved = await db.read(); record = saved[recordKey(model.id)];
  assert.equal(record.current, 4);
  assert.equal(record.attempts.at(-1).outcome, 'kept-current');
  assert.match(record.attempts.at(-1).reason, /clearly preferred the current version/);
  assert.ok(record.release.items.some(item => item.artifactId === 'adapter:run4' && item.reason === 'discarded'));
  const status = improvementStatus({ records: saved, model, machine: idleMachine, now: clock });
  assert.equal(status.versions[0].label, 'v4'); assert.equal(status.versions[0].status, 'current');
  assert.equal(status.versions.find(item => item.number === 2).canUse, false, 'a freed version can’t be used');
  assert.equal(status.tried[0].outcome, 'kept-current');
});

test('keeping one version frees the older versions’ files on disk through the storage release', async t => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'improvement-release-')), root = path.join(parent, '.local-lab');
  t.after(() => rm(parent, { recursive: true, force: true }));
  const { records, model } = world({ good: 12, settings: { keepVersions: 1 } });
  const db = await store(records);
  const ownerId = 'owner-a';
  const runId = () => id();
  const runs = [runId(), runId(), runId()];
  const adapterFile = jobId => path.join(root, 'finetune', jobId, 'adapter', 'adapters.safetensors');
  let clock = NOW;
  const signal = new AbortController().signal, progress = async () => {};
  const runArtifact = jobId => recordArtifacts('trainingRun:' + jobId, { id: jobId, kind: 'adapter-run' }, {}, root)[0]?.artifactId ?? null;
  for (const jobId of runs) {
    clock += MIN_INTERVAL_MS;
    // The job record is the run's storage reference, as the Device queue keeps it.
    await db.put('job:' + jobId, { id: jobId, accountId: ownerId, kind: 'model-improve', status: 'running', taskId: null, payload: { modelRecordId: model.id } });
    const answer = await runModelImprovement({ id: jobId, payload: { modelRecordId: model.id } }, signal, progress, {
      read: db.read, change: db.change, model: () => model, now: () => clock, runArtifact, judge: prefersCandidate,
      train: withReplies(async (job, abort, report, { data }) => {
        await mkdir(path.dirname(adapterFile(job.id)), { recursive: true });
        await writeFile(adapterFile(job.id), 'weights-' + job.id);
        return { adapterBytes: 44, baseline: cases(data.final, data.final.map(item => item.critical)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } };
      }),
      bind: async () => ({ base, adapter: { path: path.dirname(adapterFile(jobId)) } }),
    });
    assert.equal(answer.promoted, true);
    await db.put('job:' + jobId, { id: jobId, accountId: ownerId, kind: 'model-improve', status: 'ready', taskId: null, payload: { modelRecordId: model.id } });
  }
  let record = (await db.read())[recordKey(model.id)];
  assert.deepEqual(record.versions.map(item => item.status), ['removing', 'kept', 'kept'], 'two promotions after the first: v2 retired');
  assert.equal(record.release.items.length, 1);
  assert.equal(record.release.items[0].artifactId, runArtifact(runs[0]), 'the retired version’s own run folder, resolved for an earlier job');
  // Durable references for the runs, as enqueue keeps them.
  for (const [key, value] of Object.entries(storageReferenceUpdates({ ownerId, records: await db.read(), sourceKeys: runs.map(jobId => 'job:' + jobId), root })))
    await db.put(key, value);
  const release = async artifactId => releaseStorage({ ownerId, projects: [{ ownerId, records: await db.read() }], device: emptyDevice, root, artifactId, persistReference: db.put });
  const result = await processReleases(model.id, { read: db.read, change: db.change, release, now: () => clock });
  assert.ok(result.freedBytes > 0, 'bytes were actually reclaimed');
  await assert.rejects(stat(adapterFile(runs[0])), { code: 'ENOENT' }, 'the old version’s files are gone');
  await stat(adapterFile(runs[1])); await stat(adapterFile(runs[2]));
  record = (await db.read())[recordKey(model.id)];
  const old = record.versions.find(item => item.number === 2);
  assert.equal(old.status, 'removed'); assert.equal(old.freedBytes, result.freedBytes);
});

test('a run with a local judge: verdicts decide held-out replies, are kept in the version history, and a failed judge keeps the current version', async () => {
  const { records, model } = world({ good: 12 });
  const db = await store(records);
  let clock = NOW;
  // Replies with text, so the judge has something to compare. Overlap says
  // the candidate passes every check; the judge may disagree.
  const trained = async (job, signal, progress, { data }) => ({
    baseline: { ...cases(data.final, data.final.map(item => item.critical)), cases: data.final.map(item => ({ id: item.id, passed: Boolean(item.critical), plan: { text: 'old ' + item.id } })) },
    adapted: { ...cases(data.final, data.final.map(() => true)), cases: data.final.map(item => ({ id: item.id, passed: true, plan: { text: 'new ' + item.id } })), nonzeroLoRABParameters: 4 },
  });
  const answer = side => prompts => prompts.map(prompt => ({ id: prompt.id,
    raw: (prompt.id.endsWith('#current-first') === (side === 'candidate')) ? '{"verdict":"B"}' : '{"verdict":"A"}' }));
  const calls = [];
  const deps = judge => ({ read: db.read, change: db.change, model: () => model, train: trained, now: () => clock,
    bind: async () => ({ base, adapter: { path: '/x/judged/' + clock } }), runArtifact: async jobId => 'adapter:' + jobId,
    judge: async (prompts, options) => { calls.push({ prompts, base: options.base, signal: options.signal }); return judge(prompts); } });
  const signal = new AbortController().signal, progress = async () => {};
  // The judge prefers the current version in both orders: not kept, although overlap improved.
  const lost = await runModelImprovement({ id: 'judged-lost', payload: { modelRecordId: model.id } }, signal, progress, deps(answer('current')));
  assert.equal(lost.promoted, false);
  assert.match(lost.reason, /clearly preferred the current version/);
  assert.deepEqual(calls[0].base, base, 'the judge is given the original base weights');
  assert.equal(calls[0].signal, signal, 'the judge runs under the job’s own stop signal');
  assert.ok(calls[0].prompts.length >= 4 && calls[0].prompts.every(prompt => /^heldout-.+#(current|candidate)-first$/.test(prompt.id)), 'held-out cases only, both orders');
  let record = (await db.read())[recordKey(model.id)];
  assert.equal(record.attempts.at(-1).method, 'judge');
  assert.equal(record.attempts.at(-1).judge.losses, calls[0].prompts.length / 2);
  const tried = improvementStatus({ records: await db.read(), model, machine: idleMachine, now: clock }).tried[0];
  assert.equal(tried.method, 'judge'); assert.equal(tried.judge.wins, 0);
  // The judge prefers the candidate: promoted, verdicts recorded with the version and notice.
  clock += MIN_INTERVAL_MS;
  const won = await runModelImprovement({ id: 'judged-won', payload: { modelRecordId: model.id } }, signal, progress, deps(answer('candidate')));
  assert.equal(won.promoted, true);
  const saved = await db.read();
  record = saved[recordKey(model.id)];
  const version = record.versions.find(item => item.number === 2);
  const held = calls[1].prompts.length / 2;
  assert.equal(version.score.method, 'judge');
  assert.deepEqual([version.score.judge.wins, version.score.judge.judged, version.score.judge.losses], [held, held, 0]);
  assert.deepEqual(version.score.fixed, { passed: 2, total: 2 });
  assert.equal(version.judge.cases.length, held);
  assert.ok(version.judge.cases.every(item => item.outcome === 'candidate' && item.clear && !('text' in item)));
  assert.deepEqual(record.notice.judge, { wins: held, losses: 0, ties: 0, judged: held });
  const status = improvementStatus({ records: saved, model, machine: idleMachine, now: clock });
  assert.equal(status.label, `Up to date · v2 (judged better than v1 on ${held} of ${held} held-out replies)`);
  // A process failure or any unreadable verdict keeps v2, although word
  // overlap improved. The run
  // folder is released like any other run that was not kept.
  const inconclusive = 'The local judge couldn’t decide which replies were better, so the current version was kept.';
  for (const [name, judge] of [
    ['judge-failed', () => { throw Error('Local process exceeded time limit'); }],
    ['judge-unreadable', prompts => prompts.map(prompt => ({ id: prompt.id, raw: 'Reply B is better.' }))],
    ['judge-incomplete', async prompts => (await prefersCandidate(prompts)).slice(0, -1)],
  ]) {
    clock += MIN_INTERVAL_MS;
    const kept = await runModelImprovement({ id: name, payload: { modelRecordId: model.id } }, signal, progress, deps(judge));
    assert.equal(kept.promoted, false, name);
    assert.equal(kept.reason, inconclusive, name);
    const latest = await db.read();
    record = latest[recordKey(model.id)];
    const attempt = record.attempts.at(-1);
    assert.equal(record.current, 2, name + ': the current version stays');
    assert.equal(record.versions.length, 1, name + ': no new version');
    assert.equal(attempt.outcome, 'kept-current', name);
    assert.equal(attempt.inconclusive, true, name);
    assert.equal(attempt.judge.available, false, name);
    assert.doesNotMatch(attempt.reason, /overlap/, name);
    assert.ok(record.release.items.some(item => item.artifactId === 'adapter:' + name && item.reason === 'discarded'), name + ': its adapter is released');
    const shown = improvementStatus({ records: latest, model, machine: idleMachine, now: clock });
    assert.equal(shown.progress.lastRun, 'Last try not kept: the check was inconclusive. ' + inconclusive, name);
    assert.equal(shown.label.includes(`judged better than v1 on ${held} of ${held}`), true, name + ': v2’s own measured line is unchanged');
  }
});

test('a chat deleted while a run trains: the candidate is discarded and its examples are not marked used', async () => {
  const other = chat(6);
  const { records, model } = world({ good: 8, extraChats: [other] });
  const db = await store(records);
  const deps = { read: db.read, change: db.change, model: () => model, now: () => NOW, runArtifact: jobId => 'adapter:' + jobId,
    bind: async () => { throw Error('never bound'); },
    train: async (job, signal, progress, { data }) => {
      await db.put('forgottenChat:' + other.id, true);
      return { baseline: cases(data.final, data.final.map(() => false)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } };
    } };
  const answer = await runModelImprovement({ id: 'deleted-chat', payload: { modelRecordId: model.id } }, new AbortController().signal, async () => {}, deps);
  assert.equal(answer.promoted, false);
  const record = (await db.read())[recordKey(model.id)];
  assert.equal(record.current, 1); assert.equal(record.versions.length, 0);
  assert.equal(record.attempts.at(-1).outcome, 'discarded');
  assert.equal(record.attempts.at(-1).exampleIds, undefined);
  assert.ok(record.release.items.some(item => item.artifactId === 'adapter:deleted-chat'));
  // A discarded run trained in full: it counts toward the interval like any
  // other finished run, so training does not restart a minute later.
  assert.equal(record.lastCompletedAt, NOW, 'a discarded run counts toward the interval');
  // A turn no longer Good (rating cleared) also counts as gone.
  const again = world({ good: 12 }), db2 = await store(again.records);
  const changed = await runModelImprovement({ id: 'cleared', payload: { modelRecordId: again.model.id } }, new AbortController().signal, async () => {}, {
    ...deps, read: db2.read, change: db2.change, model: () => again.model,
    train: async (job, signal, progress, { data }) => {
      const all = await db2.read(), main = all['task:' + again.main.id];
      await db2.put('task:' + again.main.id, { ...main, turns: main.turns.map((turn, index) => index ? turn : { ...turn, feedback: undefined }) });
      return { baseline: cases(data.final, data.final.map(() => false)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } };
    } });
  assert.equal(changed.promoted, false);
  assert.equal((await db2.read())[recordKey(again.model.id)].attempts.at(-1).outcome, 'discarded');
  assert.match(answer.reason, /were changed, deleted or made private/, 'the reason names every kind of change the check catches');
  // A Good reply the person rewrote while it trained: its example changed, so the candidate is not kept.
  const rewritten = world({ good: 12 });
  enableEdits(rewritten.records);
  const db3 = await store(rewritten.records);
  const edited = await runModelImprovement({ id: 'edited', payload: { modelRecordId: rewritten.model.id } }, new AbortController().signal, async () => {}, {
    ...deps, read: db3.read, change: db3.change, model: () => rewritten.model,
    train: async (job, signal, progress, { data }) => {
      const main = (await db3.read())['task:' + rewritten.main.id];
      await db3.put('task:' + rewritten.main.id, { ...main, turns: main.turns.map((turn, index) => index ? turn : { ...turn, feedback: { ...turn.feedback, edited: { text: 'My own answer', at: NOW, consent: EDIT_CONSENT } } }) });
      return { baseline: cases(data.final, data.final.map(() => false)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } };
    } });
  assert.equal(edited.promoted, false);
  assert.equal((await db3.read())[recordKey(rewritten.model.id)].attempts.at(-1).outcome, 'discarded');
  assert.match(edited.reason, /were changed/);
  const gate = improvementGate({ records: await db2.read(), model: again.model, device: emptyDevice, machine: idleMachine, now: NOW + 60000 });
  assert.equal(gate.code, 'too-soon', 'enough examples are left, but it is not queued again a minute later');
});

test('a chat deleted after the last check but before promote: the actor refuses and the candidate is discarded', async () => {
  const other = chat(6);
  const { records, model } = world({ good: 8, extraChats: [other] });
  const db = await store(records);
  const better = async (job, signal, progress, { data }) => ({ baseline: cases(data.final, data.final.map(item => item.critical)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } });
  // The chat is forgotten while earlier versions' artifacts are read, after
  // every check in the run: only the actor's own check at promote sees it.
  let reads = 0;
  const read = async () => {
    const all = await db.read();
    reads++;
    return all;
  };
  const change = async (modelId, value) => {
    if (value.action === 'promote') {
      assert.deepEqual([...value.sourceChatIds].sort(), [...model.chatIds].sort(), 'promote names the source chats');
      await db.put('forgottenChat:' + other.id, true);
    }
    return db.change(modelId, value);
  };
  const answer = await runModelImprovement({ id: 'late-delete', payload: { modelRecordId: model.id } }, new AbortController().signal, async () => {}, {
    read, change, model: () => model, now: () => NOW, runArtifact: async jobId => 'adapter:' + jobId, train: withReplies(better), judge: prefersCandidate,
    bind: async () => ({ base, adapter: { path: '/x/late' } }) });
  assert.ok(reads >= 3, 'sources are read again right before promote');
  assert.equal(answer.promoted, false);
  const record = (await db.read())[recordKey(model.id)];
  assert.equal(record.current, 1, 'never promoted');
  assert.equal(record.versions.length, 0);
  assert.equal(record.attempts.at(-1).outcome, 'discarded');
  assert.equal(record.attempts.at(-1).exampleIds, undefined, 'its examples are not marked used');
  assert.ok(record.release.items.some(item => item.artifactId === 'adapter:late-delete'));
  // The actor refuses a promote that names a missing chat or no sources at all.
  const refused = await db.change(model.id, { action: 'promote', startVersion: 1, sourceChatIds: [other.id], version: { number: 2, jobId: 'x', status: 'kept', binding: { base } },
    attempt: { at: NOW, jobId: 'x', outcome: 'promoted' } });
  assert.equal(refused.conflict, 'sources');
  await assert.rejects(db.change(model.id, { action: 'promote', startVersion: 1, version: { number: 2, jobId: 'y' }, attempt: { at: NOW, jobId: 'y', outcome: 'promoted' } }), /Invalid improvement sources/);
});

test('account memory turned off while a run trains: neither the judge nor binding run, and the attempt is discarded', async () => {
  const personal = chat(12, { personalChat: true });
  const { records, model } = world({ good: 0, extraChats: [personal] });
  const db = await store(records);
  let policy = { personal: true, allowed: true };
  const answer = await runModelImprovement({ id: 'memory-off', payload: { modelRecordId: model.id } }, new AbortController().signal, async () => {}, {
    read: db.read, change: db.change, model: () => model, now: () => NOW, runArtifact: async jobId => 'adapter:' + jobId,
    policy, currentPolicy: async () => policy,
    bind: async () => { throw Error('never bound'); },
    judge: () => assert.fail('the judge must not receive revoked source text'),
    train: withReplies(async (job, signal, progress, { data }) => {
      policy = { personal: true, allowed: false };
      return { baseline: cases(data.final, data.final.map(item => item.critical)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } };
    }) });
  assert.equal(answer.promoted, false);
  const record = (await db.read())[recordKey(model.id)];
  assert.equal(record.current, 1);
  assert.equal(record.attempts.at(-1).outcome, 'discarded');
  // The companion wires the live account policy into each run.
  const runtime = await readFile(new URL('../lib/improvement-runtime.mjs', import.meta.url), 'utf8');
  assert.match(runtime, /currentPolicy: memoryPolicy/);
});

test('scheduled consent or a source changing at the judge boundaries discards the attempt', async () => {
  for (const cause of ['scheduled opt-out', 'source feedback removed', 'policy revoked after the judge']) {
    const { records, model, main } = world({ good: 12 });
    const db = await store(records);
    let policy = { personal: true, allowed: true, revision: 1 }, judged = false;
    const job = { id: 'guarded', payload: { modelRecordId: model.id, trigger: 'scheduled', scheduleConsent: records.improvementSettings.scheduleConsent } };
    const answer = await runModelImprovement(job, new AbortController().signal, async () => {}, {
      read: db.read, change: db.change, model: () => model, currentPolicy: async () => policy, policy,
      train: withReplies(async (_job, _signal, _progress, { data }) => {
        if (cause === 'scheduled opt-out') await db.put('improvementSettings', { paused: true });
        return { baseline: cases(data.final, data.final.map(item => item.critical)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } };
      }),
      judge: async (prompts, { checkSources }) => {
        judged = true;
        if (cause === 'source feedback removed')
          await db.put('task:' + main.id, { ...main, turns: main.turns.map(turn => ({ ...turn, feedback: undefined })) });
        await checkSources();
        if (cause === 'policy revoked after the judge') policy = { ...policy, allowed: false, revision: 2 };
        return prefersCandidate(prompts);
      },
      bind: () => assert.fail(cause + ': should never bind'),
    });
    assert.equal(judged, cause !== 'scheduled opt-out', cause);
    assert.equal(answer.promoted, false, cause);
    assert.equal((await db.read())[recordKey(model.id)].attempts.at(-1).outcome, 'discarded', cause);
  }
});

test('mixed edit and Good feedback through a reserved judge launch', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mixed-improvement-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { Device } = await actors();
  for (const outcome of ['complete', 'partial', 'invalid', 'edits withdrawn', 'edits renewed']) {
    await t.test(outcome, async () => {
      const correction = chat(2), repeat = chat(1), privateChat = chat(1, { useModelMemory: false }), restored = chat(1);
      correction.turns[0].request = 'Write the agenda';
      correction.turns[0].feedback.rating = 'needs-work';
      correction.turns[1].request = 'Keep it short';
      correction.turns[1].feedback.edited = { text: 'Agenda: dates and owners.', at: 2005, consent: EDIT_CONSENT };
      repeat.turns[0].request = ' KEEP it ＳＨＯＲＴ ';
      privateChat.turns[0].feedback.edited = { text: 'Private rewrite', at: 2005, consent: EDIT_CONSENT };
      restored.turns[0].feedback.edited = { text: 'Restored rewrite without consent', at: 2005 };
      const { records, model } = world({ good: 9, extraChats: [correction, repeat, privateChat, restored] });
      enableEdits(records);
      const db = await store(records);
      const device = new Device();
      device.alarm = { set: async () => {} };
      const job = { id: id(), accountId: 'fixture', taskId: null, kind: 'model-improve', status: 'queued', createdAt: 1, notBefore: 0,
        payload: { modelRecordId: model.id, trigger: 'scheduled', scheduleConsent: records.improvementSettings.scheduleConsent } };
      await device.enqueue(JSON.stringify(job));
      const attempt = id();
      assert.equal(JSON.parse(await device.reserve('executor', attempt)).id, job.id);
      const inputPath = path.join(root, job.id, 'judge', 'input.json');
      const revoke = outcome.startsWith('edits ');
      const actions = [];
      const update = device.updateProcess.bind(device);
      device.updateProcess = async (owner, change) => {
        const { action } = JSON.parse(change);
        const saved = await update(owner, change);
        actions.push(action);
        if (action === 'begin' && revoke) {
          await workspaceChange(async () => {
            await assert.rejects(readFile(inputPath), { code: 'ENOENT' });
            const disabled = checkedSettings({ includeEdits: false }, settingsOf(await db.read()));
            await db.put('improvementSettings', outcome === 'edits renewed' ? checkedSettings({ includeEdits: true }, disabled) : disabled);
          });
        }
        return saved;
      };
      const worker = `
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const [run, outcome] = process.argv.slice(1);
const input = JSON.parse(readFileSync(path.join(run, 'input.json'), 'utf8'));
const outputs = input.prompts.map(({ id }) => ({ id, raw: JSON.stringify({ verdict: id.endsWith('#current-first') ? 'B' : 'A' }) }));
if (outcome === 'partial') outputs.pop();
if (outcome === 'invalid') outputs.at(-1).raw = 'No verdict';
writeFileSync(path.join(run, 'output.json'), JSON.stringify({ loadedModelPath: input.model, adapter: null, outputs }));
`;
      const signal = new AbortController().signal;
      let heldIds;
      const answer = await withDeviceProcesses(device, attempt, () => runModelImprovement(job, signal, async () => {}, {
        read: db.read, change: db.change, model: () => model, now: () => NOW,
        train: withReplies(async (_job, _signal, _progress, { data }) => {
          const linked = collectExamples(records, model.chatIds)
            .filter(item => [correction.id, repeat.id].includes(item.chatId));
          assert.deepEqual(linked.map(item => item.source).sort(), ['corrected', 'edited', 'good']);
          const splits = [data.train, data.valid, data.final];
          assert.deepEqual(splits.map(items => items.filter(item => linked.some(example => item.id.endsWith(example.id))).length)
            .filter(Boolean), [3], 'edit, correction and repeated Good request are in one partition');
          const corpus = splits.flat().map(item => item.expected.text);
          assert.equal(corpus.filter(text => text === 'Agenda: dates and owners.').length, 2, 'edit replaces the model text and supplies the correction');
          assert.equal(corpus.some(text => /Private rewrite|Restored rewrite/.test(text)), false);
          heldIds = data.final.filter(item => !item.critical).map(item => item.id);
          return { baseline: cases(data.final, data.final.map(item => item.critical)),
            adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } };
        }),
        judge: (prompts, { base, signal, progress, checkSources }) => {
          assert.deepEqual(prompts.map(item => item.id), heldIds.flatMap(id => [id + '#current-first', id + '#candidate-first']));
          return runLocalJudge(job, base, prompts, { signal, progress, checkSources, guardLaunch: work => workspaceJobChange(work, signal) }, {
            root, verifyBase: async () => {},
            command: async run => ({ command: process.execPath, args: ['-e', worker, run, outcome] }),
          });
        },
        bind: async () => {
          assert.equal(outcome, 'complete', 'only complete evidence may bind weights');
          return { base, adapter: { path: '/x/judged/mixed' } };
        },
      }));
      const record = (await db.read())[recordKey(model.id)];
      assert.equal(answer.promoted, outcome === 'complete');
      assert.equal(record.current, outcome === 'complete' ? 2 : 1);
      assert.deepEqual(JSON.parse(await device.read()).active.processes, {});
      if (outcome === 'complete') {
        assert.equal(record.notice.method, 'judge');
        assert.equal(record.notice.judge.wins, heldIds.length);
        assert.deepEqual(record.notice.sources, { edited: 1, good: 11, corrected: 1, pinned: 0 });
        assert.deepEqual(record.versions[0].sources, record.notice.sources);
      } else if (revoke) {
        assert.equal(record.attempts.at(-1).outcome, 'discarded');
        assert.deepEqual(actions, ['begin', 'finished']);
        await assert.rejects(readFile(inputPath), { code: 'ENOENT' });
      } else {
        assert.equal(record.attempts.at(-1).inconclusive, true);
        assert.equal(record.attempts.at(-1).outcome, 'kept-current');
      }
    });
  }
});

test('a stop that lands after bind, right before promote, keeps the current version', async () => {
  const { records, model } = world({ good: 12 });
  const db = await store(records);
  const controller = new AbortController();
  const better = async (job, signal, progress, { data }) => ({ baseline: cases(data.final, data.final.map(item => item.critical)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } });
  const promotes = [];
  let bound = false;
  await assert.rejects(runModelImprovement({ id: 'late-stop', payload: { modelRecordId: model.id } }, controller.signal, async () => {}, {
    model: () => model, now: () => NOW, train: withReplies(better), judge: prefersCandidate, runArtifact: async jobId => 'adapter:' + jobId,
    bind: async () => { bound = true; return { base, adapter: { path: '/x/s' } }; },
    // A forget, rating change or memory-off stop arriving during the last read.
    read: async () => { const all = await db.read(); if (bound) controller.abort(); return all; },
    change: async (modelId, value) => { if (value.action === 'promote') promotes.push(value); return db.change(modelId, value); },
  }));
  assert.equal(promotes.length, 0, 'never promoted after the stop');
  const record = (await db.read())[recordKey(model.id)];
  assert.equal(record.current, 1);
  assert.equal(record.attempts.at(-1).outcome, 'stopped');
});

test('stopping runs for a chat matches only the models that chat belongs to', () => {
  const { records, model, main } = world();
  const ids = modelIdsForChat({ ...records, ['model:' + model.id]: undefined }, main.id);
  for (const found of ids) assert.ok(deriveModels(records, { artifactsOf: () => [] }).byId.get(found).chatIds.includes(main.id));
  assert.deepEqual(modelIdsForChat(records, id()), []);
});

test('failures back off: a failing bind, a bad result or a failed pre-check waits the interval; the run folder is released', async () => {
  const signal = new AbortController().signal;
  const better = async (job, abort, progress, { data }) => ({ baseline: cases(data.final, data.final.map(item => item.critical)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } });
  for (const [name, overrides] of [
    ['bind', { bind: async () => { throw Error('Could not bind the adapter'); }, train: withReplies(better), judge: prefersCandidate }],
    ['result', { bind: async () => ({}), train: async () => ({ baseline: { score: 1, cases: [] } }) }],
    ['precheck', { precheck: async () => { throw Error('The local MLX model and runtime must already be installed.'); }, train: async () => { throw Error('never trained'); } }],
  ]) {
    const { records, model } = world();
    const db = await store(records);
    await assert.rejects(runModelImprovement({ id: 'fail-' + name, payload: { modelRecordId: model.id } }, signal, async () => {}, {
      read: db.read, change: db.change, model: () => model, now: () => NOW, runArtifact: async jobId => 'adapter:' + jobId, ...overrides }));
    const saved = await db.read(), record = saved[recordKey(model.id)];
    assert.equal(record.attempts.at(-1).outcome, 'failed', name);
    assert.equal(record.lastCompletedAt, NOW, name + ' counts against the interval');
    assert.ok(record.release.items.some(item => item.artifactId === 'adapter:fail-' + name), name + ' run folder is released');
    assert.equal(record.current, 1);
    const gate = improvementGate({ records: saved, model, device: emptyDevice, machine: idleMachine, now: NOW + 60000 });
    assert.equal(gate.code, 'too-soon', name + ' is not queued again a minute later');
  }
});

test('a stop during or after training leaves the current version and queues the partial run for release', async () => {
  const { records, model } = world();
  const db = await store(records);
  const controller = new AbortController();
  const deps = { read: db.read, change: db.change, model: () => model, runArtifact: jobId => 'adapter:' + jobId,
    bind: async () => { throw Error('never bound'); },
    train: async (job, signal, progress, { data }) => { controller.abort(Error('Stopped for your work')); return {
      baseline: cases(data.final, data.final.map(() => false)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } }; } };
  await assert.rejects(runModelImprovement({ id: 'stopped', payload: { modelRecordId: model.id } }, controller.signal, async () => {}, deps), /Stopped/);
  const record = (await db.read())[recordKey(model.id)];
  assert.equal(record?.current ?? 1, 1, 'still the original version');
  assert.equal(record?.versions?.length ?? 0, 0);
  const failing = new AbortController();
  deps.train = async () => { failing.abort(Error('Stopped for your work')); throw Error('Stopped for your work'); };
  await assert.rejects(runModelImprovement({ id: 'mid', payload: { modelRecordId: model.id } }, failing.signal, async () => {}, deps));
  const after = (await db.read())[recordKey(model.id)];
  assert.equal(after.attempts.at(-1).outcome, 'stopped');
  assert.ok(after.release.items.some(item => item.artifactId === 'adapter:mid'));
  assert.equal(after.lastCompletedAt, undefined, 'a stopped run does not count against the interval');
  // A stop right after binding: nothing is kept, the bound folder is released.
  const late = new AbortController();
  deps.train = withReplies(async (job, signal, progress, { data }) => ({ baseline: cases(data.final, data.final.map(item => item.critical)), adapted: { ...cases(data.final, data.final.map(() => true)), nonzeroLoRABParameters: 4 } }));
  deps.judge = prefersCandidate;
  deps.bind = async () => { late.abort(Error('Stopped for your work')); return { base, adapter: { path: '/late' } }; };
  await assert.rejects(runModelImprovement({ id: 'late', payload: { modelRecordId: model.id } }, late.signal, async () => {}, deps));
  const last = (await db.read())[recordKey(model.id)];
  assert.equal(last.current, 1); assert.equal(last.attempts.at(-1).outcome, 'stopped');
  assert.ok(last.release.items.some(item => item.artifactId === 'adapter:late'));
});

test('rollback: use any kept version or v1; a freed version is refused; a running run is stopped first', async () => {
  const { records, model } = world({ improvement: { current: 3, versions: [
    { number: 2, status: 'kept', binding: { base, adapter: { path: '/a2' } } },
    { number: 3, status: 'kept', binding: { base, adapter: { path: '/a3' } } },
    { number: 4, status: 'removed', binding: null }, { number: 5, status: 'removing', binding: null }] , notice: { number: 3 } } });
  const db = await store(records);
  const stopped = [];
  const deps = { read: db.read, change: db.change,
    stopBackground: async (match, reason) => stopped.push([match({ kind: 'model-improve', payload: { modelRecordId: model.id } }), reason]) };
  await useVersion(model.id, 2, deps);
  let saved = await db.read();
  assert.equal(saved[recordKey(model.id)].current, 2);
  assert.equal(saved[recordKey(model.id)].notice, null, 'the notice is cleared');
  assert.deepEqual(stopped[0], [true, 'You chose another version.']);
  assert.equal(improvedBinding(saved, model.id, saved['task:' + model.chatIds[0]]).binding.adapter.path, '/a2');
  await useVersion(model.id, 1, deps);
  saved = await db.read();
  assert.equal(improvedBinding(saved, model.id, saved['task:' + model.chatIds[0]]), null, 'v1 is the original weights');
  await assert.rejects(useVersion(model.id, 4, deps), error => error.status === 404 && /no longer on this Mac/.test(error.message));
  await assert.rejects(useVersion(model.id, 5, deps), error => error.status === 404, 'a version being freed can’t be used');
  await assert.rejects(useVersion(model.id, 9, deps), /no longer/);
  // A different base never gets this adapter.
  await useVersion(model.id, 3, deps);
  saved = await db.read();
  const other = { ...saved['task:' + model.chatIds[0]], prepared: { binding: { base: { ...base, fingerprint: 'other' } } } };
  assert.throws(() => improvedBinding(saved, model.id, other), /active model version cannot be verified/);
});

test('improvement changes are single actor updates: interleaved release, attempt, pause and use never lose each other', async () => {
  const { records, model } = world({ improvement: { current: 2, versions: [
    { number: 2, status: 'kept', jobId: 'j2', binding: { base, adapter: { path: '/a2' } } },
    { number: 3, status: 'removing', jobId: 'j3', binding: null, artifact: 'adapter:j3' }],
    release: { items: [{ artifactId: 'adapter:j3', version: 3, reason: 'older-version' }], done: {} } } });
  const db = await store(records);
  // A release that resolves after other changes land: it must not write back a stale record.
  let finish;
  const slow = processReleases(model.id, { read: db.read, change: db.change, release: () => new Promise(resolve => { finish = resolve; }) });
  await new Promise(resolve => setImmediate(resolve));
  await db.change(model.id, { action: 'pause', paused: true });
  await db.change(model.id, { action: 'attempt', counted: true, attempt: { at: 5, jobId: 'j9', outcome: 'failed', reason: 'x' } });
  await useVersion(model.id, 1, { read: db.read, change: db.change });
  finish({ released: true, deleted: true, reclaimedBytes: 7 });
  await slow;
  const record = (await db.read())[recordKey(model.id)];
  assert.equal(record.paused, true, 'pause kept');
  assert.equal(record.current, 1, 'Go back kept');
  assert.equal(record.attempts.at(-1).jobId, 'j9', 'attempt kept');
  assert.equal(record.versions.find(item => item.number === 3).freedBytes, 7, 'release kept');
  // The same attempt twice (a restart) is recorded once.
  await db.change(model.id, { action: 'attempt', counted: true, attempt: { at: 6, jobId: 'j9', outcome: 'failed', reason: 'x' } });
  assert.equal((await db.read())[recordKey(model.id)].attempts.filter(item => item.jobId === 'j9').length, 1);
  // Improvement records can't be overwritten with a plain put.
  await assert.rejects(db.project.put(recordKey(model.id), JSON.stringify({ current: 9 })), /its own endpoint/);
});

test('chats with memory turned off, and personal chats the account keeps private, never become examples', () => {
  // Model memory is per model (memoryKey): the turned-off chat uses another revision.
  const off = chat(4, { model: { ...mlx, revision: 'r-off' } }), personal = chat(4, { personalChat: true });
  const { records, model } = world({ good: 4, extraChats: [off, personal] });
  records[memoryKey(off)] = { enabled: false, notes: '' };
  const ids = policy => new Set(collectExamples(records, model.chatIds, policy).map(example => example.chatId));
  const open = ids({ personal: true, allowed: true });
  assert.equal(open.has(off.id), false, 'memory turned off in chat settings');
  assert.equal(open.has(personal.id), true);
  assert.equal(ids({ personal: true, allowed: false }).has(personal.id), false, 'the account does not allow memory');
  assert.equal(ids({ personal: false, allowed: true }).has(personal.id), false, 'signed out: a personal chat stays private');
  records[memoryKey(personal)] = { enabled: true };
  assert.equal(ids({ personal: false, allowed: true }).has(personal.id), true, 'turned on explicitly');
});

test('held-out examples are split by source turn, and use a tolerant match; fixed checks stay exact', () => {
  // One turn that yields two examples (a Good reply and its pin with other text).
  const examples = [];
  for (let index = 0; index < 30; index++) {
    const chatId = id(), turnId = id();
    examples.push({ id: index.toString(16).padStart(32, 'a'), chatId, turnId, request: 'q' + index, response: 'a' + index, source: 'good' },
      { id: index.toString(16).padStart(32, 'b'), chatId, turnId, request: 'q' + index, response: 'pinned ' + index, source: 'pinned' });
  }
  const split = splitExamples(examples);
  const sourceOfCase = item => examples.find(example => item.id.endsWith(example.id));
  const trained = new Set([...split.train, ...split.valid].map(item => sourceOf(sourceOfCase(item))));
  const held = split.final.filter(item => item.id.startsWith('heldout-'));
  assert.ok(held.length >= 2);
  for (const item of held) {
    assert.equal(trained.has(sourceOf(sourceOfCase(item))), false, 'no turn is on both sides');
    assert.equal(item.match, 'similar');
  }
  for (const check of split.final.filter(item => item.critical)) assert.equal(check.match, undefined);
});

test('request and correction groups are disjoint across train, validation and two independent holdouts', () => {
  const data = Array.from({ length: 12 }, (_, index) => ({ id: 'x' + index, chatId: 'chat' + index, turnId: 'turn' + index,
    request: index < 3 ? ['Ａsk again', 'ask  again ', 'Ask again'][index] : 'Request ' + index, response: 'Answer ' + index, source: 'good' }));
  data.push({ ...data[3], id: 'linked', request: data[0].request, source: 'corrected' });
  const split = splitExamples(data);
  assert.ok(split.heldOutGroups >= 2);
  const byId = new Map([...split.train, ...split.valid, ...split.final].filter(item => !item.critical)
    .map(item => item.id.split('-').reverse()));
  assert.equal(new Set(['x0', 'x1', 'x2', 'x3', 'linked'].map(id => byId.get(id))).size, 1, 'same prompt and correction-linked source stay together');
  assert.ok(split.train.length && split.valid.length);
  assert.ok(split.final.filter(case_ => !case_.critical).length >= 2);
  const { records, model, main } = world({ good: 12 });
  records['task:' + main.id] = { ...main, turns: main.turns.map(turn => ({ ...turn, request: 'Same request' })) };
  assert.equal(improvementGate({ records, model, device: emptyDevice, machine: idleMachine, now: NOW }).code, 'distinct-examples');
  assert.equal(splitExamples(collectExamples(records, model.chatIds)).heldOutGroups, 0);
});

test('the tolerant scorer: normalised text and token overlap pass, an unrelated reply and a near-miss fixed check fail', () => {
  const score = (case_, plan) => {
    const run = spawnSync('python3', ['-I', 'scripts/finetune-worker.py', 'score'], { input: JSON.stringify({ case: case_, plan }), encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout).passed;
  };
  const expected = { text: 'Thanks, Sam! The quarterly report is attached; let me know if anything is unclear.' };
  assert.equal(score({ match: 'similar', expected }, { text: 'thanks sam — the quarterly report is attached. Let me know if anything is unclear' }), true);
  assert.equal(score({ match: 'similar', expected }, { text: 'Thanks Sam, the quarterly report is attached, let me know if anything looks unclear.' }), true);
  assert.equal(score({ match: 'similar', expected }, { text: 'I can’t open attachments.' }), false);
  assert.equal(score({ expected }, { text: expected.text.toLowerCase() }), false, 'without match: exact');
  assert.equal(score({ match: 'similar', critical: true, expected: { text: 'UNKNOWN' } }, { text: 'unknown' }), false, 'fixed checks stay exact');
});

test('Device: a confirmed report step never stops a running improvement; other work does', async () => {
  const { Device } = await actors();
  const device = new Device();
  device.alarm = { set: async () => {} };
  const job = (kind, at, payload = {}) => ({ id: id(), kind, accountId: 'a', taskId: id(), payload, status: 'queued', createdAt: at, notBefore: 0 });
  await device.enqueue(JSON.stringify(job('model-improve', 1)));
  assert.equal(JSON.parse(await device.reserve('e', 'a1')).kind, 'model-improve');
  await device.enqueue(JSON.stringify(job('trend-calculate', 2, { fromCsv: true, confirmedOperation: 'monthly-sum' })));
  assert.notEqual(JSON.parse(await device.read()).active.cancel, true, 'a report-slot job leaves the run alone');
  assert.equal(reportSlotJob({ kind: 'trend-calculate', payload: { reuseToolId: 'x' } }), true);
  assert.equal(reportSlotJob({ kind: 'trend-plan', payload: {} }), false);
  await device.enqueue(JSON.stringify(job('trend-plan', 3)));
  assert.equal(JSON.parse(await device.read()).active.cancel, true, 'model-slot work stops it');
});

test('Improve now and the scheduler share one lock', async () => {
  const order = [];
  let release;
  const first = improvementLock(async () => { order.push('pass:start'); await new Promise(resolve => { release = resolve; }); order.push('pass:end'); });
  const second = improvementLock(async () => { order.push('now'); });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['pass:start']);
  release(); await first; await second;
  assert.deepEqual(order, ['pass:start', 'pass:end', 'now']);
  await assert.rejects(improvementLock(async () => { throw Error('boom'); }));
  assert.equal(await improvementLock(async () => 'still works'), 'still works');
});

test('settings validate; storage counts kept versions and the model owns its improvement record', () => {
  assert.deepEqual(checkedSettings({ keepVersions: 3, paused: true }, defaultImprovementSettings()), { ...defaultImprovementSettings(), keepVersions: 3, paused: true });
  assert.throws(() => checkedSettings({ keepVersions: 9 }, defaultImprovementSettings()), /1 to 5/);
  assert.throws(() => checkedSettings({ paused: 'yes' }, defaultImprovementSettings()), /on or off/);
  assert.throws(() => checkedSettings({ cloud: true }, defaultImprovementSettings()), /Choose/);
  const { records } = world();
  const tuned = Object.values(records).find(item => item.kind === 'conversation');
  tuned.prepared = { selected: 'adapter', binding: { base, adapter: { path: '/x/.local-lab/finetune/seed/adapter', files: { 'adapters.safetensors': { sha256: 'seed' } } } } };
  const { models } = deriveModels(records, { root: '/x/.local-lab', artifactsOf: () => [] });
  const model = models.find(item => item.chatIds.includes(tuned.id));
  records[recordKey(model.id)] = { modelId: model.id, current: 2, versions: [{ number: 2, status: 'kept', binding: { base, adapter: { path: '/x/.local-lab/finetune/run-v2/adapter' } } }] };
  records['job:run-v2'] = { id: 'run-v2', kind: 'model-improve', status: 'ready', payload: { modelRecordId: model.id } };
  const again = deriveModels(records, { root: '/x/.local-lab', artifactsOf: () => [] }).models.find(item => item.id === model.id);
  assert.ok(again.sources.has('improvement:' + model.id) && again.sources.has('job:run-v2'), 'versions and runs belong to the model');
  records[recordKey(model.id)].versions.push({ number: 3, status: 'removed', binding: null });
  const refs = recordArtifacts('improvement:' + model.id, records[recordKey(model.id)], records, '/x/.local-lab');
  assert.equal(refs.filter(item => item.kind === 'adapter').length, 1, 'a kept version holds its weights; a freed one holds nothing');
});

test('power source: pmset on macOS, power_supply on Linux, unknown otherwise', async () => {
  let now = Date.now() + 10 * DAY;
  const next = () => (now += 60000);
  const mac = text => powerSource({ platform: 'darwin', now: next(), run: async () => ({ stdout: text }) });
  assert.equal((await mac("Now drawing from 'AC Power'\n")).source, 'ac');
  assert.equal((await mac("Now drawing from 'Battery Power'\n")).source, 'battery');
  assert.equal((await mac('nothing')).source, 'unknown');
  assert.equal((await powerSource({ platform: 'darwin', now: next(), run: async () => { throw Error('no pmset'); } })).source, 'unknown');
  const files = { 'AC/type': 'Mains', 'AC/online': '1', 'BAT0/type': 'Battery' };
  const linux = online => powerSource({ platform: 'linux', now: next(), readDir: async () => ['AC', 'BAT0'],
    readText: async file => { const key = file.split('/').slice(-2).join('/'); if (key === 'AC/online') return online; if (!(key in files)) throw Error('missing'); return files[key]; } });
  assert.equal((await linux('1')).source, 'ac');
  assert.equal((await linux('0')).source, 'battery');
  assert.equal((await powerSource({ platform: 'win32', now: next() })).source, 'unknown');
});

test('machine probes time out and callers at the same moment share one', async () => {
  let calls = 0, options = null;
  const run = async (command, args, given) => { calls++; options = given; await new Promise(resolve => setTimeout(resolve, 10)); return { stdout: "Now drawing from 'AC Power'\n" }; };
  const now = Date.now() + 1000 * DAY;
  const [a, b] = await Promise.all([powerSource({ platform: 'darwin', now, run }), powerSource({ platform: 'darwin', now, run })]);
  assert.equal(calls, 1); assert.equal(a, b); assert.equal(options.timeout, 2000);
  let vm = 0;
  const vmRun = async (command, args, given) => { vm++; assert.equal(given.timeout, 2000); return { stdout: 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 65536.\nPages inactive: 0.\nPages speculative: 0.\n' }; };
  const [x, y] = await Promise.all([reclaimableMemoryBytes({ platform: 'darwin', run: vmRun }), reclaimableMemoryBytes({ platform: 'darwin', run: vmRun })]);
  assert.equal(vm, 1); assert.equal(x, 2 ** 30); assert.equal(y, 2 ** 30);
  assert.equal(await reclaimableMemoryBytes({ platform: 'darwin', run: async () => { throw Error('timed out'); } }), null);
});

test('Forget that I…: Undo lasts a day, and a dismissed chip can’t restore', async () => {
  const { Project } = await actors();
  const project = new Project();
  const change = async value => JSON.parse(await project.memoryChange(JSON.stringify(value)));
  const item = text => ({ id: id(), text, source: 'user', createdAt: 1, updatedAt: 1, scope: 'global' });
  const [a, b, c] = [item('Lives in Faro'), item('Plays cello'), item('Drinks tea')];
  for (const value of [a, b, c]) await change({ action: 'add', item: value });
  await change({ action: 'forget', ids: [a.id, b.id, c.id], at: NOW });
  assert.deepEqual((await change({ action: 'restore', ids: [a.id], at: NOW + DAY - 1 })).restored.map(value => value.id), [a.id]);
  assert.deepEqual((await change({ action: 'restore', ids: [b.id], at: NOW + DAY + 1 })).restored, [], 'after a day it is gone');
  await change({ action: 'dismiss-forgotten', ids: [c.id] });
  assert.deepEqual((await change({ action: 'restore', ids: [c.id], at: NOW + 1 })).restored, []);
  assert.equal(JSON.parse(await project.read()).memory.recentlyForgotten.length, 0);
});

test('deleting a chat never fails because an improvement run is slow to stop', () => {
  const fixture = new URL('./fixtures/forget-chat-slow-stop.mjs', import.meta.url).pathname;
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', fixture], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

// ── The offer when a model is made, and plain progress ─────────────────────
const uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function offerWorld(options = {}) {
  const made = world(options);
  made.records.improvementSettings = defaultImprovementSettings();
  const db = await store(made.records);
  const settings = input => saveImprovementSettings(input, { read: db.read, save: db.put });
  const deps = { read: db.read, change: db.change, saveSettings: settings, now: () => NOW };
  return { ...made, db, settings, deps };
}

test('a model offer cannot enable the account schedule or resume a model', async () => {
  const { model, db, settings, deps } = await offerWorld();
  assert.equal(improvementOffer(await db.read(), model), 'ask');
  for (const bad of [null, [], {}, { answer: 'yes' }, { answer: 'turn-on' }, { answer: 'not-now', scheduleEnabled: true }])
    await assert.rejects(answerOffer(model.id, bad, deps), /Choose Not now here/);
  await assert.rejects(db.change(model.id, { action: 'offer', answer: 'turned-on', at: NOW }), /Choose Not now here/);
  assert.equal(settingsOf(await db.read()).scheduleConsent, undefined);
  await db.change(model.id, { action: 'pause', paused: true });
  await settings({ scheduleEnabled: true });
  const records = await db.read();
  const consent = settingsOf(records).scheduleConsent;
  assert.match(consent, uuidShape);
  assert.equal(scheduledImprovementAllowed(records, { payload: { trigger: 'scheduled', scheduleConsent: consent } }), true);
  assert.equal(records[recordKey(model.id)].paused, true, 'account Settings never resumes a paused model');
  assert.equal(improvementOffer(records, model), 'on');
});

test('offer: Not now is recorded for that model only and never turns improvement on', async () => {
  const { records, model, main } = world();
  records.improvementSettings = defaultImprovementSettings();
  const other = chat(12);
  records['task:' + other.id] = other;
  const second = { id: id(), kind: 'chat', chatIds: [other.id], createdAt: 400, status: 'in-use' };
  const db = await store(records);
  const deps = { read: db.read, change: db.change, now: () => NOW, saveSettings: () => assert.fail('Not now never saves settings') };
  await answerOffer(model.id, { answer: 'not-now' }, deps);
  await answerOffer(model.id, { answer: 'not-now' }, deps);
  const saved = await db.read();
  assert.equal(settingsOf(saved).scheduleConsent, undefined); assert.equal(settingsOf(saved).paused, true);
  assert.deepEqual(saved[recordKey(model.id)].offer, { answer: 'not-now', at: NOW });
  assert.equal(improvementOffer(saved, model), 'not-now');
  assert.equal(improvementOffer(saved, second), 'ask', 'another model is still asked');
  assert.equal(improvementStatus({ records: saved, model, machine: idleMachine, now: NOW }).progress.text, 'Background improvement is off');
  // A model that can't improve on this Mac is never offered.
  saved['task:' + main.id] = { ...main, recipeKind: 'email' };
  assert.equal(improvementOffer(saved, model), null);
});

test('progress: plain text for every state, from the record and the gate', () => {
  const progress = (made, extra = {}) => improvementStatus({ records: made.records, model: made.model, device: emptyDevice, machine: idleMachine, now: NOW, ...extra }).progress;
  // No versions yet, still collecting.
  assert.deepEqual(progress(world({ good: 4 })), { text: 'Waiting for 6 more feedback examples', lastRun: '' });
  assert.equal(progress(world({ good: MIN_TOTAL_EXAMPLES - 1 })).text, 'Waiting for 1 more feedback examples');
  const ready = world();
  assert.equal(progress(ready).text, 'Ready to learn from 12 replies');
  // Waiting for idle, power or resources, or for the interval.
  assert.equal(progress(ready, { machine: { ...idleMachine, power: { source: 'battery' } } }).text, 'Waiting for power');
  assert.equal(progress(ready, { device: { ...emptyDevice, history: [{ id: id(), kind: 'conversation-turn', status: 'ready', finishedAt: NOW - 1 }] } }).text,
    'Waiting for the Mac to be idle');
  assert.equal(progress(world({ settings: { onlyOnPower: false, onlyWhenIdle: false } }), {
    machine: { ...idleMachine, power: { source: 'battery' } },
    device: { ...emptyDevice, history: [{ id: id(), kind: 'conversation-turn', status: 'ready', finishedAt: NOW - 1 }] }
  }).text, 'Ready to learn from 12 replies');
  // An 8 GB Mac can't hold the smallest settings (an estimate), so it waits.
  assert.equal(progress(ready, { machine: { ...idleMachine, ...macFacts(8, 4, 100) } }).text, 'Needs about 9 GB of memory');
  assert.equal(progress(world({ improvement: { lastCompletedAt: NOW - 1 } })).text, 'Waiting a few hours since the last run');
  assert.equal(progress(world({ improvement: { paused: true } })).text, 'Paused');
  assert.equal(progress(world({ settings: { paused: true, scheduleConsent: undefined } })).text, 'Background improvement is off');
  const running = world();
  running.records['job:' + id()] = { kind: 'model-improve', status: 'running', payload: { modelRecordId: running.model.id } };
  assert.equal(progress(running).text, 'Improving in the background');
  // A new version kept, then a candidate that was not kept.
  const kept = world();
  const used = collectExamples(kept.records, kept.model.chatIds).map(item => item.id);
  const promoted = { at: NOW - 1, outcome: 'promoted', version: 3, candidate: 7, current: 5, total: 9, exampleIds: used };
  kept.records[recordKey(kept.model.id)] = { modelId: kept.model.id, current: 3, lastCompletedAt: NOW - MIN_INTERVAL_MS - 1,
    versions: [{ number: 2, status: 'kept', exampleCount: 10 }, { number: 3, status: 'kept', exampleCount: 12 }], attempts: [promoted] };
  assert.deepEqual(progress(kept), { text: 'v3 · learned from 12 replies · Waiting for 8 more new feedback examples', lastRun: 'New version v3 kept: 7 of 9 checks right, up from 5' });
  // A run the local judge decided says what the judge found, not overlap counts.
  kept.records[recordKey(kept.model.id)].attempts = [{ ...promoted, method: 'judge', judge: { wins: 6, losses: 1, ties: 2, judged: 9 } }];
  assert.equal(progress(kept).lastRun, 'New version v3 kept: a local judge preferred it on 6 of 9 held-out replies');
  // The judge could not decide: the line says the check was inconclusive, not that overlap kept anything.
  kept.records[recordKey(kept.model.id)].attempts = [promoted, { at: NOW, outcome: 'kept-current', method: 'judge', inconclusive: true,
    reason: 'The local judge couldn’t decide which replies were better, so the current version was kept.', exampleIds: used }];
  assert.equal(progress(kept).lastRun, 'Last try not kept: the check was inconclusive. The local judge couldn’t decide which replies were better, so the current version was kept.');
  kept.records[recordKey(kept.model.id)].attempts = [promoted, { at: NOW, outcome: 'kept-current', reason: 'No held-out user task improved.', exampleIds: used }];
  assert.equal(progress(kept).lastRun, 'Last try not kept. No held-out user task improved.');
  kept.records[recordKey(kept.model.id)].attempts = [promoted, { at: NOW, outcome: 'discarded', reason: 'Some chats or replies it learned from were deleted or made private while it ran, so it was not kept.' }];
  assert.equal(progress(kept).lastRun, 'Last try discarded. Some chats or replies it learned from were deleted or made private while it ran, so it was not kept.');
  // A model that can't improve here says why.
  const email = world(); email.records['task:' + email.main.id] = { ...email.main, recipeKind: 'email' };
  assert.equal(progress(email).text, 'Email models can’t improve their weights on this Mac yet.');
});

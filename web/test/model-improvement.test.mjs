// Background improvement (redesign phase 6): the model page section, going
// back to a version, the notice in a model's chats, Settings › Improvement
// and the Mac status chip. Shapes follow lib/model-improvement.mjs improvementStatus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { modelPage } from '../src/model-page.js';
import { improvementSection, improvementNotice, improvementOfferCard, improvementSettingsPanel, noticeSeen, examplesText } from '../src/improvement.js';
import { macStatus } from '../src/mac-status.js';
import { queueSummary } from '../src/activity-state.js';

function dom(t) {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  window.HTMLElement.prototype.focus = function () {};
  // linkedom's select has no value setter (as in the other app tests).
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { configurable: true,
    get() { return this.querySelector('option[selected]')?.value || ''; },
    set(value) { for (const option of this.querySelectorAll('option')) option.toggleAttribute('selected', option.value === value); } });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
const button = (root, text) => [...root.querySelectorAll('button')].find(node => node.textContent.trim() === text);
const MODEL = '9a1c2b3d-4e5f-5a6b-8c7d-0e1f2a3b4c5d';
const CHAT = '6f1d8f62-6a4b-4d0f-9d4e-2f9a3c1b7e10';
const NOW = Date.UTC(2026, 11, 10, 12);
const memoryStore = () => { const data = new Map(); return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) }; };

const status = (overrides = {}) => ({
  modelId: MODEL, supported: true, state: 'up-to-date', label: 'Up to date · v3 (judged better than v2 on 4 of 5 held-out replies)', reason: 'Up to date',
  examples: 24, newExamples: 2, minExamples: 10, minNewExamples: 8, sources: { edited: 3, good: 15, corrected: 4, pinned: 2 },
  current: { number: 3, label: 'v3', score: { right: 7, previousRight: 5, total: 9 }, createdAt: NOW - 86400000 },
  versions: [
    { number: 3, label: 'v3', status: 'current', createdAt: NOW - 86400000, exampleCount: 24, score: { right: 7, previousRight: 5, total: 9, method: 'judge',
      judge: { available: true, wins: 4, losses: 0, ties: 1, judged: 5 } }, previousNumber: 2, canUse: false },
    { number: 2, label: 'v2', status: 'kept', createdAt: NOW - 5 * 86400000, exampleCount: 12, score: { right: 5, previousRight: 4, total: 8 }, previousNumber: 1, canUse: true },
    { number: 1, label: 'v1', status: 'kept', original: true, createdAt: NOW - 9 * 86400000, canUse: true },
  ],
  tried: [{ at: NOW - 3 * 86400000, outcome: 'kept-current', reason: 'Got one check wrong that the current version got right.', candidate: 6, current: 7, total: 9, exampleCount: 20 }],
  paused: false, settings: { paused: true, scheduleEnabled: false, onlyOnPower: true, onlyWhenIdle: true, runWhenPowerUnknown: false, keepVersions: 2 },
  job: null, notice: null, lastCompletedAt: NOW - 86400000, power: 'ac',
  ...overrides,
});
const model = { id: MODEL, name: 'Weekly update writer', kind: 'chat', status: 'saved', chatIds: [CHAT], chats: [{ id: CHAT, title: 'Write the weekly update', at: NOW }],
  baseModel: { id: 'mlx-community/Qwen3-4B-4bit' }, sizeBytes: 84_000_000, lastUsedAt: NOW };
function fakeApi(initial = status()) {
  let current = initial;
  const calls = [];
  return {
    calls, set: next => { current = next; },
    get: async path => {
      calls.push(['GET', path]);
      if (path === '/api/models/' + MODEL) return model;
      if (path === '/api/models/' + MODEL + '/improvement') return current;
      if (path === '/api/improvement/settings') return { ...current.settings, power: 'unknown', earlierVersions: 2, earlierBytes: 168_000_000 };
      throw Error('unexpected ' + path);
    },
    patch: async (path, body) => {
      calls.push(['PATCH', path, body]);
      if (path.endsWith('/improvement')) { current = { ...current, paused: body.paused, state: body.paused ? 'paused' : 'up-to-date', label: body.paused ? 'Paused' : current.label }; return current; }
      if (path === '/api/improvement/settings') { current = { ...current, settings: { ...current.settings, ...body } }; return { ...current.settings, power: 'unknown', earlierVersions: 1, earlierBytes: 84_000_000 }; }
      throw Error('unexpected ' + path);
    },
    post: async path => {
      calls.push(['POST', path]);
      const use = path.match(/\/versions\/(\d+)\/use$/);
      if (use) {
        const number = Number(use[1]);
        current = { ...current, current: { number, label: 'v' + number }, label: 'Up to date · v' + number,
          versions: current.versions.map(item => ({ ...item, status: item.number === number ? 'current' : 'kept', canUse: item.number !== number })) };
        return current;
      }
      if (path.endsWith('/improvement/run')) { current = { ...current, state: 'queued', job: { id: 'job-1', status: 'queued' } }; return { jobId: 'job-1', status: current }; }
      if (path === '/api/jobs/job-1/cancel') { current = { ...current, job: null }; return { cancelled: true }; }
      throw Error('unexpected ' + path);
    },
  };
}

test('model page: quiet status line, versions with scores, Use this version, Pause and Improve now', async t => {
  dom(t);
  const api = fakeApi();
  const page = modelPage(api, { improvementAvailable: () => true, now: () => NOW });
  document.body.append(page.element);
  await page.show(MODEL);
  await flush();
  const facts = [...page.element.querySelectorAll('.model-page-facts dt')].map(node => node.textContent);
  assert.equal(facts.includes('Improvement'), false, 'improvement is shown once: in its section, not also among the facts');
  assert.equal((page.element.textContent.match(/Up to date · v3/g) || []).length, 1);
  const section = page.element.querySelector('.model-page-improvement');
  assert.equal(section.hidden, false);
  assert.equal(section.querySelector('.improvement-line').textContent, 'Up to date · v3 (judged better than v2 on 4 of 5 held-out replies)');
  assert.equal(section.querySelector('.improvement-examples').textContent, 'Learning from 24 examples · 3 edited by you · 15 marked Good · 4 corrected · 2 pinned');
  const rows = [...section.querySelectorAll('.improvement-versions li')];
  assert.deepEqual(rows.map(row => row.dataset.status), ['current', 'kept', 'kept']);
  assert.match(rows[0].textContent, /v3Current.*judged better than v2 on 4 of 5 held-out replies/);
  assert.doesNotMatch(rows[0].textContent, /worse on/, 'no losses, so none are listed');
  assert.match(rows[1].textContent, /5 of 8 checks right \(v1 had 4\)/, 'a version decided by word overlap keeps its checks count');
  assert.match(rows[2].textContent, /Original/);
  assert.equal(rows[0].querySelector('button') === null, true, 'the current version has no Use button');
  assert.doesNotMatch(section.textContent, /adapter|LoRA/i, 'no training jargon in the primary UI');
  assert.match(section.querySelector('.improvement-tried').textContent, /Got one check wrong/);
  // Go back to v2.
  rows[1].querySelector('button').click();
  await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/models/' + MODEL + '/versions/2/use']);
  assert.equal(section.querySelector('.improvement-status').textContent, 'Now using v2.');
  assert.equal(section.querySelector('.improvement-versions li[data-status="current"] strong').textContent, 'v2');
  // Pause and resume this model.
  button(section, 'Pause').click();
  await flush();
  assert.deepEqual(api.calls.at(-1), ['PATCH', '/api/models/' + MODEL + '/improvement', { paused: true }]);
  assert.ok(button(section, 'Resume'));
  // Improve now queues at low priority; Stop cancels the run.
  button(section, 'Improve now').click();
  await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/models/' + MODEL + '/improvement/run']);
  assert.match(section.querySelector('.improvement-status').textContent, /low priority/);
  assert.equal(button(section, 'Improve now').hidden, true);
  button(section, 'Stop').click();
  await flush();
  assert.ok(api.calls.some(call => call[1] === '/api/jobs/job-1/cancel'));
  assert.equal(section.querySelector('.improvement-status').textContent, 'Stopped. The current version is unchanged.');
});

test('model page: unsupported models show only the reason; without the feature nothing is asked', async t => {
  dom(t);
  const api = fakeApi(status({ supported: false, state: 'unsupported', label: 'Email models can’t improve their weights on this Mac yet.', versions: [], tried: [] }));
  const section = improvementSection(api);
  document.body.append(section.element);
  await section.show(model);
  assert.equal(section.element.querySelector('.improvement-line').textContent, 'Email models can’t improve their weights on this Mac yet.');
  assert.equal(section.element.querySelector('.improvement-details').hidden, true);
  const plain = fakeApi();
  const page = modelPage(plain, { improvementAvailable: () => false, now: () => NOW });
  await page.show(MODEL);
  await flush();
  assert.equal(plain.calls.some(call => call[1].endsWith('/improvement')), false);
  assert.equal(page.element.querySelector('.model-page-improvement').hidden, true);
  assert.equal(examplesText({ examples: 1, sources: {} }), 'Learning from 1 example');
  assert.equal(examplesText({ examples: 2, sources: { edited: 2, good: 0 } }), 'Learning from 2 examples · 2 edited by you', 'a status from an older companion without edits still reads');
});

test('chat notice: once per version, What changed shows the measured checks, Go back uses the previous version', async t => {
  dom(t);
  const api = fakeApi();
  const storage = memoryStore();
  const improved = { ...model, improvement: { notice: { number: 3, previousNumber: 2, right: 7, previousRight: 5, total: 9, at: NOW, sources: { edited: 2, good: 5, corrected: 0, pinned: 0 } } } };
  let opened = null;
  const notice = improvementNotice(api, improved, { storage, onOpenModel: item => { opened = item.id; } });
  document.body.append(notice);
  assert.equal(notice.querySelector('.improvement-notice-line').textContent.replace('×', '').trim(), 'This model improved · v3 · What changed');
  const body = notice.querySelector('.improvement-notice-body');
  assert.equal(body.hidden, true);
  button(notice, 'What changed').click();
  assert.equal(body.hidden, false);
  assert.match(body.textContent, /v3 got 7 of 9 right; v2 got 5/);
  assert.match(body.textContent, /Replies it learned from: 2 edited by you and 5 marked Good\./, 'only the recorded sources');
  const judgedNotice = improvementNotice(api, { ...model, improvement: { notice: { number: 5, previousNumber: 4, right: 7, previousRight: 5, total: 9, at: NOW,
    sources: { edited: 2, good: 5 }, method: 'judge', judge: { wins: 3, losses: 1, ties: 1, judged: 5 } } } }, { storage });
  assert.match(judgedNotice.textContent, /On 5 replies it never trained on, a local judge on this Mac preferred v5 for 3 and v4 for 1\. It passed every fixed check\./);
  assert.match(judgedNotice.textContent, /Replies it learned from: 2 edited by you and 5 marked Good\./);
  button(notice, 'Model page').click();
  assert.equal(opened, MODEL);
  button(notice, 'Go back to v2').click();
  await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/models/' + MODEL + '/versions/2/use']);
  assert.match(notice.textContent, /Using v2 again/);
  assert.equal(noticeSeen(MODEL, 3, storage), true);
  assert.equal(improvementNotice(api, improved, { storage }) === null, true, 'not shown again for the same version');
  const dismissed = improvementNotice(api, { ...improved, improvement: { notice: { number: 4, previousNumber: 3 } } }, { storage });
  document.body.append(dismissed);
  dismissed.querySelector('[aria-label="Dismiss"]').click();
  assert.equal(dismissed.isConnected, false);
  assert.equal(noticeSeen(MODEL, 4, storage), true);
  assert.equal(improvementNotice(api, model, { storage }) === null, true, 'no notice without a promotion');
});

test('Settings › Improvement: pause all, power, unknown power, idle and versions kept', async t => {
  dom(t);
  const api = fakeApi();
  let available = false;
  const panel = improvementSettingsPanel(api, { available: () => available });
  document.body.append(panel.element);
  await panel.load();
  assert.equal(panel.element.querySelector('.improvement-settings-fields').hidden, true, 'nothing to change until connected');
  available = true;
  await panel.load();
  const on = panel.element.querySelector('#improvement-on');
  assert.equal(on.checked, false);
  assert.match(panel.element.textContent, /isn’t reporting its power source/);
  assert.match(panel.element.textContent, /2 earlier versions on this Mac · 168 MB/);
  on.checked = true; on.dispatchEvent(new window.Event('change'));
  await flush();
  assert.deepEqual(api.calls.at(-1), ['PATCH', '/api/improvement/settings', { scheduleEnabled: true }]);
  assert.equal(on.checked, true);
  on.checked = false; on.dispatchEvent(new window.Event('change'));
  await flush();
  assert.deepEqual(api.calls.at(-1), ['PATCH', '/api/improvement/settings', { scheduleEnabled: false }]);
  assert.match(panel.element.querySelector('[role=status]').textContent, /Scheduled runs were stopped/);
  const unknown = panel.element.querySelector('#improvement-power-unknown');
  unknown.checked = true; unknown.dispatchEvent(new window.Event('change'));
  await flush();
  assert.deepEqual(api.calls.at(-1), ['PATCH', '/api/improvement/settings', { runWhenPowerUnknown: true }]);
  const power = panel.element.querySelector('#improvement-power');
  power.checked = false; power.dispatchEvent(new window.Event('change'));
  await flush();
  assert.equal(unknown.closest('label').hidden, true, 'the unknown-power choice only matters when waiting for power');
  const keep = panel.element.querySelector('#improvement-keep');
  keep.value = '4'; keep.dispatchEvent(new window.Event('change'));
  await flush();
  assert.deepEqual(api.calls.at(-1), ['PATCH', '/api/improvement/settings', { keepVersions: 4 }]);
});

test('Settings › Improvement: future edits use a separate, reversible switch', async t => {
  dom(t);
  const api = fakeApi(status({ settings: { ...status().settings, paused: false, scheduleEnabled: true, includeEdits: false } }));
  const panel = improvementSettingsPanel(api);
  document.body.append(panel.element);
  await panel.load();
  const edits = panel.element.querySelector('#improvement-edits');
  assert.equal(edits.closest('label').hidden, false);
  assert.equal(edits.checked, false);
  assert.match(edits.closest('label').textContent, /Older and restored edits stay visible/);
  edits.checked = true;
  edits.dispatchEvent(new window.Event('change'));
  await flush();
  assert.deepEqual(api.calls.at(-1), ['PATCH', '/api/improvement/settings', { includeEdits: true }]);
  assert.equal(edits.checked, true);
  edits.checked = false;
  edits.dispatchEvent(new window.Event('change'));
  await flush();
  assert.deepEqual(api.calls.at(-1), ['PATCH', '/api/improvement/settings', { includeEdits: false }]);
  assert.equal(edits.checked, false);
  const older = improvementSettingsPanel(fakeApi(status()));
  await older.load();
  assert.equal(older.element.querySelector('#improvement-edits').closest('label').hidden, true);
});

test('Mac status: a background improvement is named, marked low priority and can be stopped', async t => {
  const { document } = dom(t);
  const parts = { chip: document.createElement('button'), badge: document.createElement('span'), jobs: document.createElement('span'), popover: document.createElement('div') };
  parts.popover.hidden = true;
  document.body.append(...Object.values(parts));
  const stopped = [];
  const mac = macStatus({ ...parts, onConnect() {}, onActivity() {}, onSettings() {}, onStop: async id => stopped.push(id) });
  const improving = { id: 'job-9', kind: 'model-improve', status: 'running', stage: 'Learning from 24 examples', createdAt: 1, payload: { modelRecordId: 'm1' } };
  mac.update({ connected: true, machine: 'Apple M4', state: { jobs: [improving], models: [{ id: 'm1', name: 'Email replies' }] } });
  assert.equal(parts.jobs.textContent, 'Improving Email replies', 'the chip names the model');
  const row = parts.popover.querySelector('.mac-queue li');
  assert.equal(row.dataset.background, 'true');
  assert.equal(row.querySelector('.mac-queue-label').textContent, 'Improving Email replies');
  assert.equal(row.querySelector('.mac-queue-stage').textContent, 'Learning from 24 examples');
  assert.equal(row.querySelectorAll('.state-pill').length, 1, 'one pill: Low priority');
  assert.match(row.textContent, /Low priority/);
  assert.doesNotMatch(parts.popover.querySelector('.mac-popover-summary').textContent, /Improving/, 'the title is not repeated above the row');
  assert.equal((parts.popover.textContent.match(/Improving Email replies/g) || []).length, 1);
  button(row, 'Stop').click();
  await flush();
  assert.deepEqual(stopped, ['job-9']);
  assert.match(parts.popover.querySelector('.mac-popover-summary').textContent, /keeps its current version/);
  // With your own work running, the chip counts your work as usual.
  const mixed = queueSummary({ jobs: [improving, { id: 'r', kind: 'conversation-turn', status: 'queued', createdAt: 2 }] });
  assert.equal(mixed.label, '1 job running · 1 waiting');
  assert.equal(mixed.jobs.find(job => job.id === 'r').background, undefined);
});

test('a preferences-only model suggestion describes the style guide, not weights or versions', async t => {
  dom(t);
  const model = { id: MODEL, name: 'Synthetic model', improvement: { offer: 'ask', offerPath: 'preferences' } };
  const card = improvementOfferCard({ post: async () => ({ offer: 'not-now' }) }, model);
  assert.match(card.textContent, /When background improvement is on, this model keeps a short style guide that it writes on this Mac from replies you mark Good/);
  assert.match(card.textContent, /when memory is on, and you can turn it off/);
  assert.doesNotMatch(card.textContent, /weight|version/i);
  assert.ok(button(card, 'Not now') && button(card, 'Review account settings'));
});

test('settings consent distinguishes local guides from weights before opt-in', async t => {
  dom(t);
  const api = fakeApi(status({weightsSupported:false, preferences:{
    supported:true,on:true,label:'Learned from 3 replies marked Good',
  }}));
  const panel = improvementSettingsPanel(api);
  await panel.load();
  assert.equal(panel.element.querySelector('#improvement-on').checked, false);
  assert.match(panel.element.textContent, /Learned preferences make a style guide from replies you mark Good/);
  assert.match(panel.element.textContent, /Weight tuning uses Good replies, approved corrections and pins/);
  assert.equal(api.calls.some(([method]) => method === 'PATCH'), false);
  const section = improvementSection(api);
  await section.show(model);
  const privacy = section.element.querySelector('.improvement-privacy').textContent;
  assert.match(privacy, /Examples stay on this Mac/);
  assert.doesNotMatch(privacy, /checks it never trained on/);
  assert.match(section.element.querySelector('.improvement-preferences').textContent, /when memory is enabled/);
});

test('model suggestion opens Settings explicitly and only dismissal calls the model API', async t => {
  dom(t);
  const requests = [], triggers = [];
  const model = { id: MODEL, name: 'Synthetic model', improvement: { offer: 'ask' } };
  const api = { post: async (...args) => { requests.push(args); return { offer: 'not-now' }; } };
  const card = improvementOfferCard(api, model, { onReviewSettings: from => triggers.push(from) });
  document.body.append(card);
  const review = button(card, 'Review account settings');
  assert.match(card.textContent, /eligible models in your account on this Mac/);
  review.click();
  assert.deepEqual(triggers, [review]);
  assert.deepEqual(requests, []);
  button(card, 'Not now').click();
  await flush();
  assert.deepEqual(requests, [['/api/models/' + MODEL + '/improvement/offer', { answer: 'not-now' }]]);
});

test('guide-only progress and account opt-in make the two improvement paths clear', async t => {
  dom(t);
  const api = fakeApi(status({
    weightsSupported: false,
    tuning: {tier: 'compact', summary: 'Lighter weight recipe'},
    label: 'Learned from 4 replies marked Good',
    progress: {text:'Learned preferences · Learned from 4 replies marked Good',lastRun:''},
    preferences: {supported:true,on:true,label:'Learned from 4 replies marked Good',
      current:{text:'Lead with the decision.',createdAt:NOW}},
  }));
  const section = improvementSection(api);
  await section.show(model);
  assert.match(section.element.querySelector('.improvement-line').textContent, /^Learned preferences · Learned from 4/);
  assert.equal(section.element.querySelector('.improvement-versions').hidden, true);
  assert.equal(section.element.querySelector('.improvement-recipe').hidden, true);
  assert.equal(section.element.querySelector('.improvement-preferences-guide').textContent, 'Lead with the decision.');
  const settings = improvementSettingsPanel(api);
  await settings.load();
  const optIn = settings.element.querySelector('#improvement-on');
  assert.equal(optIn.checked, false);
  assert.match(settings.element.textContent, /Learned preferences make a style guide from replies you mark Good/);
  assert.match(settings.element.textContent, /Weight tuning uses Good replies, approved corrections and pins/);
  assert.equal(api.calls.some(([method]) => method === 'PATCH'), false);
});

test('guide and weight jobs each show their own activity while the weight count stays visible', async t => {
  dom(t);
  const ready = status({
    weightsSupported: true, weightsReady: false, state: 'ready', examples: 3, sources:{good: 3},
    tuning: {tier: 'compact', summary: 'Lighter weight recipe'},
    label:'Ready to learn your preferences',
    progress:{text:'Learned preferences · Ready to learn your preferences',lastRun:''},
    weightProgress:{text:'Waiting for 7 more feedback examples',lastRun:''},
    preferences:{supported:true,on:true,label:'Ready to learn your preferences'},
  });
  const api = fakeApi(ready);
  const section = improvementSection(api);
  await section.show(model);
  const root = section.element;
  assert.equal(root.querySelector('.improvement-line').textContent, 'Learned preferences · Ready to learn your preferences');
  assert.equal(root.querySelector('.improvement-weight-progress').textContent, 'Weight tuning · Waiting for 7 more feedback examples');
  assert.equal(root.querySelector('.improvement-weight-progress').hidden, false);
  assert.match(root.querySelector('.improvement-examples').textContent, /^Weight tuning · Learning from 3 examples/);
  assert.equal(root.querySelector('.improvement-versions').hidden, false);
  assert.equal(root.querySelector('.improvement-recipe').hidden, false);
  assert.equal(root.querySelector('.improvement-recipe').textContent, 'Lighter weight recipe');

  api.set({...ready, state:'learning', job:{id:'guide',status:'running'},
    progress:{text:'Learned preferences · Learning your preferences from 3 replies',lastRun:''}});
  await section.show(model);
  assert.equal(root.querySelector('.improvement-line').textContent, 'Learned preferences · Learning your preferences from 3 replies');
  assert.equal(root.querySelector('.improvement-weight-progress').textContent, 'Weight tuning · Waiting for 7 more feedback examples');
  assert.doesNotMatch(root.textContent, /Weight tuning · Improving in the background/);

  api.set({...ready, state:'improving', examples:12, sources:{good:12}, job:{id:'weight',status:'running'}, weightProgress:undefined,
    preferences:{...ready.preferences,label:'Waiting for weight tuning to finish'},
    progress:{text:'Weight tuning · Improving in the background',lastRun:''}});
  await section.show(model);
  assert.equal(root.querySelector('.improvement-line').textContent, 'Weight tuning · Improving in the background');
  assert.equal(root.querySelector('.improvement-weight-progress').hidden, true);
  assert.equal(root.querySelector('.improvement-preferences-line').textContent, 'Waiting for weight tuning to finish');
});

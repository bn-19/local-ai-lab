import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { conversationWorkspace } from '../src/conversation.js';
import { modelPage, deleteConfirm, formatBytes } from '../src/model-page.js';
import { modelsPage } from '../src/models-page.js';
import { indexFromRecords, buildModelsIndex } from '../src/models-index.js';
import { macStatus } from '../src/mac-status.js';

function dom(t) {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  let active = null;
  window.HTMLElement.prototype.focus = function () { active = this; };
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => active || document.body });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
const button = (root, text) => [...root.querySelectorAll('button')].find(node => node.textContent.trim() === text);
const MODEL = '9a1c2b3d-4e5f-5a6b-8c7d-0e1f2a3b4c5d';
const CHAT = '6f1d8f62-6a4b-4d0f-9d4e-2f9a3c1b7e10';
const OTHER = '7a2e9f73-7b5c-4e1f-8e5f-3a0b4d2c8f21';
const TURN = '0b8e7c55-3f1a-4a7e-8c2d-5e6f7a8b9c0d';
const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 10, 12);

// The shape GET /api/models/:id returns (lib/model-records.mjs publicModel + deletePreview).
const record = (overrides = {}) => ({
  id: MODEL, name: 'Weekly update writer', purpose: 'Drafts the Friday team update', kind: 'chat', recipeKind: 'general',
  baseModel: { id: 'mlx-community/Qwen3-4B-4bit', revision: 'abcdef1234567', runtime: 'mlx', bytes: 2_300_000_000, shared: true },
  adapters: [{ artifactId: 'adapter:x', bytes: 84_000_000 }], status: 'in-use', createdAt: NOW - 9 * DAY, lastUsedAt: NOW - 8 * DAY,
  chatIds: [CHAT, OTHER], chats: [{ id: CHAT, title: 'Write the weekly update', at: NOW - 8 * DAY }, { id: OTHER, title: 'Shorter version', at: NOW - 9 * DAY }],
  sizeBytes: 84_000_000, sharedBytes: 2_300_000_000, unsaved: true, idle: true,
  deletePreview: {
    keepChats: { freedBytes: 84_000_000, released: [{ artifactId: 'adapter:x' }], kept: [{ name: 'Qwen3-4B-4bit', bytes: 2_300_000_000, reason: 'shared', detail: 'Shared base model, used by other chats or models' }], blockedBy: [] },
    deleteChats: { freedBytes: 2_384_000_000, released: [{ artifactId: 'adapter:x' }, { artifactId: 'model:qwen' }], kept: [], blockedBy: [] },
  },
  ...overrides,
});
function fakeApi(model = record()) {
  const calls = [];
  return {
    calls,
    get: async path => { calls.push(['GET', path]); if (path === '/api/models/' + model.id) return model; throw Error('unexpected ' + path); },
    patch: async (path, body) => { calls.push(['PATCH', path, body]); model = { ...model, ...body, name: body.name?.trim() ?? model.name }; return model; },
    post: async (path, body) => {
      calls.push(['POST', path, body]);
      if (path.endsWith('/save')) return { ...model, status: 'saved', unsaved: false, idle: false };
      if (path.endsWith('/delete')) return { id: model.id, name: model.name, deleted: true, freedBytes: body.deleteChats ? 2_384_000_000 : 84_000_000, kept: [] };
      throw Error('unexpected ' + path);
    },
  };
}

test('formatBytes reads like Finder sizes', () => {
  assert.equal(formatBytes(2_384_000_000), '2.4 GB');
  assert.equal(formatBytes(84_000_000), '84 MB');
  assert.equal(formatBytes(512), '512 bytes');
  assert.equal(formatBytes(undefined), 'Unknown');
});

test('the model page shows its facts and chats, renames, saves and deletes with an inline confirmation', async t => {
  dom(t);
  const api = fakeApi();
  const opened = [], started = [], deleted = [], changed = [];
  const page = modelPage(api, { now: () => NOW, onOpenChat: id => opened.push(id), onNewChat: model => started.push(model.id),
    onDeleted: (result, name) => deleted.push([result.freedBytes, name]), onChanged: model => changed.push(model.status) });
  document.body.append(page.element);
  await page.show(MODEL);
  const root = page.element;
  assert.equal(root.querySelector('#model-page-title').textContent, 'Weekly update writer');
  assert.equal(document.activeElement, root.querySelector('#model-page-title'));
  assert.equal(root.querySelector('.model-page-purpose').textContent, 'Drafts the Friday team update');
  const facts = Object.fromEntries([...root.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]));
  assert.equal(facts.Status, 'In use · not saved yet');
  assert.equal(facts['Base model'], 'Qwen3-4B-4bit · abcdef1 · shared with other models');
  assert.equal(facts['Size on this Mac'], '84 MB · base model 2.3 GB');
  assert.ok(facts['Last used'] && facts['Last used'] !== 'Never');
  assert.deepEqual([...root.querySelectorAll('.model-page-chat')].map(node => node.dataset.chatId), [CHAT, OTHER]);
  root.querySelector('.model-page-chat').click();
  assert.deepEqual(opened, [CHAT]);
  button(root, 'New chat in this model').click();
  assert.deepEqual(started, [MODEL]);

  // Rename: PATCH only the fields that changed.
  button(root, 'Rename').click();
  root.querySelector('#model-name-field').value = '  Friday update  ';
  root.querySelector('.model-rename').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.deepEqual(api.calls.at(-1), ['PATCH', '/api/models/' + MODEL, { name: '  Friday update  ' }]);
  assert.equal(root.querySelector('#model-page-title').textContent, 'Friday update');
  assert.equal(root.querySelector('.model-rename').hidden, true);

  // Save model: status changes, the button goes away.
  button(root, 'Save model').click(); await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/models/' + MODEL + '/save', undefined]);
  assert.equal(button(root, 'Save model').hidden, true);
  assert.match(root.querySelector('.model-page-status').textContent, /is saved/);
  assert.deepEqual(changed.at(-1), 'saved');

  // Delete: inline step, Keep chats by default, the exact space for each option.
  button(root, 'Delete model').click(); await flush();
  const confirm = root.querySelector('.model-delete');
  assert.ok(confirm, 'the confirmation is inside the page');
  assert.equal(button(root, 'Delete model').hidden, true);
  const [keep, drop] = confirm.querySelectorAll('input[type=radio]');
  assert.equal(keep.checked, true, 'Keep chats is the default');
  assert.equal(document.activeElement, keep);
  assert.equal(confirm.querySelector('.model-delete-freed').textContent, 'Frees 84 MB on this Mac');
  assert.match(confirm.querySelector('.model-delete-kept').textContent, /Shared base model/);
  assert.equal(confirm.querySelector('button.danger').textContent, 'Delete and free 84 MB');
  drop.checked = true; keep.checked = false; drop.dispatchEvent(new window.Event('change'));
  assert.equal(confirm.querySelector('.model-delete-freed').textContent, 'Frees 2.4 GB on this Mac');
  assert.equal(confirm.querySelector('.model-delete-kept').hidden, true);
  // Cancel leaves everything as it was.
  button(confirm, 'Cancel').click();
  assert.equal(root.querySelector('.model-delete'), null);
  assert.equal(document.activeElement, button(root, 'Delete model'));
  assert.equal(api.calls.some(call => call[1].endsWith('/delete')), false);
  // Confirm with the default keeps chats.
  button(root, 'Delete model').click(); await flush();
  root.querySelector('.model-delete button.danger').click(); await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/models/' + MODEL + '/delete', { deleteChats: false }]);
  assert.deepEqual(deleted, [[84_000_000, 'Friday update']]);
});

test('a blocked or failing deletion explains itself and can be retried', async t => {
  dom(t);
  const model = record({ chatIds: [], chats: [], deletePreview: {
    keepChats: { freedBytes: 84_000_000, kept: [], blockedBy: ['active-job'] }, deleteChats: { freedBytes: 84_000_000, kept: [], blockedBy: ['active-job'] } } });
  const api = fakeApi(model);
  const step = deleteConfirm(api, model);
  document.body.append(step.element); await flush();
  assert.equal(step.element.querySelector('fieldset').hidden, true, 'no chat choice without chats');
  assert.equal(step.element.querySelector('button.danger').disabled, true);
  assert.match(step.element.querySelector('[role=status]').textContent, /in use by work on this Mac/);
  const failing = { ...fakeApi(record()), post: async () => { throw Object.assign(Error('A job is using this model. Try again when it finishes.'), { status: 409 }); } };
  const retry = deleteConfirm(failing, record());
  document.body.append(retry.element); await flush();
  retry.element.querySelector('button.danger').click(); await flush();
  assert.match(retry.element.querySelector('[role=status]').textContent, /Try again when it finishes/);
  assert.equal(retry.element.querySelector('button.danger').disabled, false, 'the person can try again');
});

test('model records build the Models index and the sidebar list', () => {
  const rows = [{ id: CHAT, title: 'Write the weekly update', at: NOW }, { id: 'loose', title: 'Quick question', at: NOW }];
  const index = indexFromRecords([record(), record({ id: 'b', name: 'Hours by month', kind: 'report', chatIds: [], chats: [], open: { type: 'trend', id: 'hours' } })], rows);
  assert.deepEqual(index.models.map(model => [model.key, model.kindLabel, model.chatCount]), [['model:' + MODEL, 'Model', 1], ['model:b', 'Monthly CSV report', 0]]);
  assert.equal(index.models[0].record.id, MODEL);
  assert.deepEqual(index.models[1].open, { type: 'trend', id: 'hours' });
  assert.equal(index.recent.find(row => row.id === CHAT).modelName, 'Weekly update writer');
  assert.deepEqual(buildModelsIndex({ models: [record()] }, rows).models.map(model => model.key), ['model:' + MODEL], 'state.models wins over derivation');
});

test('Models page cards offer New chat, Save and Delete, show storage and filter to unsaved models', async t => {
  dom(t);
  const api = fakeApi();
  const started = [], deleted = [], changed = [];
  const page = modelsPage({ api, now: () => NOW, onNewChat: model => started.push(model.id), onDeleted: (result, name) => deleted.push(name), onChanged: model => changed.push(model.id) });
  document.body.append(page.element);
  const saved = record({ id: 'c', lastUsedAt: NOW - 9 * DAY, name: 'Reply in my tone', status: 'saved', unsaved: false, idle: false, chatIds: [], chats: [] });
  const tool = record({ id: 'd', lastUsedAt: NOW - 10 * DAY, name: 'Invoice checker', kind: 'tool', chatIds: [], chats: [], open: { type: 'task', id: 'tool-task' } });
  const { models } = indexFromRecords([record(), saved, tool], [{ id: CHAT, title: 'x', at: NOW }]);
  page.update(models, { lifecycle: true, storage: { usedBytes: 4_200_000_000, freeBytes: 120_000_000_000 } });
  const root = page.element;
  assert.equal(root.querySelector('.models-storage').hidden, false);
  assert.equal(root.querySelector('.models-storage-text').textContent, '4.2 GB used by Local Lab · 120 GB free on this Mac');
  assert.equal(root.querySelector('.models-storage-fill').hidden, false);
  // Nothing stored: say so plainly and show no dot in the empty bar.
  page.update([], { lifecycle: true, storage: { usedBytes: 0, freeBytes: 182_000_000_000 } });
  assert.equal(root.querySelector('.models-storage-text').textContent, 'Nothing stored yet · 182 GB free on this Mac');
  assert.equal(root.querySelector('.models-storage-fill').hidden, true);
  assert.equal(root.querySelector('.models-storage-fill').style.width, '0%');
  page.update(models, { lifecycle: true, storage: { usedBytes: 4_200_000_000, freeBytes: 120_000_000_000 } });
  const cards = [...root.querySelectorAll('.model-card')];
  assert.deepEqual(cards.map(card => card.dataset.status), ['in-use', 'saved', 'in-use']);
  assert.deepEqual([...cards[0].querySelectorAll('.model-card-actions button')].map(node => node.textContent), ['New chat', 'Save', 'Delete']);
  assert.deepEqual([...cards[1].querySelectorAll('.model-card-actions button')].map(node => node.textContent), ['New chat', 'Delete']);
  assert.deepEqual([...cards[2].querySelectorAll('.model-card-actions button')].map(node => node.textContent), ['Open tool', 'Save', 'Delete']);
  assert.match(cards[0].querySelector('.model-card-meta').textContent, /84 MB on this Mac/);
  button(cards[0], 'New chat').click();
  assert.deepEqual(started, [MODEL]);
  button(cards[0], 'Save').click(); await flush();
  assert.deepEqual(changed, [MODEL]);
  // Delete confirms inside the card and survives a poll.
  button(cards[1], 'Delete').click(); await flush();
  assert.ok(cards[1].querySelector('.model-delete'));
  page.update(models, { lifecycle: true, storage: { usedBytes: 4_200_000_000, freeBytes: 120_000_000_000 } });
  assert.ok(root.querySelector('[data-model-id="c"] .model-delete'), 'a poll does not close an open delete step');
  root.querySelector('[data-model-id="c"] .model-delete button.danger').click(); await flush();
  assert.deepEqual(deleted, ['Reply in my tone']);
  // Review from the reminder: only unsaved models, with a way back.
  page.setFilter('unsaved');
  assert.deepEqual([...root.querySelectorAll('.model-card')].map(card => card.dataset.modelId), [MODEL, 'd']);
  assert.equal(root.querySelector('.models-filter').hidden, false);
  button(root, 'Show all models').click();
  assert.equal(root.querySelectorAll('.model-card').length, 3);
  // Older companions: no storage bar, cards open as before.
  page.update(buildModelsIndex({ tasks: [{ id: 't', kind: 'tool', toolResult: { title: 'Old tool' }, createdAt: NOW }] }, []).models, {});
  assert.equal(root.querySelector('.models-storage').hidden, true);
  assert.deepEqual([...root.querySelectorAll('.model-card-actions button')].map(node => node.textContent), ['Open tool']);
});

test('the Mac popover reminds about unsaved models and Review never deletes', t => {
  const { document } = dom(t);
  const parts = { chip: document.createElement('button'), badge: document.createElement('span'), jobs: document.createElement('span'), popover: document.createElement('div') };
  parts.popover.hidden = true;
  document.body.append(...Object.values(parts));
  let opened = 0, reviewed = 0;
  const mac = macStatus({ ...parts, onConnect() {}, onActivity() {}, onSettings() {}, onOpen: () => opened++, onReview: () => reviewed++ });
  mac.update({ connected: true, machine: 'Apple M4', state: {} });
  const reminder = parts.popover.querySelector('.mac-reminder');
  assert.equal(reminder.hidden, true);
  mac.setReminder({ count: 2, bytes: '4.2 GB' });
  assert.equal(reminder.hidden, false);
  assert.equal(reminder.textContent, '2 unsaved models are using 4.2 GB: Review');
  mac.setReminder({ count: 1, bytes: '84 MB' });
  assert.match(reminder.textContent, /^1 unsaved model is using 84 MB/);
  parts.chip.click();
  assert.equal(opened, 1, 'opening the popover refreshes the list');
  button(parts.popover, 'Review').click();
  assert.equal(reviewed, 1);
  assert.equal(parts.popover.hidden, true);
  mac.setReminder(null);
  assert.equal(reminder.hidden, true);
  mac.setReminder({ count: 1, bytes: '84 MB' });
  mac.update({ connected: false });
  assert.equal(reminder.hidden, true, 'nothing to review while disconnected');
});

test('New chat in a model sends its id, and the chat pill and ••• menu name the model', async t => {
  const { window } = dom(t);
  const posts = [];
  const api = {
    get: async path => path.startsWith('/api/conversations/setup') ? { runtimeReady: true, modelCached: true } : { tasks: [], jobs: [] },
    post: async (url, body) => {
      posts.push({ url, body });
      if (url === '/api/conversations/plan') return { modelCached: true, runtimeReady: true };
      if (url === '/api/models') return record({ id: 'e5d4c3b2-a1f0-5e9d-8c7b-6a5f4e3d2c1b', name: 'Write the weekly update', chatIds: [body.chatId], purpose: '' });
      return { jobId: 'job-' + posts.length };
    },
  };
  let changed = 0;
  const opened = [];
  const chat = conversationWorkspace(api, { canChat: () => true, canPlanTasks: () => true, onModelsChanged: () => changed++, onOpenModel: model => opened.push(model.id) });
  document.body.append(chat.element);
  const root = chat.element;
  chat.observe({ tasks: [], jobs: [], models: [record()] });
  chat.newChat({ model: record() });
  const choice = root.querySelector('.chat-model-choice');
  assert.equal(choice.hidden, false);
  assert.equal(choice.textContent, 'New chat in Weekly update writer');
  const prompt = root.querySelector('[aria-label="Your question"]');
  assert.equal(prompt.placeholder, 'Message Weekly update writer');
  prompt.value = 'Draft this week'; prompt.dispatchEvent(new window.Event('input'));
  root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  const turn = posts.find(post => post.url.endsWith('/turns'));
  assert.ok(turn, 'the first message was sent');
  const plan = posts.find(post => post.url === '/api/conversations/plan');
  assert.equal(plan.body.modelId, MODEL);
  assert.equal(turn.body.modelId, MODEL);
  assert.equal(turn.body.kind, 'general');

  // An open chat in the model: the pill names it and ••• opens it.
  const task = { id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Write the weekly update', modelId: MODEL,
    model: { id: 'mlx-community/Qwen3-4B-4bit', runtime: 'mlx', revision: 'fixture' }, prepared: { selected: 'base' },
    turns: [{ id: TURN, request: 'Write the weekly update', answer: { kind: 'text', text: 'Done.' } }] };
  chat.observe({ tasks: [task], jobs: [], models: [record()] });
  chat.open(task);
  assert.match(root.querySelector('.model-pill-text').textContent, /^Weekly update writer · On this Mac/);
  const item = [...root.querySelectorAll('.chat-menu [role=menuitem]')].find(node => node.textContent === 'Open Weekly update writer');
  assert.ok(item && !item.hidden);
  item.click();
  assert.deepEqual(opened, [MODEL]);

  for (const unsupported of [{ model: { id: 'No model selected', runtime: 'none' } }, { recipeKind: 'research' }]) {
    const plain = { ...task, id: OTHER, modelId: undefined, ...unsupported };
    chat.observe({ tasks: [plain], jobs: [], models: [] });
    chat.open(plain);
    assert.equal(root.querySelector('.chat-menu-item[role=menuitem]:last-child').hidden, true);
  }
  // A chat outside any model: Make a model for this.
  const loose = { ...task, id: OTHER, modelId: undefined };
  chat.observe({ tasks: [loose], jobs: [], models: [] });
  chat.open(loose);
  const make = [...root.querySelectorAll('.chat-menu [role=menuitem]')].find(node => node.textContent === 'Make a model for this');
  assert.ok(make && !make.hidden);
  make.click(); await flush();
  assert.deepEqual(posts.at(-1), { url: '/api/models', body: { chatId: OTHER } });
  assert.equal(changed, 1);
  assert.match(root.querySelector('.chat-notice').textContent, /is now a model/);
  assert.equal(make.textContent, 'Open Write the weekly update', 'the chat now belongs to its model');
  // A new chat with no model sends no modelId.
  chat.newChat();
  assert.equal(root.querySelector('.chat-model-choice').hidden, true);
});

test('an interrupted delete reads Finishing delete… and only offers Resume, which finishes with the journal’s choice', async t => {
  dom(t);
  // GET /api/models/:id for a deleting model: deletePreview is the resumed plan
  // (keepChats always; deleteChats only when the journal chose to delete chats).
  const deleting = record({ status: 'deleting', deletion: { pending: true, deleteChats: false, chatsDone: 0, chatCount: 2 },
    deletePreview: { keepChats: { freedBytes: 84_000_000, released: [{ artifactId: 'adapter:x' }], kept: [], blockedBy: [] } } });
  const api = fakeApi(deleting);
  const deleted = [];
  const page = modelsPage({ api, now: () => NOW, onDeleted: (result, name) => deleted.push(name) });
  document.body.append(page.element);
  page.update(indexFromRecords([deleting], []).models, { lifecycle: true });
  const card = page.element.querySelector('.model-card');
  assert.equal(card.dataset.status, 'deleting');
  assert.equal(card.querySelector('.model-card-kind').textContent, 'Finishing delete…');
  assert.deepEqual([...card.querySelectorAll('.model-card-actions button')].map(node => node.textContent), ['Resume']);
  assert.equal(card.querySelector('.model-card-actions button').getAttribute('aria-label'), 'Resume deleting Weekly update writer');
  button(card, 'Resume').click(); await flush();
  const step = card.querySelector('.model-delete');
  assert.equal(step.dataset.resume, 'true');
  assert.equal(step.querySelector('.model-delete-title').textContent, 'Finish deleting Weekly update writer?');
  assert.equal([...step.querySelectorAll('fieldset label')].filter(label => !label.hidden).length, 1, 'a keep-chats journal cannot widen to deleting chats');
  assert.equal(step.querySelector('button.danger').textContent, 'Finish and free 84 MB');
  assert.equal(step.querySelector('.model-delete-base'), null, 'no base model note when the plan kept the base model');
  assert.ok(api.calls.some(([method, path]) => method === 'GET' && path === '/api/models/' + MODEL), 'the plan is read fresh');
  step.querySelector('button.danger').click(); await flush();
  assert.deepEqual(api.calls.find(([method, path]) => method === 'POST' && path.endsWith('/delete')), ['POST', '/api/models/' + MODEL + '/delete', { deleteChats: false }]);
  assert.deepEqual(deleted, ['Weekly update writer']);
  // The model page: a banner and Resume delete instead of the usual actions.
  const view = modelPage(fakeApi(deleting), {});
  document.body.append(view.element);
  await view.show(MODEL); await flush();
  assert.equal(view.element.querySelector('.model-page-deleting').hidden, false);
  assert.equal(button(view.element, 'Resume delete').hidden, false);
  assert.equal(button(view.element, 'Delete model').hidden, true);
  assert.equal(button(view.element, 'New chat in this model').hidden, true);
});

test('a resumed delete that planned to free the base model says it may download again', async t => {
  dom(t);
  const deleting = record({ status: 'deleting', deletion: { pending: true, deleteChats: false, chatsDone: 0, chatCount: 1, baseMayBeFreed: true },
    deletePreview: { keepChats: { freedBytes: 0, released: [], kept: [], blockedBy: [] } } });
  const step = deleteConfirm(fakeApi(deleting), deleting);
  document.body.append(step.element);
  await flush();
  assert.match(step.element.querySelector('.model-delete-base').textContent, /base model may already be freed.*download again/);
});

test('Models lists Other saved work, and a model with no files reads plainly', t => {
  dom(t);
  const opened = [];
  const page = modelsPage({ api: fakeApi(), now: () => NOW, onOpenWork: item => opened.push(item.id) });
  document.body.append(page.element);
  const empty = record({ id: 'e', name: 'Fresh profile', sizeBytes: 0, chatIds: [], chats: [] });
  page.update(indexFromRecords([empty], []).models, { lifecycle: true,
    work: [{ id: 'trend-1', title: 'Hours by month', detail: 'Monthly report · Ready', kind: 'Monthly report', icon: 'trend' },
      { id: 'dash', title: '<b>Sales</b>', detail: 'Dashboard · Ready', kind: 'Dashboard', icon: 'dashboard' }] });
  const root = page.element;
  assert.match(root.querySelector('.model-card-meta').textContent, /No files on this Mac yet/);
  const work = root.querySelector('.other-work');
  assert.equal(work.hidden, false);
  assert.equal(work.querySelector('h2').textContent, 'Other saved work');
  const rows = [...root.querySelectorAll('#other-work-list .other-work-row')];
  assert.deepEqual(rows.map(row => row.querySelector('h3').textContent), ['Hours by month', '<b>Sales</b>'], 'titles are text');
  assert.equal(rows[1].querySelector('b'), null);
  const open = button(rows[0], 'Hours by month');
  assert.equal(open.getAttribute('aria-label'), 'Open Hours by month');
  open.click();
  assert.deepEqual(opened, ['trend-1']);
  page.setFilter('unsaved');
  assert.equal(work.hidden, true, 'the unsaved review lists models only');
  page.update(indexFromRecords([empty], []).models, { lifecycle: true, work: [] });
  assert.equal(work.hidden, true);
});

test('a saved report’s page offers Run on a new file and shows the run inline', async t => {
  dom(t);
  const report = record({ kind: 'report', recipeKind: null, chatIds: [], chats: [], open: { type: 'trend', id: 'hours' }, status: 'saved', unsaved: false });
  const runs = [];
  const view = modelPage(fakeApi(report), { onOpenTool: model => runs.push(model.open.id) });
  document.body.append(view.element);
  await view.show(MODEL); await flush();
  const run = button(view.element, 'Run on a new file');
  assert.equal(run.hidden, false);
  run.click();
  assert.deepEqual(runs, ['hours']);
  const engine = Object.assign(document.createElement('section'), { className: 'trend-workspace' });
  view.showRun(engine);
  assert.equal(view.element.querySelector('.model-page-run > .trend-workspace'), engine, 'the run sits on the model page');
  await view.show(MODEL);
  assert.equal(view.element.querySelector('.model-page-run').childElementCount, 0, 'reopening the page clears an old run');
});

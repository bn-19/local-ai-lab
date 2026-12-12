// Redesign phase 5 in the web workspace: pins and the context panel, the
// "Memory updated" chip, Settings › Personalisation, the per-model About you
// switch, model suggestions and personalised starters.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { conversationWorkspace } from '../src/conversation.js';
import { chatContextPanel } from '../src/chat-context.js';
import { modelPage } from '../src/model-page.js';
import { personalisationPanel, olderChatsPanel, memoryChip, modelSuggestion, suggestionCard, personalStarters } from '../src/memory.js';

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
const CHAT = '6f1d8f62-6a4b-4d0f-9d4e-2f9a3c1b7e10';
const TURN = '0b8e7c55-3f1a-4a7e-8c2d-5e6f7a8b9c0d';
const TURN2 = '1c9f8d66-4a2b-4b8f-9d3e-6f7a8b9c0d1e';
const MODEL = '9a1c2b3d-4e5f-5a6b-8c7d-0e1f2a3b4c5d';
const PIN = '2d0a9e77-5b3c-4c9a-8e4f-7a8b9c0d1e2f';
const MEMORY = '3e1b0f88-6c4d-4dab-9f5a-8b9c0d1e2f3a';
const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 10, 12);

function recorder(responses = {}) {
  const calls = [];
  const answer = (method, path, body) => {
    calls.push([method, path, body]);
    const found = responses[method + ' ' + path];
    if (found instanceof Error) throw found;
    return typeof found === 'function' ? found(body) : found ?? {};
  };
  return { calls, get: async path => answer('GET', path), post: async (path, body) => answer('POST', path, body),
    patch: async (path, body) => answer('PATCH', path, body), delete: async (path, body) => answer('DELETE', path, body) };
}
const chatTask = (overrides = {}) => ({
  id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Plan the offsite', model: { id: 'qwen3:4b', runtime: 'ollama' },
  prepared: {}, taskPlan: { key: 'k' }, status: 'ready',
  turns: [
    { id: TURN, request: 'Our budget is 5,000 EUR.', answer: { kind: 'text', text: 'Noted: the budget is 5,000 EUR.' } },
    { id: TURN2, request: 'Draft the agenda.', memoryUpdated: [{ id: MEMORY, text: 'Works in Lisbon' }],
      answer: { kind: 'text', text: 'Agenda: ' + 'x'.repeat(600), contextWindow: { used: 1, total: 6, summaries: ['s1'] } } },
  ],
  pins: [{ id: PIN, text: 'Venue is Porto', source: 'user', createdAt: 1 }],
  summaries: [{ id: 's1', from: 1, to: 8, fromTurnId: TURN, toTurnId: TURN2, text: 'Chose Porto in March.' }],
  ...overrides,
});
function workspace(api, options = {}) {
  const chat = conversationWorkspace(api, { canChat: () => true, canPlanTasks: () => true, canPin: () => true, onViewMemory: () => {}, ...options });
  document.body.append(chat.element);
  return chat;
}

test('Pin on a message pins it to the chat; long replies ask for a selection; no pins without the companion feature', async t => {
  dom(t);
  const api = recorder({ ['POST /api/conversations/' + CHAT + '/pins']: body => ({ pin: { id: PIN, ...body }, pins: [{ id: PIN, text: body.text, source: { turnId: body.turnId, role: body.role } }] }) });
  const chat = workspace(api);
  chat.open(chatTask({ pins: undefined }));
  const pins = [...chat.element.querySelectorAll('.chat-pin')];
  assert.equal(pins.length, 4, 'each message and each reply');
  assert.equal(pins[0].getAttribute('aria-label'), 'Pin your message to this chat');
  pins[0].click(); await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/conversations/' + CHAT + '/pins', { text: 'Our budget is 5,000 EUR.', turnId: TURN, role: 'user' }]);
  assert.match(pins[0].parentElement.textContent, /Pinned to this chat/);
  pins[1].click(); await flush();
  assert.deepEqual(api.calls.at(-1)[2], { text: 'Noted: the budget is 5,000 EUR.', turnId: TURN, role: 'assistant' });
  const before = api.calls.length;
  pins[3].click(); await flush();
  assert.equal(api.calls.length, before, 'a reply over 500 characters is not pinned whole');
  assert.match(pins[3].closest('.chat-actions').textContent, /Select a shorter part/);
  // The context panel lists the new pin.
  assert.ok([...chat.element.querySelectorAll('.context-pin p')].some(node => node.textContent === 'Noted: the budget is 5,000 EUR.'));

  const without = conversationWorkspace(recorder(), { canChat: () => true, canPin: () => false });
  without.open(chatTask());
  assert.equal(without.element.querySelectorAll('.chat-pin').length, 0);
  assert.equal(without.element.querySelector('.chat-context-panel').hidden, true);
  assert.equal(without.element.querySelector('.chat-context-open'), null);
});

test('the context panel lists pins, summaries and recalled passages; Remove and typed facts go through the actor', async t => {
  dom(t);
  const api = recorder({
    ['DELETE /api/conversations/' + CHAT + '/pins/' + PIN]: { pin: null, pins: [] },
    ['POST /api/conversations/' + CHAT + '/pins']: body => ({ pin: { id: 'n', ...body }, pins: [{ id: 'n', text: body.text, source: 'user' }] }),
  });
  const chat = workspace(api);
  chat.open(chatTask({ turns: [chatTask().turns[0], { ...chatTask().turns[1], answer: { ...chatTask().turns[1].answer,
    contextWindow: { used: 1, total: 6, sources: [{ turnId: TURN, request: [4, 6], response: [7, 3] }] } } }] }));
  const panel = chat.element.querySelector('.chat-context-panel');
  assert.equal(panel.hidden, false);
  assert.equal(panel.querySelector('h3').textContent, 'Context');
  assert.deepEqual([...panel.querySelectorAll('h4')].map(node => node.textContent), ['Pinned', 'Earlier in this chat', 'Recalled passages']);
  assert.equal(panel.querySelector('.context-pin p').textContent, 'Venue is Porto');
  assert.match(panel.querySelector('.context-summaries').textContent, /Messages 1–8.*Chose Porto in March\./);
  assert.deepEqual([...panel.querySelectorAll('.context-excerpt')].map(node => node.textContent), ['…budget…', 'the…']);
  // "Using earlier parts of this chat" opens the drawer at the panel.
  const note = chat.element.querySelector('.chat-context-open');
  assert.equal(note.textContent, 'Using earlier parts of this chat');
  note.click();
  assert.equal(chat.element.querySelector('.chat-drawer').hidden, false);
  assert.equal(document.activeElement, panel.querySelector('h3'));
  button(panel, 'Remove').click(); await flush();
  assert.deepEqual(api.calls.at(-1), ['DELETE', '/api/conversations/' + CHAT + '/pins/' + PIN, undefined]);
  assert.equal(panel.querySelectorAll('.context-pin').length, 0);
  assert.equal(document.activeElement, panel.querySelector('input'), 'focus moves to the fact field when no pin is left');
  const field = panel.querySelector('input');
  field.value = 'Dates are 4–6 June';
  button(panel, 'Pin').click(); await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/conversations/' + CHAT + '/pins', { text: 'Dates are 4–6 June' }]);
  assert.equal(panel.querySelector('.context-pin p').textContent, 'Dates are 4–6 June');
  assert.equal(field.value, '');
  // Chat text is data: markup in a pin renders as text.
  chat.open(chatTask({ id: '7a2e9f73-7b5c-4e1f-8e5f-3a0b4d2c8f21', pins: [{ id: PIN, text: '<img src=x onerror=alert(1)>', source: 'user' }] }));
  assert.equal(panel.querySelector('img'), null);
  assert.equal(panel.querySelector('.context-pin p').textContent, '<img src=x onerror=alert(1)>');
});

test('Memory updated chip: View opens About you at the item, Undo forgets it', async t => {
  dom(t);
  const viewed = [];
  const api = recorder();
  const chat = workspace(api, { onViewMemory: id => viewed.push(id) });
  chat.open(chatTask());
  const chip = chat.element.querySelector('.memory-chip');
  assert.match(chip.textContent, /Memory updated.*Works in Lisbon/);
  button(chip, 'View').click();
  assert.deepEqual(viewed, [MEMORY]);
  button(chip, 'Undo').click(); await flush();
  assert.deepEqual(api.calls.at(-1), ['DELETE', '/api/memory/' + MEMORY, undefined]);
  assert.match(chip.textContent, /Removed from memory/);
  assert.equal(button(chip, 'Undo').hidden, true);
  assert.equal(memoryChip(api, []), null);
});

test('Forgot chip: shows what was forgotten, Undo restores it and refreshes About you', async t => {
  dom(t);
  let changed = 0;
  const api = recorder({ 'POST /api/memory/restore': { restored: [{ id: MEMORY, text: 'Works in Lisbon' }] } });
  const chat = workspace(api, { onMemoryChanged: () => changed++ });
  chat.open(chatTask({ turns: [chatTask().turns[0], { ...chatTask().turns[1], memoryUpdated: undefined, memoryForgotten: [{ id: MEMORY, text: 'Works in Lisbon' }] }] }));
  const chip = chat.element.querySelector('.memory-chip-forgot');
  assert.match(chip.textContent, /Forgot.*Works in Lisbon/);
  button(chip, 'Undo').click(); await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/memory/restore', { ids: [MEMORY] }]);
  assert.match(chip.textContent, /Kept in memory/);
  assert.equal(changed, 1, 'About you is refreshed after Undo');
  // Undo on "Memory updated" refreshes it too.
  chat.open(chatTask({ id: '7a2e9f73-7b5c-4e1f-8e5f-3a0b4d2c8f22' }));
  button(chat.element.querySelector('.memory-chip'), 'Undo').click(); await flush();
  assert.equal(changed, 2);
});

test('the context panel follows the companion: pins removed in another window do not come back', async t => {
  dom(t);
  const api = recorder({ ['POST /api/conversations/' + CHAT + '/pins']: body => ({ pin: { id: 'n', ...body }, pins: [{ id: PIN, text: 'Venue is Porto' }, { id: 'n', text: body.text, source: 'user' }] }) });
  const panel = chatContextPanel(api);
  document.body.append(panel.element);
  panel.update(chatTask());
  assert.equal(panel.element.querySelectorAll('.context-pin').length, 1);
  // Removed elsewhere: the next snapshot has no pins, and this window shows none.
  panel.update(chatTask({ pins: undefined }));
  assert.equal(panel.element.querySelectorAll('.context-pin').length, 0);
  // A pin added here stays while the snapshot catches up, then the companion wins.
  panel.update(chatTask());
  panel.element.querySelector('input').value = 'Dates are 4–6 June';
  button(panel.element, 'Pin').click(); await flush();
  panel.update(chatTask());
  assert.equal(panel.element.querySelectorAll('.context-pin').length, 2, 'a just-added pin is not lost to a stale snapshot');
  panel.update(chatTask(), { now: Date.now() + 60000 });
  assert.equal(panel.element.querySelectorAll('.context-pin').length, 1, 'later, the companion’s record wins');
});

test('Settings › Personalisation: list, add, edit, delete, Delete all with inline confirm and the two switches', async t => {
  dom(t);
  let items = [
    { id: 'a1', text: 'Prefers metric units', source: 'user', scope: 'global', createdAt: 1, updatedAt: 1 },
    { id: 'b2', text: '<b>Works in Lisbon</b>', source: { chatId: CHAT, turnId: TURN }, scope: 'global', createdAt: 2, updatedAt: 2 },
  ];
  const settings = { useAcrossModels: true, learnFromUse: true };
  const api = recorder({
    'GET /api/memory': () => ({ items, settings }),
    'POST /api/memory': body => { items = [...items, { id: 'c3', text: body.text, source: 'user', scope: 'global' }]; return { item: items.at(-1), added: true }; },
    'PATCH /api/memory/a1': body => { items = items.map(item => item.id === 'a1' ? { ...item, text: body.text } : item); return { item: items[0] }; },
    'DELETE /api/memory/b2': () => { items = items.filter(item => item.id !== 'b2'); return { deleted: true }; },
    'DELETE /api/memory': () => { items = []; return { deleted: true }; },
    'PATCH /api/memory/settings': body => ({ settings: Object.assign(settings, body) }),
  });
  let on = false;
  const panel = personalisationPanel(api, { available: () => on });
  document.body.append(panel.element);
  await panel.load();
  assert.equal(panel.element.querySelector('.memory-body').hidden, true);
  assert.match(panel.element.textContent, /Connect your Mac/);
  on = true; await panel.load();
  const texts = () => [...panel.element.querySelectorAll('.memory-text')].map(node => node.textContent);
  assert.deepEqual(texts(), ['<b>Works in Lisbon</b>', 'Prefers metric units'], 'newest first, markup as text');
  assert.equal(panel.element.querySelector('.memory-list b'), null);
  assert.match(panel.element.querySelector('[data-memory-id="b2"]').textContent, /From a chat/);
  // Add
  const field = panel.element.querySelector('.memory-add input');
  field.value = 'Writes in British English';
  panel.element.querySelector('.memory-add').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.deepEqual(api.calls.find(call => call[0] === 'POST'), ['POST', '/api/memory', { text: 'Writes in British English' }]);
  assert.equal(texts()[0], 'Writes in British English');
  // Edit
  button(panel.element.querySelector('[data-memory-id="a1"]'), 'Edit').click();
  const editor = panel.element.querySelector('.memory-edit');
  editor.querySelector('input').value = 'Prefers metric units and 24-hour time';
  editor.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.deepEqual(api.calls.find(call => call[0] === 'PATCH'), ['PATCH', '/api/memory/a1', { text: 'Prefers metric units and 24-hour time' }]);
  assert.ok(texts().includes('Prefers metric units and 24-hour time'));
  assert.equal(document.activeElement, panel.element.querySelector('[data-memory-id="a1"]'));
  // Delete one
  button(panel.element.querySelector('[data-memory-id="b2"]'), 'Delete').click(); await flush();
  assert.ok(!texts().includes('<b>Works in Lisbon</b>'));
  // Switches
  const [across, learn] = panel.element.querySelectorAll('input[role=switch]');
  assert.equal(across.checked, true);
  learn.checked = false; learn.dispatchEvent(new window.Event('change')); await flush();
  assert.deepEqual(api.calls.filter(call => call[1] === '/api/memory/settings').at(-1), ['PATCH', '/api/memory/settings', { learnFromUse: false }]);
  assert.equal(learn.checked, false);
  // Delete all: an inline confirm, Cancel keeps everything.
  button(panel.element, 'Delete all').click();
  const confirm = panel.element.querySelector('.memory-confirm');
  assert.equal(confirm.hidden, false);
  assert.match(confirm.textContent, /Delete all 2 notes\?/);
  button(confirm, 'Cancel').click();
  assert.equal(confirm.hidden, true);
  assert.equal(api.calls.some(call => call[0] === 'DELETE' && call[1] === '/api/memory'), false);
  button(panel.element.querySelector('.memory-clear'), 'Delete all').click();
  button(confirm, 'Delete all').click(); await flush();
  assert.deepEqual(api.calls.find(call => call[0] === 'DELETE' && call[1] === '/api/memory'), ['DELETE', '/api/memory', { confirm: true }]);
  assert.deepEqual(texts(), []);
  assert.equal(panel.element.querySelector('.memory-empty').hidden, false);
  // focusItem for View
  items = [{ id: MEMORY, text: 'Works in Lisbon', source: 'user', scope: 'global' }];
  await panel.load();
  assert.equal(panel.focusItem(MEMORY), true);
  assert.equal(document.activeElement.dataset.memoryId, MEMORY);
  assert.equal(panel.focusItem('missing'), false);
});

test('the model page switches About you for that model and links its writing style', async t => {
  dom(t);
  const model = { id: MODEL, name: 'Weekly update writer', kind: 'chat', chatSetupSupported: true, status: 'saved', chatIds: [CHAT], chats: [{ id: CHAT, title: 'Weekly update', at: NOW }] };
  let settings = { modelsWithoutAboutYou: [] };
  const opened = [];
  const api = recorder({ ['GET /api/models/' + MODEL]: model, 'PATCH /api/memory/settings': body => {
    settings = { modelsWithoutAboutYou: body.useAboutYou ? [] : [MODEL] }; return { settings };
  } });
  const page = modelPage(api, { memorySettings: () => settings, onWritingStyle: value => opened.push(value.id), now: () => NOW });
  document.body.append(page.element);
  await page.show(MODEL);
  const section = page.element.querySelector('.model-page-personal');
  assert.equal(section.hidden, false);
  const toggle = section.querySelector('input[role=switch]');
  assert.equal(toggle.checked, true);
  toggle.checked = false; toggle.dispatchEvent(new window.Event('change')); await flush();
  assert.deepEqual(api.calls.at(-1), ['PATCH', '/api/memory/settings', { modelId: MODEL, useAboutYou: false }]);
  assert.match(page.element.querySelector('.model-page-status').textContent, /no longer uses About you/);
  assert.equal(toggle.checked, false);
  button(section, 'Writing style').click();
  assert.deepEqual(opened, [MODEL]);
  const without = modelPage(api, { memorySettings: () => null, now: () => NOW });
  await without.show(MODEL);
  assert.equal(without.element.querySelector('.model-page-personal').hidden, true, 'hidden without the memory feature');
});

test('model suggestions: three similar quick chats in 14 days, not private, not dismissed, learning on', async t => {
  dom(t);
  const chat = (id, request, extra = {}) => ({ id, kind: 'conversation', recipeKind: 'general', request,
    model: { id: 'fixture', runtime: 'mlx', revision: 'r1' }, createdAt: NOW - DAY, turns: [{ id: 't' }], ...extra });
  const tasks = [chat('a', 'Reply to this email from Ana'), chat('b', 'Draft a reply to the email from the landlord'),
    chat('c', 'Write an email reply to the supplier', { createdAt: NOW - 2 * DAY }), chat('d', 'Fix my code please')];
  const state = { tasks, models: [], memory: { items: [], settings: { learnFromUse: true, dismissedSuggestions: [] } } };
  assert.deepEqual(modelSuggestion(state, NOW), { key: 'suggest:email-replies', label: 'email replies', count: 3, chatId: 'a' });
  assert.equal(modelSuggestion({ ...state, tasks: [...tasks.slice(0, 2), { ...tasks[2], useModelMemory: false }] }, NOW), null, 'private chats do not count');
  assert.equal(modelSuggestion({ ...state, tasks: [...tasks.slice(0, 2), { ...tasks[2], createdAt: NOW - 15 * DAY }] }, NOW), null, 'older than 14 days');
  assert.equal(modelSuggestion({ ...state, memory: { settings: { learnFromUse: false } } }, NOW), null);
  assert.equal(modelSuggestion({ ...state, memory: { settings: { dismissedSuggestions: ['suggest:email-replies'] } } }, NOW), null);
  assert.equal(modelSuggestion({ ...state, models: [{ id: 'm', kind: 'tool', chatIds: ['a'] }] }, NOW), null, 'a chat already in a model is not a quick chat');
  assert.equal(modelSuggestion({ tasks, models: [] }, NOW), null, 'no suggestion from a companion without memory');
  // The card: Make a model posts the most recent chat; Not now dismisses.
  const api = recorder({ 'POST /api/models': { id: MODEL, name: 'Email replies' } });
  const made = [];
  const card = suggestionCard(api, modelSuggestion(state, NOW), { onMade: value => made.push(value) });
  document.body.append(card);
  assert.equal(card.querySelector('p').textContent, 'You’ve asked for email replies 3 times. Make a model for this?');
  button(card, 'Make a model').click(); await flush();
  assert.deepEqual(api.calls.slice(0, 2), [['POST', '/api/models', { chatId: 'a' }], ['POST', '/api/memory/suggestions/dismiss', { key: 'suggest:email-replies' }]]);
  assert.equal(made[0].id, MODEL);
  assert.equal(card.isConnected, false);
  const other = suggestionCard(api, modelSuggestion(state, NOW));
  document.body.append(other);
  other.querySelector('[aria-label="Not now"]').click(); await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/memory/suggestions/dismiss', { key: 'suggest:email-replies' }]);
  assert.equal(other.isConnected, false);
});

test('personalised starters come first on the landing and start a chat in that model', async t => {
  dom(t);
  const models = [{ id: 'x', name: 'Old helper', kind: 'chat', chatSetupSupported: true, lastUsedAt: 1 },
    { id: MODEL, name: 'Weekly update writer', kind: 'chat', chatSetupSupported: true, lastUsedAt: 5 },
    { id: 'unsupported', name: 'Unbindable chat', kind: 'chat', chatSetupSupported: false, lastUsedAt: 9 },
    { id: 'r', name: 'Hours report', kind: 'report', lastUsedAt: 9 }];
  assert.deepEqual(personalStarters({ models }).map(item => item.label), ['Continue with Weekly update writer', 'Continue with Old helper']);
  const chat = workspace(recorder(), { personalStarters: () => personalStarters({ models }) });
  const starters = chat.element.querySelector('.chat-starters');
  const first = starters.querySelector('button');
  assert.equal(first.textContent, 'Continue with Weekly update writer');
  assert.ok(starters.querySelectorAll('button:not([hidden])').length <= 6);
  first.click();
  assert.equal(chat.chosenModel().id, MODEL);
  assert.equal(chat.element.querySelector('[aria-label="Your question"]').placeholder, 'Message Weekly update writer');
});

test('Older chats confirms the exact visible preview and clears it on workspace change', async t => {
  dom(t);
  const snapshot = (token, chats) => ({ settings: { compactOlderChats: true, keepChatsDays: 30 },
    preview: { token, days: 30, chats, examples: chats }, chats: [], examples: [] });
  let next = snapshot('first', 1), onWorkspaceChange;
  const api = recorder({
    'GET /api/memory/archive': () => next,
    'POST /api/memory/archive/compact': () => { throw Error('The compaction preview changed. Review the updated preview and confirm again.'); },
  });
  api.workspaceGeneration = 1;
  api.onWorkspaceChange = listener => { onWorkspaceChange = listener; };
  const panel = olderChatsPanel(api);
  document.body.append(panel.element);
  await panel.load();
  button(panel.element, 'Compact now').click();
  const confirm = panel.element.querySelector('[aria-label="Confirm compacting older chats"]');
  assert.match(confirm.textContent, /1 chat.*original chat is deleted.*Existing adapters are unchanged/);
  assert.equal(document.activeElement, button(confirm, 'Cancel'));
  next = snapshot('second', 2);
  await panel.load();
  button(confirm, 'Compact').click();
  await flush();
  assert.deepEqual(api.calls.at(-1), ['POST', '/api/memory/archive/compact', { previewToken: 'first' }]);
  assert.match(panel.element.querySelector('[role="status"]').textContent, /preview changed/);

  button(panel.element, 'Compact now').click();
  let late;
  next = new Promise(resolve => { late = resolve; });
  const pendingLoad = panel.load();
  api.workspaceGeneration++;
  onWorkspaceChange();
  late(snapshot('older-workspace', 3));
  await pendingLoad;
  assert.equal(confirm.hidden, true);
  assert.equal(panel.current().preview.token, undefined);
  const count = api.calls.length;
  button(confirm, 'Compact').click();
  await flush();
  assert.equal(api.calls.length, count);
});

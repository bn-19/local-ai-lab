import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseHTML} from 'linkedom';
import {sidebarLayout, SIDEBAR_KEY, chatSidebar} from '../src/sidebar.js';
import {settingsDialog, applyAppearance, readAppearance, saveAppearance, APPEARANCE_KEY} from '../src/settings.js';
import {macStatus} from '../src/mac-status.js';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
// LinkeDOM has no focus tracking or KeyboardEvent; model both minimally.
function dom(t) {
  const {document, window} = parseHTML(html);
  Object.assign(globalThis, {document, window, Node: window.Node});
  let active = null;
  window.HTMLElement.prototype.focus = function () { active = this; };
  Object.defineProperty(document, 'activeElement', {configurable: true, get: () => active || document.body});
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return {document, window};
}
const key = (target, name, extra = {}) => {
  const event = new window.Event('keydown', {bubbles: true, cancelable: true});
  Object.assign(event, {key: name, ...extra});
  target.dispatchEvent(event);
  return event;
};
const memoryStorage = () => { const map = new Map(); return {map, getItem: k => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k)}; };

test('desktop sidebar collapses with aria-expanded and remembers the choice', t => {
  const {document} = dom(t);
  const storage = memoryStorage();
  const parts = {shell: document.querySelector('.shell'), sidebar: document.getElementById('sidebar'), toggle: document.getElementById('sidebar-toggle'), backdrop: document.getElementById('sidebar-backdrop'), storage};
  const layout = sidebarLayout({...parts, media: {matches: false}});
  assert.equal(parts.shell.dataset.sidebar, 'open');
  assert.equal(parts.toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(parts.toggle.getAttribute('aria-controls'), 'sidebar');
  parts.toggle.click();
  assert.equal(parts.shell.dataset.sidebar, 'closed');
  assert.equal(parts.toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(parts.toggle.getAttribute('aria-label'), 'Open sidebar');
  assert.ok(parts.sidebar.hasAttribute('inert'), 'a collapsed sidebar is out of the tab order');
  assert.equal(parts.backdrop.hidden, true, 'no backdrop on desktop');
  assert.equal(storage.map.get(SIDEBAR_KEY), 'collapsed');
  const again = sidebarLayout({...parts, media: {matches: false}});
  assert.equal(again.isOpen(), false, 'collapsed state survives a reload');
  parts.toggle.click();
  assert.equal(storage.map.get(SIDEBAR_KEY), 'expanded');
  assert.equal(parts.sidebar.hasAttribute('inert'), false);
  layout.closeOverlay();
  assert.equal(parts.shell.dataset.sidebar, 'open', 'navigation never collapses the desktop sidebar');
});

test('narrow windows use a slide-over with a backdrop that Escape, the backdrop and navigation dismiss', t => {
  const {document} = dom(t);
  const storage = memoryStorage(); storage.setItem(SIDEBAR_KEY, 'expanded');
  const listeners = [];
  const media = {matches: true, addEventListener: (_type, fn) => listeners.push(fn)};
  const shell = document.querySelector('.shell'), sidebar = document.getElementById('sidebar'), toggle = document.getElementById('sidebar-toggle'), backdrop = document.getElementById('sidebar-backdrop');
  const sidebarChats = chatSidebar({});
  document.getElementById('sidebar-slot').append(sidebarChats.element);
  const layout = sidebarLayout({shell, sidebar, toggle, backdrop, storage, media});
  assert.equal(shell.dataset.sidebarMode, 'overlay');
  assert.equal(layout.isOpen(), false, 'closed by default on phones');
  toggle.click();
  assert.equal(shell.dataset.sidebar, 'open');
  assert.equal(backdrop.hidden, false);
  assert.equal(document.activeElement, sidebarChats.newChatButton, 'focus moves into the slide-over');
  key(document.activeElement, 'Escape');
  assert.equal(shell.dataset.sidebar, 'closed');
  assert.equal(document.activeElement, toggle, 'focus returns to the toggle');
  toggle.click(); backdrop.click();
  assert.equal(layout.isOpen(), false);
  toggle.click(); layout.closeOverlay();
  assert.equal(layout.isOpen(), false);
  assert.equal(storage.map.get(SIDEBAR_KEY), 'expanded', 'the phone slide-over does not change the desktop preference');
  toggle.click(); media.matches = false; listeners.forEach(fn => fn());
  assert.equal(shell.dataset.sidebarMode, 'desktop');
  assert.equal(layout.isOpen(), true);
  assert.equal(backdrop.hidden, true);
});

test('settings is a labelled modal with keyboard tabs, a focus trap, Escape and focus return', t => {
  const {document} = dom(t);
  const dialog = document.getElementById('settings-dialog');
  const selected = [];
  const settings = settingsDialog(dialog, {onSelect: tab => selected.push(tab)});
  const opener = document.getElementById('account-link');
  opener.focus();
  assert.equal(settings.isOpen(), false);
  settings.open('account', {from: opener});
  assert.equal(settings.isOpen(), true);
  assert.equal(dialog.getAttribute('aria-labelledby'), 'settings-title');
  const tabs = [...dialog.querySelectorAll('[role=tab]')];
  assert.deepEqual(tabs.filter(tab => !tab.hidden).map(tab => tab.textContent), ['General', 'Personalisation', 'Account', 'This Mac']);
  // Improvement appears only when the companion reports features.modelImprovement.
  assert.equal(document.getElementById('settings-tab-improvement').hidden, true);
  const account = document.getElementById('settings-tab-account');
  assert.equal(account.getAttribute('aria-selected'), 'true');
  assert.equal(account.getAttribute('tabindex'), '0');
  assert.equal(document.getElementById('settings-panel-account').hidden, false);
  assert.equal(document.getElementById('settings-panel-general').hidden, true);
  assert.equal(document.getElementById('settings-panel-account').getAttribute('aria-labelledby'), 'settings-tab-account');
  assert.equal(document.activeElement, account);
  key(account, 'ArrowDown');
  assert.equal(settings.current(), 'mac');
  assert.equal(document.activeElement, document.getElementById('settings-tab-mac'));
  key(document.activeElement, 'ArrowDown');
  assert.equal(settings.current(), 'general', 'arrow keys wrap');
  key(document.activeElement, 'End');
  assert.equal(settings.current(), 'mac');
  assert.deepEqual(selected, ['account', 'mac', 'general', 'mac']);
  // Tab from the last visible control wraps to the first, and Shift+Tab back.
  const close = dialog.querySelector('.settings-close');
  const visible = [...dialog.querySelectorAll('button, input')].filter(node => !node.closest('[hidden]') && node.getAttribute('tabindex') !== '-1');
  visible.at(-1).focus();
  assert.equal(key(visible.at(-1), 'Tab').defaultPrevented, true);
  assert.equal(document.activeElement, close);
  key(close, 'Tab', {shiftKey: true});
  assert.equal(document.activeElement, visible.at(-1));
  key(document.activeElement, 'Escape');
  assert.equal(settings.isOpen(), false);
  assert.equal(document.activeElement, opener, 'focus returns to the opener');
  settings.open('general', {from: opener});
  close.click();
  assert.equal(settings.isOpen(), false);
  settings.open('general', {from: opener});
  dialog.dispatchEvent(new window.Event('click'));
  assert.equal(settings.isOpen(), false, 'a click on the backdrop closes it');
});

test('appearance is stored and applied as a data attribute on the root element', t => {
  const {document} = dom(t);
  const storage = memoryStorage(), root = document.documentElement;
  assert.equal(readAppearance(storage), 'system');
  applyAppearance(saveAppearance('dark', storage), root);
  assert.equal(root.getAttribute('data-appearance'), 'dark');
  assert.equal(storage.map.get(APPEARANCE_KEY), 'dark');
  assert.equal(readAppearance(storage), 'dark');
  applyAppearance(saveAppearance('system', storage), root);
  assert.equal(root.hasAttribute('data-appearance'), false, 'system follows prefers-color-scheme');
  assert.equal(storage.map.has(APPEARANCE_KEY), false);
  assert.equal(applyAppearance('<neon>', root), 'system', 'unknown values fall back to system');
  assert.equal(readAppearance({getItem: () => { throw Error('blocked'); }}), 'system');
});

test('the Mac chip opens pairing when unpaired and a queue popover when paired', t => {
  const {document} = dom(t);
  const calls = [];
  const mac = macStatus({chip: document.getElementById('mac-status'), badge: document.getElementById('connection-badge'), jobs: document.getElementById('mac-jobs'),
    popover: document.getElementById('mac-popover'), onConnect: () => calls.push('connect'), onActivity: () => calls.push('activity'), onSettings: () => calls.push('settings')});
  const chip = document.getElementById('mac-status'), popover = document.getElementById('mac-popover');
  chip.click();
  assert.deepEqual(calls, ['connect']);
  assert.equal(popover.hidden, true);
  mac.update({connected: true, machine: 'Apple M4', state: {jobs: [{id: 'a', status: 'running', stage: 'Writing <b>reply</b>'}, {id: 'b', status: 'queued', kind: 'install'}]}});
  assert.equal(document.getElementById('connection-badge').textContent, 'On this Mac');
  assert.equal(document.getElementById('mac-jobs').textContent, '1 job running · 1 waiting');
  assert.equal(chip.getAttribute('aria-expanded'), 'false');
  chip.click();
  assert.equal(popover.hidden, false);
  assert.equal(chip.getAttribute('aria-expanded'), 'true');
  assert.equal(popover.querySelector('b'), null, 'job stages render as text');
  assert.deepEqual([...popover.querySelectorAll('.mac-queue li')].map(li => li.textContent), ['Writing <b>reply</b>Running', 'Model downloadWaiting']);
  key(popover.querySelector('button'), 'Escape');
  assert.equal(popover.hidden, true);
  assert.equal(document.activeElement, chip);
  chip.click();
  [...popover.querySelectorAll('button')].find(button => button.textContent === 'Full activity log').click();
  assert.equal(popover.hidden, true);
  assert.deepEqual(calls, ['connect', 'activity']);
  mac.update({state: {jobs: []}});
  assert.equal(document.getElementById('mac-jobs').textContent, 'Apple M4', 'idle shows the Mac');
  mac.update({connected: false});
  assert.equal(document.getElementById('connection-badge').textContent, 'Connect your Mac');
  assert.equal(document.getElementById('mac-jobs').hidden, true);
});

test('the paired shell opens to a new chat with models, recent chats, the Models page, Settings and the old views', async t => {
  const {document, window} = dom(t);
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const now = Date.now();
  const state = {
    tasks: [
      {id: 'quick', kind: 'conversation', recipeKind: 'general', request: 'Plan a <workshop>', createdAt: now, turns: []},
      {id: 'tuned', kind: 'conversation', recipeKind: 'general', request: 'Reply in my tone', createdAt: now - 1000, turns: [], prepared: {binding: {adapter: {files: {'adapters.safetensors': {sha256: 'abc'}}}}}},
      {id: 'old', kind: 'conversation', recipeKind: 'general', request: 'Older question', createdAt: now - 40 * 86400000, turns: []},
    ],
    trendTools: [{id: 'hours', title: 'Hours by month', rangeMode: 'file', createdAt: now - 5000}],
    jobs: [{id: 'run', taskId: 'quick', kind: 'conversation-turn', status: 'running', stage: 'Writing a reply', createdAt: now}],
  };
  const original = globalThis.fetch;
  globalThis.fetch = async url => new Response(JSON.stringify(url.endsWith('/health')
    ? {machine: {chip: 'Apple M4', memoryGB: 32}, runtimes: {}, models: [], features: {generalConversations: true, csvTrends: true, reusableTools: true}}
    : state), {headers: {'Content-Type': 'application/json'}});
  t.after(() => { globalThis.fetch = original; });
  await import('../src/app.js');
  const $ = id => document.getElementById(id);
  try {
    assert.equal($('connection-view').hidden, false, 'unpaired opens pairing');
    $('pair-token').value = 'fixture';
    $('pair-form').dispatchEvent(new window.Event('submit', {cancelable: true})); await flush();
    assert.equal($('conversation-view').hidden, false, 'chat is home after pairing');
    assert.equal($('conversation-view').querySelector('[data-chat-id]'), null, 'one chat list, in the sidebar');
    const sidebar = $('sidebar');
    assert.ok(sidebar.querySelector('nav[aria-label="Models and chats"]'));
    const modelNames = [...sidebar.querySelectorAll('.sidebar-model-name')].map(node => node.textContent);
    assert.deepEqual(modelNames, ['Reply in my tone', 'Hours by month']);
    assert.deepEqual([...sidebar.querySelectorAll('.sidebar-group-title')].map(node => node.textContent), ['Today', 'Older']);
    // Recent lists every chat, like a chat app; a model's chat names its model.
    const recentTuned = sidebar.querySelector('.sidebar-groups [data-chat-id="tuned"]');
    assert.ok(recentTuned, 'chats that belong to a model are listed in Recent too');
    assert.equal(recentTuned.querySelector('.sidebar-chat-model').textContent, 'Reply in my tone');
    assert.equal(recentTuned.querySelector('.sidebar-chat-model').hidden, false);
    assert.equal(sidebar.querySelector('.sidebar-groups [data-chat-id="quick"] .sidebar-chat-model').hidden, true, 'quick chats have no model name');
    assert.equal(sidebar.querySelector('.sidebar-groups .sidebar-chat-title').textContent, 'Plan a <workshop>');
    const tuned = sidebar.querySelector('.sidebar-model[data-model-key="adapter:abc"]');
    const disclosure = tuned.querySelector('.sidebar-disclosure');
    assert.equal(disclosure.getAttribute('aria-expanded'), 'false');
    disclosure.click();
    assert.equal(disclosure.getAttribute('aria-expanded'), 'true');
    assert.ok(tuned.querySelector('[data-chat-id="tuned"]'));
    assert.equal(tuned.querySelector('[data-chat-id="tuned"] .sidebar-chat-model').hidden, true, 'no model name inside its own model');
    const ids = [...sidebar.querySelectorAll('[id]')].map(node => node.id);
    assert.equal(new Set(ids).size, ids.length, 'sidebar ids are unique');
    // Search filters chats in both sections.
    const search = $('sidebar-search');
    search.value = 'older'; search.dispatchEvent(new window.Event('input'));
    assert.deepEqual([...sidebar.querySelectorAll('[data-chat-id]')].map(node => node.dataset.chatId), ['old']);
    search.value = ''; search.dispatchEvent(new window.Event('input'));
    // Mac status chip and popover.
    assert.equal($('connection-badge').textContent, 'On this Mac');
    assert.equal($('mac-jobs').textContent, '1 job running');
    $('mac-status').click();
    assert.equal($('mac-popover').hidden, false);
    assert.match($('mac-popover').textContent, /Writing a reply/);
    [...$('mac-popover').querySelectorAll('button')].find(button => button.textContent === 'Full activity log').click();
    assert.equal($('activity-view').hidden, false);
    assert.equal(document.querySelector('[data-view="activity"]').getAttribute('aria-current'), 'page');
    // Models page.
    sidebar.querySelector('.sidebar-heading[data-view="models"]').click();
    assert.equal($('models-view').hidden, false);
    assert.equal(sidebar.querySelector('.sidebar-heading').getAttribute('aria-current'), 'page');
    assert.equal(document.querySelector('[data-view="activity"]').hasAttribute('aria-current'), false);
    const cards = [...$('models-view').querySelectorAll('.model-card')];
    assert.deepEqual(cards.map(card => card.querySelector('h2').textContent), ['Reply in my tone', 'Hours by month']);
    assert.match(cards[0].textContent, /1 chat/);
    assert.match(cards[0].textContent, /Used today/);
    // Create a tool and Monthly CSV report are retired: models are made from a chat.
    assert.equal([...$('models-view').querySelectorAll('button')].some(button => /Monthly CSV report|Create a tool/.test(button.textContent)), false);
    // A chat opened from the sidebar is marked current.
    sidebar.querySelector('[data-chat-id="quick"]').click(); await flush();
    assert.equal($('conversation-view').hidden, false);
    assert.equal(sidebar.querySelector('[data-chat-id="quick"]').getAttribute('aria-current'), 'page');
    $('new-chat').click();
    assert.equal(sidebar.querySelector('[data-chat-id="quick"]').hasAttribute('aria-current'), false);
    // More holds One-time task and Activity; the retired pages live on in the chat and on Models.
    assert.deepEqual([...document.querySelectorAll('#more-menu [data-view]')].map(button => button.textContent.trim()), ['One-time task', 'Activity']);
    assert.equal($('trends-nav'), null);
    assert.equal($('saved-view'), null);
    // Settings: the account button opens it, This Mac shows the connection.
    $('account-link').click();
    assert.equal($('settings-dialog').hasAttribute('open'), true);
    assert.equal($('account-link').textContent, 'Settings');
    $('settings-tab-mac').click();
    assert.equal($('settings-mac-machine').textContent, 'Apple M4 · 32 GB memory');
    assert.equal($('connection-actions').hidden, false);
    key($('settings-tab-mac'), 'Escape');
    assert.equal($('settings-dialog').hasAttribute('open'), false);
  } finally { $('disconnect').click(); }
  assert.equal($('connection-view').hidden, false);
  assert.equal(document.querySelectorAll('#sidebar [data-chat-id]').length, 0, 'disconnect clears the sidebar');
  assert.equal(document.querySelectorAll('#sidebar .sidebar-model').length, 0);
  assert.equal($('connection-badge').textContent, 'Connect your Mac');
});

test('in the phone slide-over, main is inert and Settings returns focus to the toggle when its opener is hidden', t => {
  const {document} = dom(t);
  const media = {matches: true, addEventListener: () => {}};
  const shell = document.querySelector('.shell'), sidebar = document.getElementById('sidebar'), toggle = document.getElementById('sidebar-toggle'), backdrop = document.getElementById('sidebar-backdrop');
  const main = document.getElementById('main');
  const layout = sidebarLayout({shell, sidebar, toggle, backdrop, storage: memoryStorage(), media, content: main});
  assert.equal(main.hasAttribute('inert'), false);
  toggle.click();
  assert.equal(main.hasAttribute('inert'), true, 'the page behind the slide-over is out of reach');
  const opener = document.getElementById('account-link');
  opener.focus();
  const settings = settingsDialog(document.getElementById('settings-dialog'), {fallbackFocus: () => [toggle, main]});
  layout.closeOverlay();
  assert.equal(main.hasAttribute('inert'), false);
  assert.ok(sidebar.hasAttribute('inert'), 'the closed slide-over and its opener are inert');
  settings.open('general', {from: opener});
  settings.close();
  assert.equal(document.activeElement, toggle, 'focus falls back to the sidebar toggle');
  toggle.hidden = true;
  settings.open('general', {from: opener});
  settings.close();
  assert.equal(document.activeElement, main, 'then to main');
});

test('Escape in the Mac popover closes only the popover, and leaving it closes it', t => {
  const {document, window} = dom(t);
  const media = {matches: true, addEventListener: () => {}};
  const shell = document.querySelector('.shell'), sidebar = document.getElementById('sidebar'), toggle = document.getElementById('sidebar-toggle'), backdrop = document.getElementById('sidebar-backdrop');
  const layout = sidebarLayout({shell, sidebar, toggle, backdrop, storage: memoryStorage(), media, content: document.getElementById('main')});
  const chip = document.getElementById('mac-status'), popover = document.getElementById('mac-popover');
  assert.equal(sidebar.contains(popover), false, 'the popover is not clipped by the sidebar');
  const mac = macStatus({chip, badge: document.getElementById('connection-badge'), jobs: document.getElementById('mac-jobs'), popover,
    onConnect: () => {}, onActivity: () => {}, onSettings: () => {}});
  mac.update({connected: true, machine: 'Apple M4', state: {jobs: []}});
  toggle.click();
  chip.click();
  assert.equal(popover.hidden, false);
  assert.equal(popover.style.position || 'fixed', 'fixed');
  const event = key(popover.querySelector('button'), 'Escape');
  assert.equal(popover.hidden, true);
  assert.equal(layout.isOpen(), true, 'the slide-over stays open');
  assert.equal(shell.dataset.sidebar, 'open');
  assert.equal(event.defaultPrevented, true);
  chip.click();
  assert.equal(popover.hidden, false);
  const out = new window.Event('focusout', {bubbles: true});
  Object.defineProperty(out, 'relatedTarget', {value: document.getElementById('main')});
  popover.querySelector('button').dispatchEvent(out);
  assert.equal(popover.hidden, true, 'focus leaving the popover closes it');
  assert.equal(chip.getAttribute('aria-expanded'), 'false');
});

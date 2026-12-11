import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';
import { conversationWorkspace } from '../src/conversation.js';

function dom(t) {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  let active = null;
  window.HTMLElement.prototype.focus = function () { active = this; };
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => active || document.body });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const button = (root, text) => [...root.querySelectorAll('button')].find(node => node.textContent.trim() === text);
const CHAT = '6f1d8f62-6a4b-4d0f-9d4e-2f9a3c1b7e10';
const TURN = '0b8e7c55-3f1a-4a7e-8c2d-5e6f7a8b9c0d';

function setupApi() {
  const posts = [];
  return {
    posts,
    get: async path => path.startsWith('/api/conversations/setup')
      ? { runtimeReady: true, modelCached: false, downloadGB: 2.1, model: 'mlx-community/Qwen3-4B-4bit' } : { tasks: [], jobs: [] },
    post: async (url, body) => { posts.push({ url, body }); return { jobId: 'job-' + posts.length }; },
  };
}
// A tuned chat whose weights were removed: the next message needs the model again.
const releasedChat = () => ({
  id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Write the weekly update',
  model: { id: 'mlx-community/Qwen3-4B-4bit', runtime: 'mlx' }, taskPlan: { key: 'a'.repeat(64) },
  prepared: { selected: 'adapter', binding: { adapter: { path: 'x' } } }, weightsReleased: true,
  turns: [{ id: TURN, request: 'Write the weekly update', answer: { kind: 'text', text: 'Done.' } }],
});

test('a setup card click with an empty prompt leaves no consent behind for the next submit', async t => {
  const { window } = dom(t);
  const api = setupApi();
  const chat = conversationWorkspace(api, { canChat: () => true });
  document.body.append(chat.element);
  const root = chat.element, form = root.querySelector('form');
  const prompt = root.querySelector('[aria-label="Your question"]');
  const submit = async () => { form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush(); };
  prompt.value = 'Explain tides'; prompt.dispatchEvent(new window.Event('input'));
  await submit();
  const card = root.querySelector('.setup-card');
  assert.equal(card.dataset.state, 'needs-model');
  // A browser does not fire submit for an empty required prompt.
  form.requestSubmit = () => {};
  prompt.value = '';
  button(card, 'Download and continue').click(); await flush();
  assert.equal(api.posts.length, 0);
  // The person types again and sends: the earlier click is not an approval.
  prompt.value = 'Explain tides';
  await submit();
  assert.equal(api.posts.length, 0, 'Send never approves a pending download');
  assert.equal(card.hidden, false, 'the card still waits for its own button');
  delete form.requestSubmit;
  button(card, 'Download and continue').click(); await flush();
  assert.equal(api.posts.length, 1);
  assert.equal(api.posts[0].body.allowSetup, true, 'only the card click grants the download');
});

test('tuning or saving the style while a card waits never posts allowSetup:true or replaces the message', async t => {
  const { window } = dom(t);
  const api = setupApi();
  const chat = conversationWorkspace(api, { canChat: () => true });
  document.body.append(chat.element);
  const root = chat.element;
  chat.open(releasedChat());
  const prompt = root.querySelector('[aria-label="Your question"]');
  prompt.value = 'Draft this week'; prompt.dispatchEvent(new window.Event('input'));
  root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  const card = root.querySelector('.setup-card');
  assert.equal(card.hidden, false);
  // Save writing style and Save preferences wait for the card.
  const saveStyle = button(root.querySelector('.chat-menu'), 'Save writing style');
  const savePreferences = button(root, 'Save preferences');
  assert.equal(saveStyle.disabled, true);
  assert.equal(savePreferences.disabled, true);
  saveStyle.click(); await flush();
  const editor = root.querySelector('[aria-label="Writing preferences"]');
  editor.value = 'Short sentences.'; editor.dispatchEvent(new window.Event('input'));
  savePreferences.click(); await flush();
  assert.equal(api.posts.length, 0, 'nothing is sent while the card waits');
  assert.equal(prompt.value, 'Draft this week', 'the typed message is kept');
  // Going back to the original weights is its own request, never a download approval.
  button(root, 'Use original model').click(); await flush();
  assert.equal(api.posts.length, 1);
  assert.equal(api.posts[0].body.mode, 'restore-base');
  assert.equal(api.posts[0].body.allowSetup, false);
});

test('a new update with the saved style drops a pending card', async t => {
  const { window } = dom(t);
  const api = setupApi();
  const chat = conversationWorkspace(api, { canChat: () => true });
  document.body.append(chat.element);
  const root = chat.element;
  chat.open({ ...releasedChat(), writingStyle: { text: 'Plain and short.', savedAt: 1 } });
  const prompt = root.querySelector('[aria-label="Your question"]');
  prompt.value = 'Draft this week'; prompt.dispatchEvent(new window.Event('input'));
  root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(root.querySelector('.setup-card').hidden, false);
  button(root, 'New update with this style').click();
  assert.equal(root.querySelector('.setup-card').hidden, true, 'code that rewrites the prompt clears the card');
  prompt.value = 'Notes'; root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.ok(api.posts.every(post => post.body.allowSetup !== true));
});

test('focus returns to ••• after saving the style and to Copy after the clipboard fallback', async t => {
  const { window } = dom(t);
  const api = { get: async () => ({ tasks: [], jobs: [] }), post: async () => ({ jobId: 'j' }) };
  const chat = conversationWorkspace(api, { canChat: () => true });
  document.body.append(chat.element);
  const root = chat.element;
  chat.open({ id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Hi', model: { id: 'local', runtime: 'ollama' },
    prepared: { selected: 'baseline' }, turns: [{ id: TURN, request: 'Hi', answer: { kind: 'text', text: 'Hello.' } }] });
  const more = root.querySelector('.chat-menu-button');
  more.click();
  button(root.querySelector('.chat-menu'), 'Save writing style').click();
  assert.ok(document.activeElement === more, 'focus is back on the ••• button');
  await flush();
  // Copy: the fallback selects a temporary field; focus comes back to Copy.
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => Object.defineProperty(globalThis, 'navigator', original));
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  document.execCommand = () => true;
  window.HTMLElement.prototype.select = function () { this.focus(); };
  const copy = button(root.querySelector('.chat-actions'), 'Copy');
  copy.click(); await flush();
  assert.ok(document.activeElement === copy);
});

test('the status live region stays rendered; only its container collapses', async t => {
  const { window } = dom(t);
  const api = { get: async () => ({ tasks: [], jobs: [] }), post: async () => { throw Error('The companion is busy.'); } };
  const chat = conversationWorkspace(api, { canChat: () => true });
  document.body.append(chat.element);
  const notice = chat.element.querySelector('.chat-notice');
  const status = notice.querySelector('[role=status]');
  assert.equal(notice.hidden, false);
  assert.equal(notice.dataset.empty, 'true');
  assert.equal(status.textContent, '');
  chat.open({ id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Hi', model: { id: 'local', runtime: 'ollama' },
    prepared: { selected: 'baseline' }, turns: [] });
  const prompt = chat.element.querySelector('[aria-label="Your question"]');
  prompt.value = 'Hello'; prompt.dispatchEvent(new window.Event('input'));
  chat.element.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(notice.dataset.empty, 'false');
  assert.equal(status.isConnected, true);
  assert.equal(status.textContent, 'The companion is busy.');
});

test('research chats keep public-source details in the model popover, not above the composer; banners stay on the landing', t => {
  dom(t);
  const chat = conversationWorkspace({}, { canResearch: () => true, canChat: () => true });
  document.body.append(chat.element);
  chat.banners.append(document.createElement('div'));
  assert.equal(chat.banners.hidden, false, 'the landing shows banners');
  chat.open({ id: CHAT, kind: 'conversation', recipeKind: 'research', request: 'Northern lights',
    model: { id: 'sample-model', runtime: 'ollama' }, prepared: {},
    turns: [{ id: TURN, request: 'Northern lights', answer: { kind: 'research', text: 'Auroras.', claims: [], sources: [] } }] });
  assert.equal(chat.banners.hidden, true, 'an open chat hides the landing banners');
  const source = chat.element.querySelector('.chat-source');
  assert.equal(source.hidden, true);
  assert.doesNotMatch(source.textContent, /sample-model/);
  const facts = [...chat.element.querySelectorAll('.model-popover dt')].map(node => node.textContent);
  assert.ok(facts.includes('Sources'));
});

test('an empty + menu does not open, and Thinking does not pulse', async t => {
  dom(t);
  const chat = conversationWorkspace({}, { canChat: () => true, canUseSalesCsv: () => false, canReviewCsv: () => false });
  document.body.append(chat.element);
  const plus = chat.element.querySelector('.composer-plus');
  const menu = chat.element.querySelector('.composer-popover');
  assert.equal(plus.hidden, true, 'nothing to add hides the + button');
  plus.click();
  assert.equal(menu.hidden, true, 'a menu with no items stays closed');
  assert.equal(plus.getAttribute('aria-expanded'), 'false');
  const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
  const thinking = css.split('\n').filter(line => line.includes('chat-thinking'));
  assert.ok(thinking.length);
  assert.ok(thinking.every(line => !/infinite/.test(line)), 'no infinite animation on the thinking line');
});

test('an approval card click while offline keeps the card pending, says why and sends after the Mac is back', async t => {
  const { window } = dom(t);
  const api = setupApi();
  const chat = conversationWorkspace(api, { canChat: () => true });
  document.body.append(chat.element);
  const root = chat.element, form = root.querySelector('form');
  const prompt = root.querySelector('[aria-label="Your question"]');
  prompt.value = 'Explain tides'; prompt.dispatchEvent(new window.Event('input'));
  form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  const card = root.querySelector('.setup-card');
  assert.equal(card.dataset.state, 'needs-model');
  chat.setOffline('Your Mac isn’t responding.');
  button(card, 'Download and continue').click(); await flush();
  assert.equal(api.posts.length, 0, 'nothing is sent offline');
  assert.equal(card.hidden, false, 'the card still waits');
  assert.match(root.textContent, /nothing was sent/i, 'the click is answered with a message');
  chat.setOffline('');
  button(card, 'Download and continue').click(); await flush();
  assert.equal(api.posts.length, 1, 'the same card works once the Mac answers');
  assert.equal(api.posts[0].body.allowSetup, true);
});

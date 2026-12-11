import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };

test('offline in the app: banner with the real error and Retry, chip says so, composer keeps the draft and does not send', async t => {
  const { document, window } = parseHTML(html);
  Object.assign(globalThis, { document, window, Node: window.Node });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const now = Date.now();
  const chat = { id: 'chat-1', kind: 'conversation', recipeKind: 'general', request: 'Plan a workshop', createdAt: now,
    turns: [{ id: 'turn-1', request: 'Plan a workshop', answer: { text: 'Here is a plan.', kind: 'text' } }] };
  const state = { tasks: [chat], models: [], jobs: [] };
  let down = true;
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const route = new URL(url).pathname;
    calls.push({ route, method: options.method || 'GET' });
    if (route === '/api/state' && down) throw new TypeError('Failed to fetch');
    const value = route === '/api/health'
      ? { machine: { chip: 'Apple M4', memoryGB: 32 }, runtimes: { terse: { ready: true } }, models: [], accounts: { hasAccounts: true, account: { id: 'owner', name: 'River' } }, features: { generalConversations: true } }
      : route === '/api/state' ? state
      : route === '/api/accounts/last-chat' ? { chatId: null }
      : route === '/api/tasks/chat-1' ? chat : {};
    return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  };
  const $ = id => document.getElementById(id);
  t.after(() => {
    $('disconnect').click();
    globalThis.fetch = original;
    delete globalThis.document; delete globalThis.window; delete globalThis.Node;
  });
  await import('../src/app.js');
  $('pair-token').value = 'fixture';
  $('pair-form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();

  const banner = document.querySelector('.offline-banner');
  assert.ok(banner, 'the banner is part of the page');
  assert.equal(banner.hidden, false, 'shown once the Mac stops answering');
  assert.match(banner.textContent, /Your Mac isn’t responding/);
  assert.match(banner.textContent, /Cannot reach the local companion/, 'with the real error');
  assert.equal($('mac-status').dataset.state, 'offline', 'the sidebar chip says so');
  assert.match($('connection-badge').textContent, /not responding/i);

  const view = $('conversation-view');
  const note = view.querySelector('.chat-offline-note');
  assert.equal(note.hidden, false, 'the composer explains why it cannot send');
  assert.match(note.textContent, /Your message stays here/);
  const input = view.querySelector('[aria-label="Your question"]');
  input.value = 'Draft while offline'; input.dispatchEvent(new window.Event('input'));
  const form = input.closest('form');
  assert.equal(form.querySelector('button[type=submit]').disabled, true, 'Send is disabled while offline');
  const before = calls.filter(call => call.method === 'POST').length;
  form.dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal(calls.filter(call => call.method === 'POST').length, before, 'nothing is sent');
  assert.equal(input.value, 'Draft while offline', 'the draft is kept');

  // Retry while still down: the banner stays, with the error.
  const retry = banner.querySelector('button');
  retry.click(); await flush();
  assert.equal(banner.hidden, false);
  assert.equal(retry.disabled, false);

  // Back: Retry clears every offline signal and Send works again.
  down = false;
  retry.click(); await flush();
  assert.equal(banner.hidden, true, 'the banner goes once the Mac answers');
  assert.equal(note.hidden, true);
  assert.notEqual($('mac-status').dataset.state, 'offline');
  assert.equal(form.querySelector('button[type=submit]').disabled, false, 'Send is back');
  assert.equal(input.value, 'Draft while offline');
});

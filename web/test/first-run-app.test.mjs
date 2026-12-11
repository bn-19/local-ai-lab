import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };

test('first run in the app: welcome on a fresh Mac, download only after approval, skip hides it for good', async t => {
  const { document, window } = parseHTML(html);
  Object.assign(globalThis, { document, window, Node: window.Node });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const store = new Map();
  const hadStorage = 'localStorage' in globalThis;
  globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) };
  const health = {
    machine: { chip: 'Apple M4', memoryGB: 16, freeDiskGB: 182 }, runtimes: { terse: { ready: true } }, models: [],
    accounts: { hasAccounts: false, account: null }, features: { generalConversations: true },
    chatSetup: { modelId: 'mlx-community/Qwen3-4B-4bit', revision: 'rev-1', downloadGB: 2.31 },
  };
  const state = { tasks: [], models: [], jobs: [] };
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const route = new URL(url).pathname;
    calls.push({ route, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    const value = route === '/api/health' ? health
      : route === '/api/state' ? state
      : route === '/api/accounts/last-chat' ? { chatId: null }
      : route === '/api/chat-model/prepare' ? (state.jobs = [{ id: 'setup-1', kind: 'chat-setup', status: 'running', stage: 'Downloading weights', createdAt: Date.now() }], { job: state.jobs[0] })
      : {};
    return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  };
  const $ = id => document.getElementById(id);
  t.after(() => {
    $('disconnect').click();
    globalThis.fetch = original;
    if (!hadStorage) delete globalThis.localStorage;
    delete globalThis.document; delete globalThis.window; delete globalThis.Node;
  });
  await import('../src/app.js');
  $('pair-token').value = 'fixture';
  $('pair-form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal($('conversation-view').hidden, false);

  const view = $('conversation-view');
  const welcome = view.querySelector('.welcome');
  assert.ok(welcome, 'a fresh install shows the welcome on the new-chat landing');
  assert.equal(welcome.closest('[hidden]') === null, true, 'and it is visible');
  assert.match(view.textContent, /What do you want help with\?/, 'with the first-run greeting over the main composer');
  assert.match(welcome.textContent, /16 GB/);
  assert.match(welcome.textContent, /182 GB free/);
  assert.match(welcome.textContent, /Local engine\s*Ready/);
  assert.ok(view.querySelector('[aria-label="Your question"]'), 'the main composer is right there');
  assert.equal(calls.some(call => call.route === '/api/chat-model/prepare'), false, 'nothing downloads on its own');

  const download = welcome.querySelector('.welcome-download');
  assert.equal(download.textContent, 'Download · 2.31 GB', 'the size is on the approval button');
  download.click(); await flush();
  const prepare = calls.filter(call => call.route === '/api/chat-model/prepare');
  assert.equal(prepare.length, 1, 'one explicit approval, one download');
  assert.deepEqual(prepare[0], { route: '/api/chat-model/prepare', method: 'POST', body: { revision: 'rev-1' } });
  assert.match(welcome.textContent, /Downloading Qwen3-4B-4bit/, 'the running download is shown in place');
  assert.equal(welcome.querySelector('.welcome-stop').hidden, false);

  welcome.querySelector('.welcome-skip').click(); await flush();
  assert.equal(store.get('local-lab-welcome-dismissed'), '1', 'skipping is remembered on this device');
  assert.equal(view.querySelector('.welcome') === null, true, 'and the welcome is gone');
  assert.doesNotMatch(view.textContent, /What do you want help with\?/, 'the usual greeting comes back');
});

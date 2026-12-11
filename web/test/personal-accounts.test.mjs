import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';

test('signup shows same-model recall enabled and honors an opt-out', async (t) => {
  const { document, window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.Node;
  });
  const { accountWorkspace } = await import('../src/accounts.js');
  const calls = [];
  let authenticated;
  const panel = accountWorkspace(
    {
      post: async (route, body) => {
        calls.push({ route, body });
        return { token: 'test', account: { name: 'River', memoryAllowed: false } };
      },
      acceptAccount: () => {},
    },
    {
      authenticated: (value) => {
        authenticated = value;
      },
      signedOut: () => {},
    },
  );
  document.body.append(panel.element);
  panel.render({ hasAccounts: false });
  assert.equal(document.getElementById('signup-memory').checked, true);
  document.getElementById('signup-memory').checked = false;
  document.getElementById('account-name').value = 'River';
  document.getElementById('account-password').value = 'fixture-pass';
  document.querySelector('input[required][type=checkbox]').checked = true;
  document.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    {
      route: '/api/accounts/register',
      body: { name: 'River', password: 'fixture-pass', adoptExisting: true, memoryAllowed: false },
    },
  ]);
  assert.equal(authenticated.account.memoryAllowed, false);
});

test('storage shows exact bytes and requires in-window confirmation before releasing', async (t) => {
  const { document, window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.Node;
  });
  const { storageInventoryView } = await import('../src/model-inventory.js');
  const item = {
    artifactId: 'mlx:example',
    name: 'Example',
    bytes: 321,
    reclaimableBytes: 321,
    canRelease: true,
    onDisk: true,
  };
  const calls = [];
  const api = {
    connected: true,
    get: async () => ({
      ownerBytes: 321,
      deviceBytes: 321,
      reclaimableBytes: 321,
      sharedBytes: 0,
      protectedBytes: 0,
      artifacts: calls.length ? [] : [item],
      retention: { policy: '', note: '' },
    }),
    post: async (url, body) => {
      calls.push({ url, body });
      return { deleted: true, reclaimedBytes: 321 };
    },
  };
  const view = storageInventoryView(api);
  document.body.append(view);
  view.open = true;
  view.dispatchEvent(new window.Event('toggle'));
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  await tick();
  assert.match(view.textContent, /321 bytes/);
  const button = (text) => [...view.querySelectorAll('button')].find((b) => b.textContent === text);
  button('Release storage reference').click();
  button('Cancel').click();
  assert.deepEqual(calls, []);
  button('Release storage reference').click();
  button('Confirm release').click();
  await tick();
  assert.deepEqual(calls, [{ url: '/api/models/storage/release', body: { artifactId: 'mlx:example' } }]);
  assert.match(view.querySelector('[role="status"]').textContent, /Reclaimed 321 bytes/);
});

test('the paired workspace signs in before reading private state and opens the selected saved chat', async (t) => {
  const { document, window } = parseHTML(await readFile(new URL('../index.html', import.meta.url), 'utf8'));
  Object.assign(globalThis, { document, window, Node: window.Node });
  const fetcher = globalThis.fetch;
  const calls = [];
  const task = {
    id: 'saved',
    kind: 'conversation',
    recipeKind: 'general',
    request: 'My first chat',
    model: { id: 'model' },
    turns: [{ id: 'turn-1', request: 'Hello', answer: { text: 'Welcome back.', kind: 'text' } }],
  };
  globalThis.fetch = async (url, options) => {
    const route = new URL(url).pathname;
    calls.push({ route, session: options.headers['X-Local-Lab-Session'] });
    let value;
    if (route === '/api/health')
      value = {
        machine: {},
        runtimes: {},
        features: { generalConversations: true },
        accounts: { hasAccounts: true, account: null },
      };
    else if (route === '/api/accounts/sign-in')
      value = { token: 'disposable-session', account: { id: 'owner', name: 'River' } };
    else {
      assert.equal(options.headers['X-Local-Lab-Session'], 'disposable-session');
      value = route === '/api/tasks/saved' ? task : { tasks: [task], jobs: [] };
    }
    return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  };
  t.after(() => {
    document.getElementById('disconnect').click();
    globalThis.fetch = fetcher;
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.Node;
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const submit = (form) => form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  await import('../src/app.js');
  document.getElementById('pair-token').value = 'disposable-pairing';
  submit(document.getElementById('pair-form'));
  await settle();
  assert.equal(document.getElementById('account-view').hidden, false);
  assert.equal(
    calls.some((call) => call.route === '/api/state'),
    false,
  );
  document.getElementById('account-name').value = 'River';
  document.getElementById('account-password').value = 'fixture-password';
  submit(document.querySelector('.account-form'));
  await settle();
  assert.equal(document.getElementById('conversation-view').hidden, false);
  assert.equal(document.getElementById('account-link').textContent, 'River');
  document.querySelector('[data-chat-id]').click();
  await settle();
  assert.equal(document.querySelector('.chat-answer').textContent, 'Welcome back.');
  assert.equal(document.querySelector('.chat-settings').hidden, false);
});

test('chat settings read consent, start an empty chat and require explicit deletion', async (t) => {
  const { document, window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.Node;
  });
  const { chatSettings } = await import('../src/chat-settings.js');
  const calls = [];
  let opened,
    deleted = false;
  const api = {
    get: async (url) => (url.endsWith('/memory') ? { enabled: false, notes: 'Use metric.', useInChat: true } : {}),
    post: async (url, body) => {
      calls.push({ url, body });
      return { id: 'new', turns: [] };
    },
  };
  const settings = chatSettings(api, {
    openChat: (task) => {
      opened = task;
    },
    deleted: () => {
      deleted = true;
    },
  });
  document.body.append(settings.element);
  settings.update({ id: 'first', recipeKind: 'general', model: { id: 'local' } }, false);
  const button = (label) =>
    [...settings.element.querySelectorAll('button')].find((item) => item.textContent === label);
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  settings.load();
  await tick();
  assert.equal(settings.element.querySelector('textarea').value, 'Use metric.', 'an older model note is kept and editable');
  assert.equal(settings.element.querySelector('.chat-older-note').hidden, false);
  assert.doesNotMatch(settings.element.textContent, /private chat/, 'an ordinary chat says nothing about privacy');
  assert.equal(settings.element.querySelectorAll('summary').length, 1, 'no nested Chat settings heading');
  const recall = settings.element.querySelector('input');
  recall.checked = true;
  recall.dispatchEvent(new window.Event('change'));
  await tick();
  assert.deepEqual(calls.at(-1), {
    url: '/api/conversations/first/memory',
    body: { enabled: true, notes: 'Use metric.' },
  });
  settings.element.querySelector('textarea').value = 'Use metric units.';
  button('Save older note').click();
  await tick();
  assert.deepEqual(calls.at(-1), {
    url: '/api/conversations/first/memory',
    body: { enabled: true, notes: 'Use metric units.' },
  });
  settings.element.querySelector('#new-chat-memory').checked = false;
  button('New chat with this setup').click();
  await tick();
  assert.deepEqual(calls.at(-1), { url: '/api/conversations/first/new', body: { useModelMemory: false } });
  assert.deepEqual(opened.turns, []);
  button('Delete this chat').click();
  button('Cancel').click();
  assert.equal(deleted, false);
  button('Delete this chat').click();
  button('Permanently delete chat').click();
  await tick();
  assert.deepEqual(calls.at(-1), { url: '/api/conversations/first/delete', body: { confirm: true } });
  assert.equal(deleted, true);
});

test('chat settings: no older note box without a note, never the text "undefined", and the private line only on private chats', async (t) => {
  const { document, window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  const { chatSettings } = await import('../src/chat-settings.js');
  let reply = { enabled: true };
  const settings = chatSettings({ get: async () => reply, post: async () => ({}) }, { openChat() {}, deleted() {} });
  document.body.append(settings.element);
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  settings.update({ id: 'a', recipeKind: 'general', model: { id: 'local' } }, false);
  settings.load(); await tick();
  assert.equal(settings.element.querySelector('textarea').value, '');
  assert.doesNotMatch(settings.element.textContent, /undefined/);
  assert.equal(settings.element.querySelector('.chat-older-note').hidden, true);
  assert.doesNotMatch(settings.element.textContent, /private chat/);
  reply = { enabled: false, notes: '', useInChat: false };
  settings.update({ id: 'b', recipeKind: 'general', model: { id: 'local' }, useModelMemory: false }, false);
  settings.load(); await tick();
  assert.match(settings.element.textContent, /This private chat neither uses nor contributes to memory/);
});

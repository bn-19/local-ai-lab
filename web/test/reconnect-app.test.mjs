import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };

test('reload after pairing: the token is not stored; the connect page explains reconnecting, and Disconnect forgets that', async t => {
  const { document, window } = parseHTML(html);
  const values = new Map([['local-lab-was-paired', '1']]);
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
  const hadSession = 'sessionStorage' in globalThis, previous = globalThis.sessionStorage;
  Object.assign(globalThis, { document, window, Node: window.Node });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    const route = new URL(url).pathname;
    const value = route === '/api/health'
      ? { machine: { chip: 'Apple M4', memoryGB: 32 }, runtimes: { terse: { ready: true } }, models: [], features: { generalConversations: true } }
      : route === '/api/state' ? { tasks: [], models: [], jobs: [] } : {};
    return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  };
  const $ = id => document.getElementById(id);
  t.after(() => {
    globalThis.fetch = original;
    if (hadSession) Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: previous }); else delete globalThis.sessionStorage;
    delete globalThis.document; delete globalThis.window; delete globalThis.Node;
  });
  await import('../src/app.js');

  // A reloaded hosted page that was paired: explain, do not offer the download.
  assert.equal($('connection-heading').textContent, 'Reconnect to your Mac');
  assert.equal($('reconnect-note').hidden, false);
  assert.match($('reconnect-note').textContent, /pair this browser below/);
  assert.match($('manual-pair').textContent, /this page’s memory until you disconnect, reload or close it/);
  assert.equal($('manual-pair').open, true, 'the token handling notice is next to the form');
  assert.equal($('mac-download').hidden, true);
  assert.equal($('pair-options').open, true, 'the token field is open');

  $('pair-token').value = 'fixture-secret';
  $('pair-form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
  assert.equal($('reconnect-note').hidden, true);
  for (const value of values.values()) assert.doesNotMatch(value, /fixture-secret/, 'the token is never stored');
  assert.equal(values.get('local-lab-was-paired'), '1');

  // Disconnecting on purpose returns to the first-time page.
  $('disconnect').click(); await flush();
  assert.equal(values.has('local-lab-was-paired'), false);
  assert.equal($('connection-heading').textContent, 'Get Local Lab for Mac');
  assert.equal($('reconnect-note').hidden, true);
  assert.equal($('mac-download').hidden, false);
});

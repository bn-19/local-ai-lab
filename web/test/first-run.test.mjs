import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
function dom(t) {
  const { document, window } = parseHTML('<!doctype html><html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const { shouldShowWelcome, macChecks, welcomePanel, welcomeDismissed, dismissWelcome } = await import('../src/welcome.js');
const { emptyState, loadingState, errorState, cancelledState, offlineBanner } = await import('../src/states.js');

test('first run: the welcome shows only on a fresh, connected workspace that has not dismissed it', () => {
  const fresh = { tasks: [], models: [], jobs: [] };
  assert.equal(shouldShowWelcome({ connected: true, state: fresh, dismissed: false }), true);
  assert.equal(shouldShowWelcome({ connected: false, state: fresh, dismissed: false }), false, 'not before the Mac is connected');
  assert.equal(shouldShowWelcome({ connected: true, state: null, dismissed: false }), false, 'no flash before the first state arrives');
  assert.equal(shouldShowWelcome({ connected: true, state: fresh, dismissed: true }), false, 'never again once skipped');
  assert.equal(shouldShowWelcome({ connected: true, state: { tasks: [{ id: 'c', kind: 'conversation' }] }, dismissed: false }), false, 'any chat hides it');
  assert.equal(shouldShowWelcome({ connected: true, state: { tasks: [], models: [{ id: 'm' }] }, dismissed: false }), false, 'any model hides it');
  assert.equal(shouldShowWelcome({ connected: true, state: { tasks: [{ id: 't', kind: 'tool' }] }, dismissed: false }), true, 'a tool alone is not a chat');
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  assert.equal(welcomeDismissed(storage), false);
  dismissWelcome(storage);
  assert.equal(welcomeDismissed(storage), true);
  assert.equal(welcomeDismissed({ getItem() { throw new Error('blocked'); } }), false, 'blocked storage is not fatal');
});

test('first run: Mac checks are the actual readings, and say when something is not reported', () => {
  const checks = macChecks({ machine: { memoryGB: 16, availableMemoryGB: 6.4, freeDiskGB: 182 }, runtimes: { terse: { ready: true } } });
  assert.deepEqual(checks.map(check => [check.label, check.value, check.ok]), [
    ['Memory', '16 GB · 6.4 GB free now', true], ['Disk space', '182 GB free', true], ['Local engine', 'Ready', true]]);
  const missing = macChecks({ machine: {}, runtimes: { terse: { ready: false, error: 'Start the Terse local engine.' } } });
  assert.deepEqual(missing.map(check => [check.value, check.ok]), [['Not reported yet', false], ['Not reported yet', false], ['Start the Terse local engine.', false]]);
});

test('first run: the first download starts only from its button, with its size, and can be stopped', async t => {
  const { window } = dom(t);
  const calls = [];
  let fail = true;
  const panel = welcomePanel({
    onDownload: async offer => { calls.push(['download', offer.revision]); if (fail) throw new Error('Not enough free disk space for this model.'); },
    onStop: async job => { calls.push(['stop', job.id]); },
    onSkip: () => calls.push(['skip']),
  });
  document.body.append(panel.element);
  const offer = { modelId: 'mlx-community/Qwen3-4B-4bit', revision: 'rev-1', downloadGB: 2.31 };
  panel.update({ health: { machine: { memoryGB: 16, freeDiskGB: 100 }, runtimes: { terse: { ready: true } } }, offer, setupJob: null });
  assert.deepEqual(calls, [], 'rendering never downloads');
  const download = panel.element.querySelector('.welcome-download');
  assert.equal(download.hidden, false);
  assert.equal(download.textContent, 'Download · 2.31 GB');
  assert.match(panel.element.textContent, /Qwen3-4B-4bit runs offline on this Mac after download/);
  assert.match(panel.element.textContent, /Local Lab asks before downloading/);
  assert.equal(panel.element.textContent.match(/2\.31 GB/g).length, 1, 'the size appears at the approval action');

  download.click(); await flush();
  assert.deepEqual(calls, [['download', 'rev-1']]);
  assert.equal(panel.element.querySelector('.welcome-status').textContent, 'Not enough free disk space for this model.', 'the real error is shown');
  fail = false;
  download.click(); await flush();
  assert.match(panel.element.querySelector('.welcome-status').textContent, /Download started/);

  panel.update({ setupJob: { id: 'job-1', kind: 'chat-setup', status: 'running', stage: 'Downloading weights', progress: { completed: 1, total: 4 } } });
  assert.equal(download.hidden, true, 'no second download while one runs');
  assert.match(panel.element.textContent, /Downloading weights · 25%/);
  const stop = panel.element.querySelector('.welcome-stop');
  assert.equal(stop.hidden, false);
  stop.click(); await flush();
  assert.deepEqual(calls.at(-1), ['stop', 'job-1']);

  panel.update({ setupJob: { id: 'job-1', kind: 'chat-setup', status: 'cancelled' } });
  assert.equal(download.textContent, 'Try download again · 2.31 GB');
  assert.match(panel.element.textContent, /Download stopped/);

  panel.update({ offer: null, setupJob: null });
  assert.equal(download.hidden, true, 'nothing to download once the model is on this Mac');
  assert.match(panel.element.textContent, /ready on this Mac/);

  panel.element.querySelector('.welcome-skip').click();
  assert.deepEqual(calls.at(-1), ['skip']);
  assert.ok(window);
});

test('states: empty, loading, error with retry, cancelled and the offline banner', async t => {
  dom(t);
  const empty = emptyState({ title: 'No models yet', body: 'Models you add appear here.', headingLevel: 3 });
  assert.equal(empty.querySelector('h3').textContent, 'No models yet');
  assert.equal(empty.dataset.state, 'empty');

  const loading = loadingState({ label: 'Loading models…', lines: 4, kind: 'card' });
  assert.equal(loading.getAttribute('role'), 'status');
  assert.equal(loading.getAttribute('aria-busy'), 'true');
  assert.equal(loading.querySelectorAll('.skeleton-line').length, 4);
  assert.equal(loading.querySelector('.sr-only').textContent, 'Loading models…', 'screen readers hear what is loading');
  assert.equal(loading.querySelector('[style]') === null, true, 'no inline styles (CSP)');

  let tries = 0;
  const failing = errorState({ title: 'Models couldn’t be loaded', error: new Error('Local request failed (500).'), onRetry: async () => { tries++; throw new Error('still down'); } });
  document.body.append(failing);
  assert.equal(failing.getAttribute('role'), 'alert');
  assert.match(failing.textContent, /Local request failed \(500\)\./, 'the real error, not a generic one');
  const retry = failing.querySelector('button');
  assert.equal(retry.textContent, 'Try again');
  retry.click(); await flush();
  assert.equal(tries, 1);
  assert.equal(retry.disabled, false, 'retry can be used again after a failure');
  const plain = errorState({ error: 'Plain message' });
  assert.equal(plain.querySelector('button') === null, true, 'no retry button without a retry');

  let again = 0;
  const cancelled = cancelledState({ title: 'Download stopped', onRetry: () => again++ });
  cancelled.querySelector('button').click();
  assert.equal(again, 1);
  assert.equal(cancelled.dataset.state, 'cancelled');

  let reachable = false;
  const banner = offlineBanner({ onRetry: async () => { if (!reachable) throw new Error('Cannot reach the local companion.'); } });
  document.body.append(banner.element);
  assert.equal(banner.shown(), false);
  banner.show('The local request stopped or timed out.');
  assert.equal(banner.shown(), true);
  assert.match(banner.element.textContent, /Your Mac isn’t responding/);
  assert.match(banner.element.textContent, /timed out/);
  banner.element.querySelector('button').click(); await flush();
  assert.match(banner.element.textContent, /Cannot reach the local companion/, 'a failed retry says why');
  banner.hide();
  assert.equal(banner.shown(), false);
});

test('offline banner: a repeated poll error does not rewrite the alert, and the composer note is not a second live region', async t => {
  const { document } = dom(t);
  const banner = offlineBanner();
  document.body.append(banner.element);
  banner.show('Cannot reach the local companion.');
  const detail = banner.element.querySelector('.offline-detail');
  const node = detail.firstChild;
  banner.show('Cannot reach the local companion.');
  assert.equal(detail.firstChild, node, 'the same error leaves the alert text untouched');
  banner.show('The local request stopped or timed out.');
  assert.notEqual(detail.firstChild, node, 'a different error is announced');
  assert.equal(banner.element.getAttribute('role'), 'alert');
  const { conversationWorkspace } = await import('../src/conversation.js');
  const chat = conversationWorkspace({ get: async () => ({ tasks: [], jobs: [] }), post: async () => ({}) }, {});
  const note = chat.element.querySelector('.chat-offline-note');
  assert.equal(note.getAttribute('role'), null, 'the banner is the one live region for offline');
  assert.equal(note.getAttribute('aria-live'), null);
});

test('reachability: only consecutive network failures are offline; an HTTP error is an error', async () => {
  const { reachabilityTracker } = await import('../src/states.js');
  const polls = reachabilityTracker({ threshold: 2 });
  assert.deepEqual(polls.failed({ network: true, error: 'timed out' }), { offline: false, error: '' }, 'one timeout is not offline');
  assert.deepEqual(polls.failed({ network: false, status: 500, error: 'Busy' }), { offline: false, error: 'Busy' }, 'HTTP 500 is shown as an error');
  assert.equal(polls.failed({ network: true }).offline, false, 'an answered poll resets the count');
  assert.equal(polls.failed({ network: true }).offline, true, 'two in a row are offline');
  assert.equal(polls.failed({ network: true }).offline, true);
  polls.succeeded();
  assert.equal(polls.failed({ network: true }).offline, false, 'a successful poll resets the count');
});

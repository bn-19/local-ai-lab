import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { displayedResponseText, MAX_SHARED_RESPONSE_LENGTH, shareResponseAction } from '../src/share-response.js';

const turnId = '2b7126b9-caa1-4b94-8e0d-5b2531721721';
function fixture() {
  const { document } = parseHTML('<html><body><p id="question">Private prompt, never shared</p><p id="first">First answer</p><p id="chosen">A synthetic answer.</p><input value="pairing-secret"></body></html>');
  const answerElement = document.getElementById('chosen');
  // Capture handlers to exercise the explicit activation boundary without
  // launching a browser or pretending synthetic DOM events are trusted.
  const originalCreate = document.createElement.bind(document);
  const handlers = new Map();
  document.createElement = (...args) => {
    const element = originalCreate(...args);
    element.addEventListener = (name, callback) => handlers.set(element, callback);
    return element;
  };
  const click = (action, isTrusted = true) => {
    const event = { isTrusted, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    return { event, result: handlers.get(action)(event) };
  };
  return { document, answerElement, click };
}

test('native action contains only a canonical selected-turn ID, with no automatic handoff', () => {
  const { answerElement, click } = fixture();
  let sends = 0;
  const action = shareResponseAction({ turnId: turnId.toUpperCase(), answerElement }, {
    localLabNativeCapabilities: { shareResponse: true }, navigator: { share: () => sends++ },
  });
  assert.equal(action.tagName, 'A');
  assert.equal(action.getAttribute('href'), 'local-lab-share://response/' + turnId);
  assert.equal(answerElement.getAttribute('data-share-response'), turnId);
  assert.equal(action.textContent, 'Share answer…');
  assert.doesNotMatch(action.outerHTML, /synthetic|Private|secret|First answer/);
  assert.equal(sends, 0);
  assert.equal(click(action, false).event.defaultPrevented, true);
  assert.equal(click(action).event.defaultPrevented, false);
  answerElement.hidden = true;
  assert.equal(click(action).event.defaultPrevented, true);
  assert.equal(sends, 0);
});

test('browser share reads the current single answer on an explicit trusted click', async () => {
  const { answerElement, click } = fixture();
  const shared = [];
  const action = shareResponseAction({ turnId, answerElement }, { navigator: { share: async data => shared.push(data) } });
  assert.equal(action.tagName, 'BUTTON');
  assert.equal(action.getAttribute('type'), 'button');
  assert.equal(action.hasAttribute('href'), false);
  assert.equal(shared.length, 0);
  await click(action, false).result;
  assert.equal(shared.length, 0);
  answerElement.textContent = 'Updated synthetic answer.';
  await click(action).result;
  assert.deepEqual(shared, [{ text: 'Updated synthetic answer.' }]);
  assert.equal(answerElement.hasAttribute('data-share-response'), false);
});

test('unsupported web sharing offers clearly labeled copy and performs no automatic copy', async () => {
  const { answerElement, click } = fixture();
  const copied = [];
  const action = shareResponseAction({ turnId, answerElement }, { navigator: { clipboard: { writeText: async text => copied.push(text) } } });
  assert.equal(action.textContent, 'Copy answer');
  assert.equal(copied.length, 0);
  await click(action, false).result;
  assert.equal(copied.length, 0);
  await click(action).result;
  assert.deepEqual(copied, ['A synthetic answer.']);
  assert.equal(action.textContent, 'Copied answer');
});

test('a share API that cannot share text falls back to labeled copy without probing private text', () => {
  const { answerElement } = fixture();
  const detected = [];
  const action = shareResponseAction({ turnId, answerElement }, { navigator: {
    share: () => { throw Error('must not share'); },
    canShare: data => { detected.push(data); return false; },
    clipboard: { writeText: async () => {} },
  } });
  assert.equal(action.textContent, 'Copy answer');
  assert.deepEqual(detected, [{ text: 'Local Lab answer' }]);
});

test('cancelling web share never copies or launches a fallback; genuine failure is visible and retryable', async () => {
  const { answerElement, click } = fixture();
  let calls = 0, copies = 0;
  const action = shareResponseAction({ turnId, answerElement }, { navigator: {
    share: async () => { calls++; throw calls === 1 ? new DOMException('cancelled', 'AbortError') : Error('unsupported'); },
    clipboard: { writeText: async () => copies++ },
  } });
  await click(action).result;
  assert.equal(action.textContent, 'Share answer…');
  assert.equal(action.disabled, false);
  await click(action).result;
  assert.equal(action.textContent, 'Could not share answer');
  assert.equal(action.disabled, false);
  assert.equal(copies, 0);
});

test('missing capabilities, invalid UUIDs, blank or oversized text omit the action', () => {
  const { answerElement } = fixture();
  const native = { localLabNativeCapabilities: { shareResponse: true } };
  assert.equal(shareResponseAction({ turnId, answerElement }, {}), null);
  assert.equal(shareResponseAction({ turnId, answerElement }, { localLabNativeCapabilities: { shareResponse: 'true' } }), null);
  for (const invalid of ['x', turnId + '?text=private', turnId + '/extra', '<script>', null]) assert.equal(shareResponseAction({ turnId: invalid, answerElement }, native), null);
  answerElement.textContent = '   ';
  assert.equal(shareResponseAction({ turnId, answerElement }, native), null);
  answerElement.textContent = 'x'.repeat(MAX_SHARED_RESPONSE_LENGTH + 1);
  assert.equal(shareResponseAction({ turnId, answerElement }, native), null);
});

test('sharing rejects detached, hidden and oversized answers at activation', async () => {
  const { document, answerElement, click } = fixture();
  const shared = [];
  const action = shareResponseAction({ turnId, answerElement }, { navigator: { share: async data => shared.push(data) } });
  answerElement.hidden = true;
  await click(action).result;
  answerElement.hidden = false;
  const parent = document.createElement('section');
  parent.setAttribute('aria-hidden', 'true');
  document.body.append(parent); parent.append(answerElement);
  await click(action).result;
  parent.removeAttribute('aria-hidden');
  answerElement.textContent = 'x'.repeat(MAX_SHARED_RESPONSE_LENGTH + 1);
  await click(action).result;
  answerElement.textContent = 'Visible answer';
  answerElement.remove();
  await click(action).result;
  assert.deepEqual(shared, []);
  assert.equal(displayedResponseText(answerElement), null);
});

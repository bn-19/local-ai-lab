// One small set of state components used across the app (redesign phase 7):
// empty, loading (skeletons where content is expected, never a spinner),
// error (the real error and a retry), cancelled, and the offline banner.
// Every text is set with textContent through element(); callers pass the
// companion's own error message, never a guess.
import { element as el } from './dashboard.js';

/** Nothing here yet: a title, one line of help and at most one action. */
export function emptyState({ title, body = '', action = null, headingLevel = 2 } = {}) {
  return el('section', { class: 'state state-empty', 'data-state': 'empty' },
    el('h' + headingLevel, { class: 'state-title' }, title),
    body ? el('p', { class: 'state-body' }, body) : null,
    action ? el('div', { class: 'state-actions' }, action) : null);
}

/**
 * Content on its way: grey placeholder lines in the shape of what is coming,
 * with a screen-reader label. lines: how many placeholder rows.
 */
export function loadingState({ label = 'Loading…', lines = 3, kind = 'lines' } = {}) {
  const rows = Array.from({ length: Math.max(1, Math.min(8, lines)) }, () =>
    el('span', { class: 'skeleton-line', 'data-kind': kind, 'aria-hidden': 'true' }));
  return el('div', { class: 'state state-loading', 'data-state': 'loading', role: 'status', 'aria-busy': 'true' },
    el('span', { class: 'sr-only' }, label), ...rows);
}

/**
 * Something failed: what failed, the real error, and Try again. onRetry may
 * return a promise; while it runs the button says so, and a new failure
 * replaces the error text (the caller usually re-renders on success).
 */
export function errorState({ title = 'Something went wrong', error = '', onRetry = null, retryLabel = 'Try again', headingLevel = 2 } = {}) {
  const message = el('p', { class: 'state-body state-error-text' }, messageOf(error));
  const retry = onRetry ? el('button', { type: 'button', class: 'secondary' }, retryLabel) : null;
  const element = el('section', { class: 'state state-error', 'data-state': 'error', role: 'alert' },
    el('h' + headingLevel, { class: 'state-title' }, title), message, retry ? el('div', { class: 'state-actions' }, retry) : null);
  retry?.addEventListener('click', async () => {
    if (retry.disabled) return;
    retry.disabled = true; retry.textContent = 'Trying again…';
    try { await onRetry(); }
    catch (failure) { message.textContent = messageOf(failure); }
    finally { if (retry.isConnected) { retry.disabled = false; retry.textContent = retryLabel; } }
  });
  return element;
}

/** Stopped by the person: says so plainly, with an optional way to start again. */
export function cancelledState({ title = 'Stopped', body = 'Nothing was changed.', onRetry = null, retryLabel = 'Start again', headingLevel = 2 } = {}) {
  const retry = onRetry ? el('button', { type: 'button', class: 'secondary', onClick: () => onRetry() }, retryLabel) : null;
  return el('section', { class: 'state state-cancelled', 'data-state': 'cancelled', role: 'status' },
    el('h' + headingLevel, { class: 'state-title' }, title), body ? el('p', { class: 'state-body' }, body) : null,
    retry ? el('div', { class: 'state-actions' }, retry) : null);
}

const messageOf = error => String(error?.message ?? error ?? '').trim() || 'No details were reported.';

/**
 * The companion stopped answering: a banner over the content with the real
 * error and Retry. show(error) / hide(); onRetry runs the check again and
 * returns a promise that rejects while the Mac is still unreachable.
 */
export function offlineBanner({ onRetry = async () => {} } = {}) {
  const detail = el('span', { class: 'offline-detail' });
  const retry = el('button', { type: 'button', class: 'secondary' }, 'Retry');
  const element = el('div', { class: 'offline-banner', role: 'alert', hidden: true, 'aria-labelledby': 'offline-title' },
    el('div', { class: 'offline-text' }, el('strong', { id: 'offline-title' }, 'Your Mac isn’t responding'),
      el('span', {}, 'Local Lab on your Mac stopped answering. Your chats and models are safe there. '), detail), retry);
  let checking = false;
  retry.addEventListener('click', async () => {
    if (checking) return;
    checking = true; retry.disabled = true; retry.textContent = 'Checking…';
    try { await onRetry(); }
    catch (error) { detail.textContent = messageOf(error); }
    finally { checking = false; retry.disabled = false; retry.textContent = 'Retry'; }
  });
  return {
    element,
    // Polls repeat the same error every few seconds: rewrite the alert only
    // when its text changes so screen readers do not announce it again.
    show(error) {
      const text = error ? messageOf(error) : '';
      if (detail.textContent !== text) detail.textContent = text;
      if (element.hidden) element.hidden = false;
    },
    hide() { element.hidden = true; detail.textContent = ''; },
    shown: () => !element.hidden,
  };
}

/**
 * Decides from background polls whether the paired Mac is offline. Only
 * failures where the companion did not answer (network/timeout) count, and
 * only `threshold` in a row: one slow poll while the Mac is busy is not
 * offline. An HTTP error means the companion answered: it is an error to
 * show, not offline. Returns { offline, error } where error is the HTTP
 * error message to show ('' when none).
 */
export function reachabilityTracker({ threshold = 2 } = {}) {
  let failures = 0;
  return {
    succeeded() { failures = 0; return { offline: false, error: '' }; },
    failed(event = {}) {
      if (event.network) { failures++; return { offline: failures >= threshold, error: '' }; }
      failures = 0;
      return { offline: false, error: messageOf(event.error) };
    },
    get failures() { return failures; },
  };
}

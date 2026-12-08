const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_SHARED_RESPONSE_LENGTH = 100000;

/** Read this displayed answer alone. Never use the full chat, stored history,
 * HTML, prompts or pairing credentials as the sharing payload. */
export function displayedResponseText(answerElement) {
  if (!answerElement?.isConnected || answerElement.hidden ||
      answerElement.closest('[hidden], [aria-hidden="true"]')) return null;
  if (typeof answerElement.checkVisibility === 'function' &&
      !answerElement.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
  const text = answerElement.innerText;
  return typeof text === 'string' && text.trim() && text.length <= MAX_SHARED_RESPONSE_LENGTH ? text : null;
}

/** Append the returned action beside (never inside) answerElement. Native uses
 * an ID-only link intercepted by the trusted WKWebView. Browser fallbacks act
 * only on a genuine user click; there is no background send, automatic app
 * choice, network request, or automatic copy after a cancelled share sheet.
 * environment is injectable for Node-only tests; production omits it.
 */
export function shareResponseAction({ turnId, answerElement }, environment = globalThis) {
  if (typeof turnId !== 'string' || !uuid.test(turnId) || !answerElement?.ownerDocument) return null;
  // Rendering can precede attachment; native/browser activation rechecks the
  // connected, visible element. Never attach an action to an empty answer.
  const initial = answerElement.innerText;
  if (typeof initial !== 'string' || !initial.trim() || initial.length > MAX_SHARED_RESPONSE_LENGTH) return null;
  const id = turnId.toLowerCase();
  const native = environment.localLabNativeCapabilities?.shareResponse === true;
  const navigator = environment.navigator;
  let webShare = typeof navigator?.share === 'function';
  if (webShare && typeof navigator.canShare === 'function') {
    try { webShare = navigator.canShare({ text: 'Local Lab answer' }) === true; }
    catch { webShare = false; }
  }
  const copy = typeof navigator?.clipboard?.writeText === 'function';
  if (!native && !webShare && !copy) return null;
  const action = answerElement.ownerDocument.createElement(native ? 'a' : 'button');
  action.className = 'text-button';
  action.textContent = native || webShare ? 'Share answer…' : 'Copy answer';
  action.setAttribute('aria-label', action.textContent);
  if (native) {
    answerElement.setAttribute('data-share-response', id);
    action.setAttribute('href', 'local-lab-share://response/' + id);
    action.addEventListener('click', event => {
      if (!event.isTrusted || !displayedResponseText(answerElement)) event.preventDefault();
    });
    return action;
  }
  action.setAttribute('type', 'button');
  action.addEventListener('click', async event => {
    if (!event.isTrusted || action.disabled) return;
    const text = displayedResponseText(answerElement);
    if (text === null) return;
    action.disabled = true;
    try {
      if (webShare) await navigator.share({ text });
      else {
        await navigator.clipboard.writeText(text);
        action.textContent = 'Copied answer';
      }
    } catch (error) {
      if (error?.name !== 'AbortError') action.textContent = webShare ? 'Could not share answer' : 'Could not copy answer';
    } finally {
      action.disabled = false;
    }
  });
  return action;
}

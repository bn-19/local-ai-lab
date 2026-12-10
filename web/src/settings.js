// Settings modal (native <dialog>) and the appearance preference.
// The dialog markup lives in index.html; this module adds behaviour only.

export const APPEARANCE_KEY = 'local-lab-appearance';
const APPEARANCES = ['system', 'light', 'dark'];

export function normalizeAppearance(value) { return APPEARANCES.includes(value) ? value : 'system'; }

// System leaves the attribute off so the prefers-color-scheme tokens apply.
export function applyAppearance(value, root = document.documentElement) {
  const appearance = normalizeAppearance(value);
  if (appearance === 'system') root.removeAttribute('data-appearance');
  else root.setAttribute('data-appearance', appearance);
  return appearance;
}
export function readAppearance(storage = globalThis.localStorage) {
  try { return normalizeAppearance(storage?.getItem(APPEARANCE_KEY)); } catch { return 'system'; }
}
export function saveAppearance(value, storage = globalThis.localStorage) {
  const appearance = normalizeAppearance(value);
  try { if (appearance === 'system') storage?.removeItem(APPEARANCE_KEY); else storage?.setItem(APPEARANCE_KEY, appearance); } catch { /* keep for this page only */ }
  return appearance;
}

const FOCUSABLE = 'button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
function focusables(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter(node =>
    !node.disabled && !node.closest('[hidden]') && node.getAttribute('tabindex') !== '-1' && !node.closest('[inert]'));
}

/**
 * Tabs follow the ARIA tabs pattern (roving tabindex, arrow keys, Home/End).
 * Focus stays inside while open, Escape and the backdrop close it, and focus
 * returns to the control that opened it, or to the first usable element from
 * fallbackFocus() when that control is now inert or hidden.
 */
// A control can return focus only while it is connected, enabled and not
// inside an inert or hidden subtree (the phone slide-over is inert once closed).
function canTakeFocus(node) {
  if (!node?.isConnected || typeof node.focus !== 'function' || node.disabled) return false;
  if (node.closest?.('[inert], [hidden]')) return false;
  if (typeof node.checkVisibility === 'function' && !node.checkVisibility()) return false;
  return true;
}

export function settingsDialog(dialog, { onOpen = () => {}, onClose = () => {}, onSelect = () => {}, fallbackFocus = () => [] } = {}) {
  const tabs = [...dialog.querySelectorAll('[role=tab]')];
  const panelFor = tab => dialog.querySelector('#' + tab.getAttribute('aria-controls'));
  let opener = null, current = tabs[0]?.dataset.tab;
  const isOpen = () => dialog.hasAttribute('open');
  function select(name, { focus = false } = {}) {
    const target = tabs.find(tab => tab.dataset.tab === name && !tab.hidden) || tabs[0];
    for (const tab of tabs) {
      const active = tab === target;
      tab.setAttribute('aria-selected', String(active));
      tab.setAttribute('tabindex', active ? '0' : '-1');
      panelFor(tab).hidden = !active;
    }
    current = target.dataset.tab;
    onSelect(current);
    if (focus) target.focus();
    return current;
  }
  function open(name = current, { from = document.activeElement } = {}) {
    if (!isOpen()) opener = from && from !== document.body ? from : null;
    select(name);
    if (!isOpen()) {
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    }
    onOpen(current);
    dialog.querySelector('[role=tab][aria-selected=true]')?.focus();
  }
  function finish() {
    const target = opener; opener = null;
    onClose(current);
    if (!target) return;
    // The opener may now sit in a closed slide-over: fall back in order.
    [target, ...fallbackFocus()].find(canTakeFocus)?.focus();
  }
  // returnFocus: false when the caller moves focus somewhere else (navigation).
  function close({ returnFocus = true } = {}) {
    if (!isOpen()) return;
    if (!returnFocus) opener = null;
    if (typeof dialog.close === 'function') dialog.close();
    else { dialog.removeAttribute('open'); finish(); }
  }
  // Native close (button, Escape via cancel, form method=dialog) ends here.
  dialog.addEventListener('close', finish);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
  dialog.querySelector('.settings-close')?.addEventListener('click', () => close());
  for (const tab of tabs) tab.addEventListener('click', () => select(tab.dataset.tab, { focus: true }));
  dialog.querySelector('[role=tablist]')?.addEventListener('keydown', event => {
    const visible = tabs.filter(tab => !tab.hidden);
    const index = visible.findIndex(tab => tab.dataset.tab === current);
    const next = { ArrowDown: index + 1, ArrowRight: index + 1, ArrowUp: index - 1, ArrowLeft: index - 1, Home: 0, End: visible.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(visible[(next + visible.length) % visible.length].dataset.tab, { focus: true });
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key !== 'Tab') return;
    const nodes = focusables(dialog);
    if (!nodes.length) { event.preventDefault(); return; }
    const first = nodes[0], last = nodes.at(-1);
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (active === last || !dialog.contains(active))) { event.preventDefault(); first.focus(); }
  });
  return { open, close, select, isOpen, current: () => current };
}

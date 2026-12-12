// Settings › Cloud API cost prices recorded local token counts at published rates.
// The companion supplies aggregate counts for the current workspace.
import { element as el } from './dashboard.js';
import { loadingState, errorState } from './states.js';

export const SIZE_KEY = 'local-lab-savings-size';
export const SIZES = [['mid', 'General-purpose models'], ['small', 'Lower-priced options']];
export const PRODUCTS = ['Claude', 'ChatGPT'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LOCAL_COST = 'Mac and electricity costs are excluded.';
const PRICING = 'The figures use standard, uncached text API list prices and exclude subscription plans and discounts.';
const CAVEAT = 'The same text can use a different number of tokens with another model, and its replies can differ.';

/** "2026-12-11" as "Dec 11, 2026", read without a time zone shift. */
export function checkedDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''));
  if (!match || !MONTHS[Number(match[2]) - 1]) return 'date not recorded';
  return `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}`;
}
/** "$1,234.56", "under $0.01" or "$0.00", matching lib/usage-meter.mjs. */
export function formatUsd(usd) {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.005) return 'under $0.01';
  return '$' + (Math.round(usd * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
const count = n => (Number.isFinite(n) ? n : 0).toLocaleString('en-US');
const price = n => '$' + Number(n).toFixed(2);
const replies = n => `${count(n)} ${n === 1 ? 'reply' : 'replies'}`;

/** "About $12.01" or "Less than $0.01": never more precise than an estimate can be. */
function costAmount(usd) {
  return Number.isFinite(usd) && usd > 0 && usd < 0.005 ? 'Less than $0.01' : 'About ' + formatUsd(usd);
}
/** The headline for one period, or a plain line when that period has no recorded usage. */
export function costLine(usd, period) {
  const when = period === 'month' ? 'This month' : 'All time';
  return `${when}: ${usd == null ? 'no recorded usage' : costAmount(usd)}`;
}
/** One cloud price as shown in the breakdown, flagged when it could not be re-checked. */
export function priceLine(basis) {
  const line = `${basis.model} (${basis.provider}): ${price(basis.inputPerMillion)} per million tokens in, ${price(basis.outputPerMillion)} per million tokens out, pay-as-you-go API price checked ${checkedDate(basis.checked)}.`;
  const assumption = basis.note ? ' ' + basis.note : '';
  const warning = basis.verified === true ? '' : ' Unverified: this price could not be confirmed on the provider’s page.';
  return line + assumption + warning;
}
/** What was counted: replies and tokens from runs recorded on this Mac. */
export function usageLine(periods = {}) {
  const month = periods.month ?? {}, all = periods.allTime ?? {};
  const monthText = month.replies > 0
    ? `This month: ${replies(month.replies)}, ${count(month.inputTokens)} tokens in and ${count(month.outputTokens)} tokens out.`
    : 'This month: no recorded replies yet.';
  return `${monthText} In total: ${replies(all.replies ?? 0)}, ${count(all.inputTokens)} tokens in and ${count(all.outputTokens)} tokens out. Counted from local replies still in this workspace. Restored replies are excluded.`;
}

/**
 * Everything the Cloud API cost tab shows, as plain data: one card per product
 * (Claude, ChatGPT) at the chosen model size, and the breakdown.
 */
export function costView(data, size = 'mid') {
  const savings = data?.savings ?? {};
  const comparisons = savings.comparisons ?? [];
  const chosen = SIZES.some(([value]) => value === size) ? size : 'mid';
  const cards = PRODUCTS.map(product => {
    const found = comparisons.find(item => item.basis?.product === product && item.basis?.size === chosen);
    if (!found) return { product, missing: true, text: 'No checked price for a similar model.' };
    const { basis, saved = {} } = found;
    return {
      product, basis, verified: basis.verified === true,
      month: costLine(saved.month, 'month'), total: costLine(saved.allTime, 'allTime'),
      compared: `${basis.model} standard text API`,
    };
  });
  return {
    empty: savings.hasUsage !== true,
    size: chosen,
    cards,
    usage: savings.hasUsage === true ? usageLine(data?.periods) : 'No local replies with recorded usage yet.',
    estimatedCounts: (data?.periods?.allTime?.estimatedReplies ?? 0) > 0,
    prices: cards.filter(card => card.basis).map(card => ({ text: priceLine(card.basis), source: card.basis.source })),
    localCost: LOCAL_COST,
    pricing: PRICING,
    caveat: CAVEAT,
  };
}

function readSize(storage) { try { return storage?.getItem(SIZE_KEY) || 'mid'; } catch { return 'mid'; } }
function saveSize(storage, value) { try { storage?.setItem(SIZE_KEY, value); } catch { /* this page only */ } }

export function usagePanel(api, { available = () => true, storage = globalThis.localStorage } = {}) {
  const intro = el('p', { class: 'settings-note savings-intro' },
    'Estimated cloud API cost for recorded tokens from local replies kept in this workspace. ', PRICING);
  const radios = SIZES.map(([value, label]) => el('label', {}, el('input', { type: 'radio', name: 'savings-size', value }), el('span', {}, label)));
  const sizeChoice = el('fieldset', { class: 'settings-row savings-size' }, el('legend', {}, 'Compare with'), el('div', { class: 'segmented' }, radios));
  const cards = el('div', { class: 'savings-cards' });
  const empty = el('p', { class: 'savings-empty', hidden: true },
    'No recorded usage yet. The estimate appears after a local model replies here.');
  const usage = el('span', {});
  const estimated = el('p', { class: 'settings-note usage-estimated', hidden: true },
    'Some replies use an estimate of one token per four characters, because the local model did not report a count.');
  const prices = el('ul', { class: 'savings-prices' });
  const facts = el('dl', { class: 'settings-facts savings-facts' },
    el('dt', {}, 'Usage counted'), el('dd', {}, usage, estimated),
    el('dt', {}, 'Cloud prices used'), el('dd', {}, prices),
    el('dt', {}, 'Local costs'), el('dd', {}, LOCAL_COST),
    el('dt', {}, 'Keep in mind'), el('dd', {}, CAVEAT));
  const breakdown = el('section', { class: 'settings-section savings-breakdown', 'aria-labelledby': 'savings-breakdown-title' },
    el('h4', { id: 'savings-breakdown-title', class: 'settings-section-title' }, 'Estimate: how it was worked out'), facts);
  const unavailable = el('p', { class: 'settings-note', hidden: true }, 'Connect your Mac to see this estimate.');
  const stateSlot = el('div', { class: 'usage-state', hidden: true });
  const body = el('div', { class: 'usage-body', hidden: true }, intro, sizeChoice, empty, cards, breakdown);
  const element = el('div', { class: 'usage-panel' }, unavailable, stateSlot, body);
  let data = null, requestSequence = 0;

  function card(view) {
    if (view.missing) return el('article', { class: 'savings-card' }, el('h4', { class: 'savings-product' }, view.product), el('p', { class: 'settings-note' }, view.text));
    return el('article', { class: 'savings-card', 'data-product': view.product },
      el('h4', { class: 'savings-product' }, view.product, ' ', el('span', { class: 'savings-label' }, 'Estimate')),
      el('p', { class: 'savings-headline' }, view.month),
      el('p', { class: 'savings-total' }, view.total),
      el('p', { class: 'settings-note' }, view.compared),
      view.verified ? null : el('p', { class: 'settings-note savings-unverified' }, 'Price unverified'));
  }
  function render() {
    const ready = Boolean(data) && available();
    unavailable.hidden = available();
    body.hidden = !ready;
    stateSlot.hidden = ready || !available();
    if (!ready) return;
    const view = costView(data, readSize(storage));
    for (const label of radios) { const input = label.querySelector('input'); input.checked = input.value === view.size; }
    empty.hidden = !view.empty;
    cards.hidden = view.empty;
    cards.replaceChildren(...(view.empty ? [] : view.cards.map(card)));
    usage.textContent = view.usage;
    estimated.hidden = !view.estimatedCounts;
    prices.replaceChildren(...view.prices.map(item => el('li', {}, item.text, ' ',
      el('a', { href: item.source, target: '_blank', rel: 'noopener noreferrer' }, 'Price source'))));
  }
  function clear() {
    requestSequence++;
    data = null;
    cards.replaceChildren();
    prices.replaceChildren();
    usage.textContent = '';
    estimated.hidden = true;
    stateSlot.replaceChildren();
    render();
  }
  api.onWorkspaceChange?.(clear);
  async function load() {
    if (!available()) { clear(); return null; }
    const sequence = ++requestSequence, workspace = api.workspaceGeneration;
    const current = () => sequence === requestSequence && workspace === api.workspaceGeneration && available();
    if (!data) stateSlot.replaceChildren(loadingState({ label: 'Loading usage…', lines: 2 }));
    render();
    try {
      const result = await api.get('/api/usage/cloud-cost');
      if (!current()) return null;
      data = result;
      stateSlot.replaceChildren();
    } catch (error) {
      if (!current()) return null;
      data = null;
      stateSlot.replaceChildren(errorState({ title: 'Cloud API cost couldn’t be loaded', error, onRetry: () => load(), headingLevel: 4 }));
    }
    render();
    return data;
  }
  sizeChoice.addEventListener('change', event => { if (event.target?.name === 'savings-size') { saveSize(storage, event.target.value); render(); } });
  render();
  return { element, load };
}

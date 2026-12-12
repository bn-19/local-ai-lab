// Settings › Savings: an estimate of the money saved by running chats on this
// Mac instead of paying for similar usage of Claude or ChatGPT at their
// pay-as-you-go API prices. The figures come from GET /api/usage/cloud-cost,
// which reads token counts recorded on chats saved on this Mac. Every amount
// is labelled as an estimate, and with no recorded usage the panel says so
// instead of showing $0 as a saving.
import { element as el } from './dashboard.js';
import { loadingState, errorState } from './states.js';

export const SIZE_KEY = 'local-lab-savings-size';
export const SIZES = [['mid', 'Mid-tier models'], ['small', 'Small, fast models']];
export const PRODUCTS = ['Claude', 'ChatGPT'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LOCAL_COST = 'None. The electricity this Mac uses is not measured, so it is not subtracted, and the real saving is lower by that cost.';
const PRICING = 'Compared with pay-as-you-go API prices for similar usage, not subscription plans.';
const CAVEAT = 'A cloud model would not give the same answers, and cloud models count tokens differently, so the same text can be more or fewer tokens there.';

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
export function savedAmount(usd) {
  return Number.isFinite(usd) && usd > 0 && usd < 0.005 ? 'Less than $0.01' : 'About ' + formatUsd(usd);
}
/** The headline for one period, or a plain line when that period has no recorded usage. */
export function savedLine(usd, period) {
  const when = period === 'month' ? 'this month' : 'in total';
  if (usd == null) return `No recorded usage ${when} yet`;
  return `${savedAmount(usd)} saved ${when}`;
}
/** One cloud price as shown in the breakdown, flagged when it could not be re-checked. */
export function priceLine(basis) {
  const line = `${basis.model} (${basis.provider}): ${price(basis.inputPerMillion)} per million tokens in, ${price(basis.outputPerMillion)} per million tokens out, pay-as-you-go API price checked ${checkedDate(basis.checked)}.`;
  return basis.verified === true ? line : line + ' Unverified: this price could not be confirmed on the provider’s page.';
}
/** What was counted: replies and tokens from runs recorded on this Mac. */
export function usageLine(periods = {}) {
  const month = periods.month ?? {}, all = periods.allTime ?? {};
  const monthText = month.replies > 0
    ? `This month: ${replies(month.replies)}, ${count(month.inputTokens)} tokens in and ${count(month.outputTokens)} tokens out.`
    : 'This month: no recorded replies yet.';
  return `${monthText} In total: ${replies(all.replies ?? 0)}, ${count(all.inputTokens)} tokens in and ${count(all.outputTokens)} tokens out. Counted from replies a local model gave on this Mac.`;
}

/**
 * Everything the Savings tab shows, as plain data: one card per product
 * (Claude, ChatGPT) at the chosen model size, and the breakdown.
 */
export function savingsView(data, size = 'mid') {
  const savings = data?.savings ?? {};
  const comparisons = savings.comparisons ?? [];
  const chosen = SIZES.some(([value]) => value === size) ? size : 'mid';
  const cards = PRODUCTS.map(product => {
    const found = comparisons.find(item => item.basis?.product === product && item.basis?.size === chosen);
    if (!found) return { product, missing: true, text: 'No checked price for a similar model.' };
    const { basis, saved = {} } = found;
    return {
      product, basis, verified: basis.verified === true,
      month: savedLine(saved.month, 'month'), total: savedLine(saved.allTime, 'allTime'),
      compared: `Compared with ${basis.model} API prices`,
    };
  });
  return {
    empty: savings.hasUsage !== true,
    size: chosen,
    cards,
    usage: savings.hasUsage === true ? usageLine(data?.periods) : 'No replies recorded on this Mac yet.',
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
    'Estimate of the money saved by running chats on this Mac instead of paying for similar usage of Claude or ChatGPT. ', PRICING);
  const radios = SIZES.map(([value, label]) => el('label', {}, el('input', { type: 'radio', name: 'savings-size', value }), el('span', {}, label)));
  const sizeChoice = el('fieldset', { class: 'settings-row savings-size' }, el('legend', {}, 'Compare with'), el('div', { class: 'segmented' }, radios));
  const cards = el('div', { class: 'savings-cards' });
  const empty = el('p', { class: 'savings-empty', hidden: true },
    'No recorded usage yet. Once a local model answers in a chat on this Mac, the estimate appears here.');
  const usage = el('span', {});
  const estimated = el('p', { class: 'settings-note usage-estimated', hidden: true },
    'Some replies use an estimate of one token per four characters, because the local model did not report a count.');
  const prices = el('ul', { class: 'savings-prices' });
  const facts = el('dl', { class: 'settings-facts savings-facts' },
    el('dt', {}, 'Usage counted'), el('dd', {}, usage, estimated),
    el('dt', {}, 'Cloud prices used'), el('dd', {}, prices),
    el('dt', {}, 'Local cost counted'), el('dd', {}, LOCAL_COST),
    el('dt', {}, 'Keep in mind'), el('dd', {}, CAVEAT));
  const breakdown = el('section', { class: 'settings-section savings-breakdown', 'aria-labelledby': 'savings-breakdown-title' },
    el('h4', { id: 'savings-breakdown-title', class: 'settings-section-title' }, 'Estimate: how it was worked out'), facts);
  const unavailable = el('p', { class: 'settings-note', hidden: true }, 'Connect your Mac to see this estimate.');
  const stateSlot = el('div', { class: 'usage-state', hidden: true });
  const body = el('div', { class: 'usage-body', hidden: true }, intro, sizeChoice, empty, cards, breakdown);
  const element = el('div', { class: 'usage-panel' }, unavailable, stateSlot, body);
  let data = null;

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
    const view = savingsView(data, readSize(storage));
    for (const label of radios) { const input = label.querySelector('input'); input.checked = input.value === view.size; }
    empty.hidden = !view.empty;
    cards.hidden = view.empty;
    cards.replaceChildren(...(view.empty ? [] : view.cards.map(card)));
    usage.textContent = view.usage;
    estimated.hidden = !view.estimatedCounts;
    prices.replaceChildren(...view.prices.map(item => el('li', {}, item.text, ' ',
      el('a', { href: item.source, target: '_blank', rel: 'noopener noreferrer' }, 'Price source'))));
  }
  async function load() {
    if (!available()) { data = null; render(); return null; }
    if (!data) { stateSlot.replaceChildren(loadingState({ label: 'Loading usage…', lines: 2 })); }
    render();
    try {
      data = await api.get('/api/usage/cloud-cost');
      stateSlot.replaceChildren();
    } catch (error) {
      data = null;
      stateSlot.replaceChildren(errorState({ title: 'Savings couldn’t be loaded', error, onRetry: () => load(), headingLevel: 4 }));
    }
    render();
    return data;
  }
  sizeChoice.addEventListener('change', event => { if (event.target?.name === 'savings-size') { saveSize(storage, event.target.value); render(); } });
  render();
  return { element, load };
}

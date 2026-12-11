// Settings › General › Cloud price comparison: roughly what the tokens processed
// on this Mac would have cost at a paid cloud API's list prices. The totals
// come from GET /api/usage/cloud-cost, which reads chats saved on this Mac.
import { element as el } from './dashboard.js';
import { loadingState, errorState } from './states.js';

export const BASIS_KEY = 'local-lab-cloud-basis';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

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
const tokens = n => (Number.isFinite(n) ? n : 0).toLocaleString('en-US') + ' tokens';
const price = n => '$' + Number(n).toFixed(2);

/** The one-line summary: "About $X at <model> list prices (checked <date>)". */
export function costLine(usd, basis) {
  if (!basis) return 'No checked price is available to compare with.';
  return `About ${formatUsd(usd)} at ${basis.model} list prices (checked ${checkedDate(basis.checked)})`;
}

function readBasis(storage) { try { return storage?.getItem(BASIS_KEY) || ''; } catch { return ''; } }
function saveBasis(storage, id) { try { storage?.setItem(BASIS_KEY, id); } catch { /* this page only */ } }

export function usagePanel(api, { available = () => true, storage = globalThis.localStorage } = {}) {
  const headline = el('p', { class: 'usage-headline' });
  const facts = el('dl', { class: 'settings-facts usage-periods' });
  const estimated = el('p', { class: 'settings-note usage-estimated', hidden: true },
    'Some replies use an estimate of one token per four characters, because the local model did not report a count.');
  const select = el('select', { id: 'usage-basis' });
  const basisNote = el('small', { class: 'muted usage-basis-note' });
  const source = el('a', { class: 'usage-source', target: '_blank', rel: 'noopener noreferrer' }, 'Price source');
  const note = el('p', { class: 'settings-note usage-note' });
  const unavailable = el('p', { class: 'settings-note', hidden: true }, 'Connect your Mac to see this comparison.');
  const stateSlot = el('div', { class: 'usage-state', hidden: true });
  const body = el('div', { class: 'usage-body', hidden: true }, headline, facts, estimated,
    el('div', { class: 'settings-row' }, el('label', { for: select.id }, el('strong', {}, 'Compare with')), select, basisNote),
    source, note);
  const element = el('section', { class: 'settings-section usage-panel', 'aria-labelledby': 'settings-usage-title' },
    el('h4', { id: 'settings-usage-title', class: 'settings-section-title' }, 'Cloud price comparison'),
    unavailable, stateSlot, body);
  let data = null, loading = false;

  function render() {
    const ready = Boolean(data) && available();
    unavailable.hidden = available();
    body.hidden = !ready;
    stateSlot.hidden = ready || !available();
    if (!ready) return;
    const { basis, bases = [], periods = {}, note: explanation = '' } = data;
    headline.textContent = costLine(periods.allTime?.usd, basis);
    facts.replaceChildren(...[['Today', periods.today], ['This month', periods.month], ['All time', periods.allTime]]
      .flatMap(([label, period]) => [el('dt', {}, label), el('dd', {}, `${formatUsd(period?.usd)} · ${tokens((period?.inputTokens ?? 0) + (period?.outputTokens ?? 0))}`)]));
    estimated.hidden = !(periods.allTime?.estimatedReplies > 0);
    select.replaceChildren(...bases.map(item => el('option', { value: item.id, selected: item.id === basis?.id },
      `${item.model} · ${item.provider}`)));
    select.disabled = loading;
    basisNote.textContent = basis ? `${price(basis.inputPerMillion)} input and ${price(basis.outputPerMillion)} output per million tokens, list price. ${basis.note ?? ''}`.trim() : '';
    source.hidden = !basis?.source;
    if (basis?.source) source.setAttribute('href', basis.source);
    note.textContent = explanation;
  }
  async function load() {
    if (!available()) { data = null; render(); return null; }
    loading = true;
    if (!data) { stateSlot.replaceChildren(loadingState({ label: 'Loading usage…', lines: 2 })); }
    render();
    try {
      const chosen = readBasis(storage);
      data = await api.get('/api/usage/cloud-cost' + (chosen ? '?basis=' + encodeURIComponent(chosen) : ''));
      stateSlot.replaceChildren();
    } catch (error) {
      data = null;
      stateSlot.replaceChildren(errorState({ title: 'Usage couldn’t be loaded', error, onRetry: () => load(), headingLevel: 5 }));
    } finally { loading = false; }
    render();
    return data;
  }
  select.addEventListener('change', () => { saveBasis(storage, select.value); void load(); });
  render();
  return { element, load };
}

import { element as el, chartView, number } from './dashboard.js';
import { trendChart, trendMonthValue } from './trends.js';

// Result cards (redesign phase 4): a CSV answer shown inside the chat as a
// title, one plain summary sentence, a KPI row, a chart, a collapsible table
// and actions. Every value comes from the companion's calculation; nothing is
// computed here beyond formatting. File contents are untrusted text and are
// only ever set as textContent.

/** RFC 4180 CSV. Text that a spreadsheet would run as a formula is quoted as text. */
export function csvText(columns, rows) {
  const cell = value => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return [columns, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** Saves text as a file through a temporary link. Returns false where downloads are unavailable. */
export function downloadText(filename, text, { doc = globalThis.document, url = globalThis.URL } = {}) {
  try {
    if (typeof url?.createObjectURL !== 'function' || typeof Blob !== 'function') return false;
    const href = url.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const link = doc.createElement('a');
    link.href = href; link.download = filename; link.hidden = true;
    doc.body.append(link); link.click(); link.remove();
    setTimeout(() => url.revokeObjectURL?.(href), 0);
    return true;
  } catch { return false; }
}
const safeName = text => String(text || 'result').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'result';

function tableView(caption, columns, rows) {
  return el('table', {}, el('caption', { class: 'sr-only' }, caption),
    el('thead', {}, el('tr', {}, ...columns.map(column => el('th', { scope: 'col' }, column)))),
    el('tbody', {}, ...rows.map(row => el('tr', {}, ...row.map((value, index) => index === 0 ? el('th', { scope: 'row' }, String(value)) : el('td', {}, value))))));
}

/**
 * @param {{title: string, summary: string, kpis?: {label: string, value: string}[], chart?: Node|null,
 *   table?: {caption: string, columns: string[], rows: any[][], display?: string[][]}|null,
 *   actions?: {label: string, run: (button: HTMLButtonElement, card: object) => any, primary?: boolean, hidden?: boolean}[],
 *   note?: string, kind?: string}} input
 */
let cardCount = 0;
export function resultCard({ title, summary, kpis = [], chart = null, table = null, actions = [], note = '', kind = 'csv' }) {
  const heading = el('h3', { class: 'result-card-title', id: 'result-card-title-' + (++cardCount) + '-' + Math.random().toString(36).slice(2, 6) }, title);
  // The summary keeps the chat-answer class so Copy and the reply checks read it.
  const lead = el('p', { class: 'result-card-summary chat-answer' }, summary);
  const kpiRow = kpis.length ? el('div', { class: 'result-kpis' }, ...kpis.map((item, index) =>
    el('div', { class: index === 0 ? 'result-kpi result-kpi--lead' : 'result-kpi' }, el('small', {}, item.label), el('strong', {}, item.value)))) : null;
  const rows = table?.rows || [];
  const details = table && rows.length ? el('details', { class: 'result-table' },
    el('summary', {}, 'Show table · ' + number(rows.length) + (rows.length === 1 ? ' row' : ' rows')),
    el('div', { class: 'result-table-scroll' }, tableView(table.caption, table.columns, table.display || rows))) : null;
  const status = el('p', { class: 'result-card-status', role: 'status' });
  const buttons = actions.filter(action => !action.hidden).map(action => {
    const button = el('button', { type: 'button', class: action.primary ? 'primary' : 'secondary', 'data-action': action.id || null }, action.label);
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      try { await action.run(button, card); } catch (error) { status.textContent = error.message; }
    });
    return button;
  });
  const element = el('section', { class: 'result-card', 'data-kind': kind, 'aria-labelledby': heading.id },
    el('header', { class: 'result-card-head' }, heading), lead, kpiRow, chart ? el('div', { class: 'result-chart' }, chart) : null, details,
    note ? el('p', { class: 'result-card-note' }, note) : null,
    buttons.length ? el('div', { class: 'result-card-actions' }, ...buttons) : null, status);
  const card = {
    element, status, table,
    setStatus(text) { status.textContent = text; },
    download() {
      if (!table?.rows?.length) return false;
      return downloadText(safeName(title) + '.csv', csvText(table.columns, table.rows));
    },
  };
  return card;
}

const quarter = start => typeof start === 'string' && /^\d{4}-\d{2}/.test(start) ? `Q${Math.ceil(Number(start.slice(5, 7)) / 3)} ${start.slice(0, 4)}` : '';

/**
 * A CSV conversation answer with product leaders (lib/quarter-sales.mjs:
 * {text, leaders:[{product, units, prior}], periods:{previous,last,end}}).
 * Returns null for answers without a table.
 */
export function salesResultCard(answer, { actions = [] } = {}) {
  const leaders = Array.isArray(answer?.leaders) ? answer.leaders.filter(row => row && typeof row.product === 'string' && Number.isFinite(row.units)) : [];
  if (!leaders.length) return null;
  const label = quarter(answer.periods?.last), earlier = quarter(answer.periods?.previous);
  const top = leaders[0];
  const withPrior = leaders.filter(row => Number.isFinite(row.prior));
  const kpis = [
    { label: leaders.length > 1 ? 'Top products' : 'Top product', value: leaders.length > 1 ? leaders.length + ' tied' : top.product },
    { label: 'Net units' + (label ? ' · ' + label : ''), value: number(top.units) },
    ...(withPrior.length && Number.isFinite(top.prior) ? [{ label: 'Change from ' + (earlier || 'previous quarter'), value: (top.units - top.prior >= 0 ? '+' : '') + number(top.units - top.prior) }] : []),
  ];
  const chart = chartView({ kind: 'bar', title: 'Net units' + (label ? ' · ' + label : ''), points: leaders.map(row => ({ label: row.product, value: row.units })) });
  const columns = ['Product', 'Net units' + (label ? ' ' + label : ''), ...(withPrior.length ? ['Net units' + (earlier ? ' ' + earlier : ' previous quarter')] : [])];
  const rows = leaders.map(row => [row.product, row.units, ...(withPrior.length ? [Number.isFinite(row.prior) ? row.prior : null] : [])]);
  const display = rows.map(row => row.map((value, index) => index === 0 ? value : value === null ? 'No sales' : number(value)));
  return resultCard({ kind: 'sales', title: 'Top products' + (label ? ' · ' + label : ''), summary: answer.text, kpis, chart,
    table: { caption: 'Products and net units', columns, rows, display }, actions,
    note: 'Calculated on this Mac from the attached CSV.' });
}

const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthName = month => { const date = new Date(month + '-01T00:00:00Z'); return Number.isNaN(date.valueOf()) ? month : monthFormat.format(date); };
const exact = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 21 });

/** A monthly report (task.trendResult) as a result card. */
export function trendResultCard(task, { actions = [] } = {}) {
  const r = task?.trendResult;
  if (!r || !Array.isArray(r.months)) return null;
  const metric = r.definition?.metricLabel || 'Total';
  const observed = r.months.filter(month => month.value !== null);
  const latest = observed.at(-1);
  const change = latest ? r.comparisons?.[r.months.indexOf(latest) - 1] : null;
  const parts = [];
  if (Number.isFinite(r.total)) parts.push(`${metric} came to ${exact.format(r.total)} across ${r.months.length} ${r.months.length === 1 ? 'month' : 'months'}`);
  if (latest) parts.push(`${monthName(latest.month)} was ${exact.format(latest.value)}` + (change && change.change !== null ? `, ${change.change >= 0 ? 'up' : 'down'} ${exact.format(Math.abs(change.change))} from the month before` : ''));
  const gaps = r.months.length - observed.length;
  const summary = (parts.join('. ') || `${metric} by month`) + '.' + (gaps ? ` ${gaps} ${gaps === 1 ? 'month has' : 'months have'} no usable values.` : '');
  const kpis = [
    ...(Number.isFinite(r.total) ? [{ label: 'Total for period', value: exact.format(r.total) }] : []),
    ...(latest ? [{ label: 'Latest · ' + monthName(latest.month), value: exact.format(latest.value) }] : []),
    { label: 'Months', value: String(r.months.length) },
    ...(Number.isFinite(r.counts?.included) ? [{ label: 'Rows included', value: number(r.counts.included) }] : []),
  ];
  const columns = ['Month', metric, 'Change from previous month'];
  const rows = r.months.map((month, index) => {
    const c = r.comparisons?.[index - 1];
    return [month.month, month.value, !c || c.change === null ? null : c.change];
  });
  const display = r.months.map((month, index) => {
    const c = r.comparisons?.[index - 1];
    return [monthName(month.month) + (month.partial ? ' (partial)' : ''), trendMonthValue(month),
      !c ? 'First month' : c.change === null ? 'No comparison across gap' : `${c.change >= 0 ? '+' : ''}${exact.format(c.change)}`];
  });
  return resultCard({ kind: 'trend', title: metric + ' by month', summary, kpis, chart: trendChart(r.months),
    table: { caption: 'Exact monthly values', columns, rows, display }, actions,
    note: [r.datasetName, r.reusedToolId ? 'Used your saved setup. No model was run.' : 'Calculated on this Mac from the columns you confirmed.'].filter(Boolean).join(' · ') });
}

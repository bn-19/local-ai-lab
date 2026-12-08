import { query } from './data.mjs';

const aliases = {
  date: ['date', 'orderdate', 'saledate', 'salesdate', 'transactiondate', 'invoicedate'],
  product: [
    'product',
    'productname',
    'item',
    'itemname',
    'productid',
    'productcode',
    'sku',
    'stockcode',
  ],
  units: ['quantity', 'qty', 'units', 'unitssold', 'quantitysold', 'salesquantity', 'netunits'],
};
export function salesColumns(dataset) {
  const mapping = {};
  for (const [role, names] of Object.entries(aliases)) {
    const found = dataset.columns.filter((c) =>
      names.includes(c.name.toLowerCase().replace(/[^a-z0-9]/g, '')),
    );
    // A product name and a SKU commonly coexist. Prefer a unique stable identifier.
    const ids = role === 'product' ? found.filter((c) => /sku|code|id$/i.test(c.name)) : [];
    const matches = ids.length ? ids : found;
    if (matches.length !== 1)
      throw Error(
        `This report needs one identifiable ${role} column. Found ${matches.length}. Recognized headers include ${names.slice(0, 4).join(', ')}.`,
      );
    mapping[role] = matches[0].name;
  }
  return mapping;
}

export function salesPeriods(now = new Date()) {
  const startMonth = Math.floor(now.getMonth() / 3) * 3;
  const labels = [-6, -3, 0].map((offset) =>
    new Date(Date.UTC(now.getFullYear(), startMonth + offset, 1)).toISOString().slice(0, 10),
  );
  return { previous: labels[0], last: labels[1], end: labels[2] };
}
function quarterLabel(start) {
  return `Q${Math.ceil(Number(start.slice(5, 7)) / 3)} ${start.slice(0, 4)}`;
}
const number = new Intl.NumberFormat('en-US');
export async function quarterAnswer(dataset, periods, action) {
  if (!/^[a-f0-9-]{36}$/.test(dataset.id)) throw Error('Invalid CSV identity.');
  const columns = salesColumns(dataset);
  const quote = (s) => '"' + s.replaceAll('"', '""') + '"';
  const date = quote(columns.date),
    qty = quote(columns.units),
    product = quote(columns.product);
  const { previous, last, end } = periods;
  if (
    ![previous, last, end].every((s) => /^\d{4}-(01|04|07|10)-01$/.test(s)) ||
    !(previous < last && last < end)
  )
    throw Error('Invalid conversation dates.');
  // Only accepted identifiers and server-generated dates enter this fixed query.
  const base = `WITH source AS (
    SELECT trim(CAST(${date} AS VARCHAR)) AS date_text, trim(CAST(${product} AS VARCHAR)) AS item,
           trim(CAST(${qty} AS VARCHAR)) AS qty_text FROM ${quote('d_' + dataset.id)}
  ), parsed AS (
    SELECT CASE WHEN regexp_full_match(date_text,'[0-9]{4}-[0-9]{2}-[0-9]{2}') THEN try_cast(date_text AS DATE) END AS day,
           item, CASE WHEN regexp_full_match(qty_text,'[+-]?[0-9]+(\\.0+)?') THEN try_cast(qty_text AS BIGINT) END AS units FROM source
  )`;
  const [quality] = await query(
    base +
      ` SELECT count(*) FILTER (WHERE day IS NULL) AS bad_dates,
    count(*) FILTER (WHERE day>=DATE '${action === 'rank' ? last : previous}' AND day<DATE '${end}' AND (units IS NULL OR item IS NULL OR item='')) AS bad_rows FROM parsed`,
  );
  if (Number(quality.bad_dates))
    throw Error(
      `${quality.bad_dates} rows lack a valid YYYY-MM-DD date. Correct those dates and attach the CSV again.`,
    );
  if (Number(quality.bad_rows))
    throw Error(
      `${quality.bad_rows} rows in the reporting period lack a product or a whole-number quantity. Correct those rows and attach the CSV again.`,
    );
  const rows = await query(
    base +
      `, totals AS (
    SELECT item, sum(units) FILTER (WHERE day>=DATE '${last}') AS recent,
           sum(units) FILTER (WHERE day<DATE '${last}') AS prior
    FROM parsed WHERE day>=DATE '${previous}' AND day<DATE '${end}' GROUP BY item
  ) SELECT item,recent,prior,count(*) OVER() AS tied FROM totals
    WHERE recent=(SELECT max(recent) FROM totals) ORDER BY item LIMIT 10`,
  );
  const label = quarterLabel(last),
    earlier = quarterLabel(previous);
  if (!rows.length)
    return { text: `The file has no recorded sales in ${label}.`, leaders: [], periods, columns };
  const total = Number(rows[0].tied);
  const leaders = rows.map((row) => {
    const units = Number(row.recent),
      prior = row.prior == null ? null : Number(row.prior);
    if (
      !Number.isSafeInteger(units) ||
      (prior !== null && (!Number.isSafeInteger(prior) || !Number.isSafeInteger(units - prior)))
    )
      throw Error('Unit total exceeds the supported numeric range.');
    return { product: row.item, units, prior };
  });
  const text =
    action === 'rank'
      ? `${leaders.map((r) => r.product).join(', ')} ${total > 1 ? 'tied for the lead' : 'led'} in ${label} with ${number.format(leaders[0].units)} net units sold${total > 1 ? ' each' : ''}.`
      : leaders
          .map((r) => {
            const delta = r.units - r.prior;
            const change =
              delta === 0
                ? 'no change'
                : `${number.format(Math.abs(delta))} ${delta > 0 ? 'more' : 'fewer'} units`;
            return r.prior === null
              ? `${r.product} sold ${number.format(r.units)} net units in ${label}. There are no recorded sales for this product in ${earlier}.`
              : `${r.product} sold ${number.format(r.units)} net units in ${label} and ${number.format(r.prior)} in ${earlier} (${change}).`;
          })
          .join('\n');
  return {
    text: text + (total > leaders.length ? ` Showing the first 10 of ${total} tied products.` : ''),
    leaders,
    periods,
    columns,
  };
}

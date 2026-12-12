// Tokens processed on this Mac per chat reply, and what that many tokens would
// roughly cost at a paid cloud API's list prices (lib/cloud-price-basis.mjs).
//
// Counts come from the local runtime where it reports them (Ollama's
// prompt_eval_count and eval_count; an MLX result's promptTokens and
// generationTokens when present). Otherwise the count is an estimate of one
// token per four characters and is marked as estimated. Counts are kept on
// the saved chat turn, on this Mac. Nothing here is sent anywhere.
import { priceBasis, priceBases, CLOUD_PRICE_BASES, COMPARED_PRODUCTS } from './cloud-price-basis.mjs';

export const CHARS_PER_TOKEN = 4;
const count = value => Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
const textLength = value => value == null ? 0 : (typeof value === 'string' ? value : JSON.stringify(value)).length;

/** A labelled estimate: one token per four characters, rounded up. */
export function estimateTokens(text) {
  const length = textLength(text);
  return length ? Math.ceil(length / CHARS_PER_TOKEN) : 0;
}

/**
 * Usage of one local model call. `input` and `output` are the text sent to and
 * returned by the model, used only when the runtime did not report counts.
 */
export function callUsage({ inputTokens, outputTokens, input, output } = {}) {
  const counted = [count(inputTokens), count(outputTokens)];
  if (counted.every(value => value !== null))
    return { inputTokens: counted[0], outputTokens: counted[1], estimated: false };
  return { inputTokens: counted[0] ?? estimateTokens(input), outputTokens: counted[1] ?? estimateTokens(output), estimated: true };
}
/** Ollama /api/chat: prompt_eval_count and eval_count (via lib/model.mjs). */
export const ollamaUsage = (result, input) =>
  callUsage({ inputTokens: result?.inputTokens, outputTokens: result?.tokens, input, output: result?.value });
/** The MLX worker's output.json: counts when it reports them, else an estimate. */
export const mlxUsage = (result, input) =>
  callUsage({ inputTokens: result?.promptTokens, outputTokens: result?.generationTokens, input, output: result?.raw });

// One tally per running chat reply, keyed by job id, in memory only. Calls
// made outside an open tally (summaries, memory checks) are not recorded.
const tallies = new Map();
export function beginUsage(jobId) { tallies.set(jobId, { inputTokens: 0, outputTokens: 0, calls: 0, estimatedCalls: 0 }); }
export function recordUsage(jobId, usage) {
  const tally = tallies.get(jobId);
  if (!tally || !usage) return;
  tally.inputTokens += usage.inputTokens;
  tally.outputTokens += usage.outputTokens;
  tally.calls += 1;
  if (usage.estimated) tally.estimatedCalls += 1;
}
/** Close the tally. Returns null when the reply made no model call. */
export function endUsage(jobId) {
  const tally = tallies.get(jobId);
  tallies.delete(jobId);
  return tally?.calls ? { ...tally } : null;
}

/** USD for these tokens at this basis, kept to a millionth of a dollar. */
export function cloudCost({ inputTokens = 0, outputTokens = 0 } = {}, basis) {
  if (!basis) return null;
  const usd = (inputTokens * basis.inputPerMillion + outputTokens * basis.outputPerMillion) / 1e6;
  return Math.round(usd * 1e6) / 1e6;
}

/** "$1,234.56", "under $0.01" or "$0.00": an estimate never shows false precision. */
export function formatUsd(usd) {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.005) return 'under $0.01';
  return '$' + (Math.round(usd * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const empty = () => ({ inputTokens: 0, outputTokens: 0, replies: 0, estimatedReplies: 0 });
function add(period, usage) {
  period.inputTokens += usage.inputTokens;
  period.outputTokens += usage.outputTokens;
  period.replies += 1;
  if (usage.estimatedCalls > 0) period.estimatedReplies += 1;
}
const valid = usage => usage && [usage.inputTokens, usage.outputTokens, usage.calls].every(n => Number.isFinite(n) && n >= 0);

export const LOCAL_COST_NOTE = 'Local cost counted: none. The electricity this Mac uses is not measured, so it is not subtracted, and the real saving is lower by that cost.';
export const PRICING_NOTE = 'Compared with pay-as-you-go API prices for similar usage, not subscription plans.';

/**
 * The estimated saving at each offered Claude and ChatGPT price: what the
 * tokens recorded on this Mac would cost at that API price, less the local
 * cost counted. The local cost is not measured, so nothing is subtracted and
 * `localCost.measured` is false. A period with no recorded replies has no
 * saving (null), never $0, and with no recorded usage at all `hasUsage` is
 * false and every saving is null.
 */
export function savingsEstimate(periods, bases) {
  const hasUsage = (periods?.allTime?.replies ?? 0) > 0;
  const saved = (period, basis) => hasUsage && period?.replies > 0 ? cloudCost(period, basis) : null;
  return {
    estimate: true,
    hasUsage,
    pricing: 'pay-as-you-go API',
    pricingNote: PRICING_NOTE,
    localCost: { measured: false, usd: null, note: LOCAL_COST_NOTE },
    comparisons: bases.filter(basis => COMPARED_PRODUCTS.includes(basis.product)).map(basis => ({
      basis,
      saved: { today: saved(periods.today, basis), month: saved(periods.month, basis), allTime: saved(periods.allTime, basis) },
    })),
  };
}

/**
 * Totals for today, this calendar month and all time (local time on this Mac)
 * from the chats saved in the workspace records.
 */
export function usageTotals(records, { now = Date.now(), basisId, table = CLOUD_PRICE_BASES } = {}) {
  const basis = priceBasis(basisId, table);
  const today = new Date(now), periods = { today: empty(), month: empty(), allTime: empty() };
  const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
  for (const [key, task] of Object.entries(records ?? {})) {
    if (!key.startsWith('task:') || task?.kind !== 'conversation' || !Array.isArray(task.turns)) continue;
    for (const turn of task.turns) {
      if (!valid(turn?.usage)) continue;
      const at = Number(turn.at);
      add(periods.allTime, turn.usage);
      if (at >= monthStart && at <= now) add(periods.month, turn.usage);
      if (at >= dayStart && at <= now) add(periods.today, turn.usage);
    }
  }
  for (const period of Object.values(periods)) period.usd = cloudCost(period, basis);
  const bases = priceBases(table);
  return {
    basis, bases, periods, savings: savingsEstimate(periods, bases),
    note: 'An estimate from tokens processed on this Mac, priced at the listed API prices. It does not mean a cloud model would give the same answers, and it excludes the cost of the Mac and its electricity. Cloud models count tokens differently, so the same text can be more or fewer tokens there.',
  };
}

/** GET /api/usage/cloud-cost[?basis=id]. Returns {status, body} or null for other paths. */
export async function usageRoute({ method, pathname, searchParams, read, now = Date.now() }) {
  if (pathname !== '/api/usage/cloud-cost') return null;
  if (method !== 'GET') return { status: 405, body: { error: 'Use GET.' } };
  return { status: 200, body: usageTotals(await read(), { now, basisId: searchParams?.get('basis') ?? undefined }) };
}

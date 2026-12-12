// Published pay-as-you-go API prices of paid cloud AI models, used only to
// estimate what similar usage of Claude or ChatGPT would have cost for the
// tokens processed on this Mac. This file is the one place these figures live.
// Each entry names the provider's own page the price was read from and the
// day it was checked. Update `checked` whenever a figure is re-read.
//
// Prices are standard (non-batch, uncached) USD per 1 million tokens.
// `verified: true` means the figure was read on `source` on `checked`. An
// entry whose price could not be re-read keeps its last value with
// `verified: false`; it is still offered but shown as unverified. An entry
// with no confirmed price at all is a placeholder (`placeholder: true`, null
// prices) and is never offered.
//
// `product` is the UI grouping (Claude, ChatGPT). `size` groups each
// provider's general-purpose and lower-priced options for comparison.

export const CLOUD_PRICE_BASES = Object.freeze([
  Object.freeze({
    id: 'claude-sonnet-5-5',
    provider: 'Anthropic',
    product: 'Claude',
    model: 'Claude Sonnet 5.5',
    size: 'mid',
    tier: 'general-purpose model',
    inputPerMillion: 2.0,
    outputPerMillion: 10.0,
    source: 'https://platform.claude.com/docs/en/about-claude/pricing',
    checked: '2026-12-12',
    verified: true,
    note: 'Base input and output prices; prompt caching and batch discounts not applied.',
  }),
  Object.freeze({
    id: 'claude-haiku-5-5',
    provider: 'Anthropic',
    product: 'Claude',
    model: 'Claude Haiku 5.5',
    size: 'small',
    tier: 'lower-priced option',
    inputPerMillion: 0.1,
    outputPerMillion: 0.5,
    source: 'https://platform.claude.com/docs/en/about-claude/pricing',
    checked: '2026-12-12',
    verified: true,
    note: 'Uses the rate for prompts up to 100,000 input tokens. Above that, the standard rates are $0.50 input and $2.50 output per million tokens.',
  }),
  Object.freeze({
    id: 'gpt-6-2-sol',
    provider: 'OpenAI',
    product: 'ChatGPT',
    model: 'GPT-6.2 Sol',
    size: 'mid',
    tier: 'general-purpose model',
    inputPerMillion: 2.0,
    outputPerMillion: 10.0,
    source: 'https://developers.openai.com/api/docs/pricing',
    checked: '2026-12-12',
    verified: true,
    note: 'Uses the standard short-context rate. Prompts over 272,000 input tokens can cost more.',
  }),
  Object.freeze({
    id: 'gpt-6-1-terra',
    provider: 'OpenAI',
    product: 'ChatGPT',
    model: 'GPT-6.1 Terra',
    size: 'small',
    tier: 'lower-priced option',
    inputPerMillion: 1.0,
    outputPerMillion: 5.0,
    source: 'https://developers.openai.com/api/docs/models/gpt-6.1-terra',
    checked: '2026-12-12',
    verified: true,
    note: 'Uses the standard short-context rate. Prompts over 272,000 input tokens can cost more.',
  }),
  Object.freeze({
    id: 'google-gemini-placeholder',
    provider: 'Google',
    product: 'Gemini',
    model: 'Gemini (not yet checked)',
    size: null,
    tier: 'placeholder',
    inputPerMillion: null,
    outputPerMillion: null,
    source: null,
    checked: null,
    verified: false,
    placeholder: true,
    note: 'Placeholder: no price has been confirmed for this provider yet.',
  }),
]);

export const DEFAULT_PRICE_BASIS = 'claude-sonnet-5-5';
/** The products shown side by side, in order. */
export const COMPARED_PRODUCTS = Object.freeze(['Claude', 'ChatGPT']);
export const MODEL_SIZES = Object.freeze(['mid', 'small']);

const usable = basis => !basis.placeholder &&
  [basis.inputPerMillion, basis.outputPerMillion].every(price => Number.isFinite(price) && price >= 0) &&
  /^\d{4}-\d{2}-\d{2}$/.test(basis.checked ?? '') && /^https:\/\//.test(basis.source ?? '');

/** The bases that can be offered: entries with a price, a source and a checked day. */
export function priceBases(table = CLOUD_PRICE_BASES) {
  return table.filter(usable).map(basis => ({ ...basis, verified: basis.verified === true }));
}

/** The basis with this id, or the default when the id is unknown or a placeholder. */
export function priceBasis(id, table = CLOUD_PRICE_BASES) {
  const offered = priceBases(table);
  return offered.find(basis => basis.id === id) ?? offered.find(basis => basis.id === DEFAULT_PRICE_BASIS) ?? offered[0] ?? null;
}

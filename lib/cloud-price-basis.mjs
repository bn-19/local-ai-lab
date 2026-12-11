// Published list prices of paid cloud AI APIs, used only to show roughly what
// the tokens processed on this Mac would have cost there. This file is the one
// place these figures live. Each entry names its source page and the day the
// price was read from it. Update `checked` whenever a figure is re-read.
//
// Prices are standard (non-batch, uncached) USD per 1 million tokens. An entry
// whose figure could not be confirmed stays a placeholder: `placeholder: true`
// and null prices. Placeholders are never offered as a comparison basis.

export const CLOUD_PRICE_BASES = Object.freeze([
  Object.freeze({
    id: 'claude-sonnet-5-5',
    provider: 'Anthropic',
    model: 'Claude Sonnet 5.5',
    tier: 'mid-tier general model',
    inputPerMillion: 2.0,
    outputPerMillion: 10.0,
    source: 'https://platform.claude.com/docs/en/about-claude/pricing',
    checked: '2026-12-11',
    note: 'Base input and output prices; prompt caching and batch discounts not applied.',
  }),
  Object.freeze({
    id: 'claude-haiku-5-5',
    provider: 'Anthropic',
    model: 'Claude Haiku 5.5',
    tier: 'small model',
    inputPerMillion: 0.1,
    outputPerMillion: 0.5,
    source: 'https://platform.claude.com/docs/en/about-claude/pricing',
    checked: '2026-12-11',
    note: 'Prices for prompts up to 100,000 tokens, which covers every local reply here.',
  }),
  Object.freeze({
    id: 'gpt-5-mini',
    provider: 'OpenAI',
    model: 'GPT-5 mini',
    tier: 'small model',
    inputPerMillion: 0.25,
    outputPerMillion: 2.0,
    source: 'https://developers.openai.com/api/docs/models/gpt-5-mini',
    checked: '2026-12-11',
    note: 'Text token prices from the model page; cached input pricing not applied.',
  }),
  Object.freeze({
    id: 'google-gemini-placeholder',
    provider: 'Google',
    model: 'Gemini (not yet checked)',
    tier: 'placeholder',
    inputPerMillion: null,
    outputPerMillion: null,
    source: null,
    checked: null,
    placeholder: true,
    note: 'Placeholder: no price has been confirmed for this provider yet.',
  }),
]);

export const DEFAULT_PRICE_BASIS = 'claude-sonnet-5-5';

const usable = basis => !basis.placeholder &&
  [basis.inputPerMillion, basis.outputPerMillion].every(price => Number.isFinite(price) && price >= 0) &&
  /^\d{4}-\d{2}-\d{2}$/.test(basis.checked ?? '') && /^https:\/\//.test(basis.source ?? '');

/** The bases that can be offered: confirmed figures only. */
export function priceBases(table = CLOUD_PRICE_BASES) {
  return table.filter(usable);
}

/** The basis with this id, or the default when the id is unknown or a placeholder. */
export function priceBasis(id, table = CLOUD_PRICE_BASES) {
  const offered = priceBases(table);
  return offered.find(basis => basis.id === id) ?? offered.find(basis => basis.id === DEFAULT_PRICE_BASIS) ?? offered[0] ?? null;
}

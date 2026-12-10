import assert from 'node:assert/strict';
import { mock } from 'node:test';

const draft = '{"clarify":"Which dimension gives the row offset?"}';
const correction = '{"expression":"row*columns+column+1"}';
const check = 'With 5 columns, row 1 and column 2 give seat 8, using zero-based indices.';
const stringEvidence = /evidence field must be an array of nonempty strings/i;
const request = 'Fix this JavaScript rule. Seat numbers start at 1. For row 1, column 2 and 5 columns, return seat 8. Return only valid JSON.';
let reviewResponse;
let reviewSystem;

mock.module('../../lib/conversation-model.mjs', { namedExports: {
  localTextSetup: async () => {},
  textModelBinding: async () => ({ prepared: null, binding: { base: {}, adapter: null } }),
  generateText: async (_job, _model, _binding, brief, _signal, system, format, _tokens, messages) => {
    if (messages) return { value: draft, elapsedMs: 1 };
    if (!('proposed' in brief)) return { value: null, elapsedMs: 1 };
    assert.equal(brief.request, request);
    assert.equal(brief.proposed, draft);
    assert.equal(format.properties.evidence.items.type, 'string');
    reviewSystem = system;
    return { value: reviewResponse(system), elapsedMs: 1 };
  },
}});

const { generalTurn } = await import('../../lib/general-conversation.mjs');
const { makeTaskPlan } = await import('../../lib/task-plan.mjs');

async function reply(response, runtime = 'mlx') {
  reviewResponse = response;
  reviewSystem = undefined;
  const model = { id: 'fixture-local-model', runtime, context: 8192 };
  const taskPlan = makeTaskPlan('general', request, { model, modelCached: true, runtimeReady: true });
  assert.equal(taskPlan.capability, 'Code assistance');
  const result = await generalTurn(
    { id: 'fixture-job', payload: { request, mode: 'respond' } },
    { id: 'fixture-task', model, request, taskPlan, turns: [] },
    new AbortController().signal,
    async () => {},
  );
  assert.ok(reviewSystem, 'the ordinary conversation invoked the exact-answer reviewer');
  return result.answer.text;
}

const replacement = (evidence, text = correction) => ({ verdict: 'replace', evidence, text });
for (const invalid of [[{ expected: 8, observed: 5 }], [], ['', '   '], check]) {
  assert.equal(await reply(() => replacement(invalid)), draft, JSON.stringify(invalid));
}
assert.equal(await reply(() => replacement([check], 'The answer is seat 8.')), draft);
assert.equal(await reply(() => ({ verdict: 'accept', evidence: [check], text: correction })), draft);
assert.equal(await reply(() => replacement([check]), 'ollama'), correction);
assert.doesNotMatch(reviewSystem, stringEvidence);

// The captured MLX review returned object-only evidence with a correct
// replacement. Model both response shapes at the inference boundary.
const corrected = await reply(system => replacement(
  stringEvidence.test(system) ? [check] : [{ input: [1, 2, 5], expected: 8, observed: 5 }],
));
assert.equal(corrected, correction, 'the MLX contract directs the reviewer to evidence accepted by the existing guard');

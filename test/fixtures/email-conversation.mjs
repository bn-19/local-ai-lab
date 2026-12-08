import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { catalog } from '../../lib/model-catalog.mjs';

const candidate = catalog[0];
mock.module('../../lib/health.mjs', {
  namedExports: {
    health: async () => ({
      machine: {
        platform: 'darwin',
        arch: 'arm64',
        memoryGB: 16,
        freeDiskGB: 15,
        availableMemoryGB: 9,
      },
      models: [candidate],
      runtimes: { ollama: { ready: true } },
    }),
  },
});
mock.module('../../lib/tool-setup.mjs', {
  namedExports: {
    setupAvailability: async () => ({
      runtimeReady: false,
      modelCached: false,
      setupDownloadBytes: 500,
    }),
    prepareTraining: assert.fail,
  },
});
let failGate = true,
  cancelReview = false,
  rejectRevision = false,
  reviewAttempts = 0;
const authorRequest = 'Write a reply confirming a visit to Fir Park.';
const calls = [];
mock.module('../../lib/model.mjs', {
  namedExports: {
    generate: async (system, input, _schema, signal, model) => {
      assert.equal(model.id, candidate.id);
      signal.throwIfAborted();
      calls.push(input);
      let value;
      if (input.sentences) value = { drop: [1] };
      else if (input.candidate) {
        reviewAttempts++;
        if (cancelReview) throw Error('Cancelled');
        value =
          rejectRevision ||
          (input.request.includes('keep the reference') && input.candidate.includes('processing'))
            ? { verdict: 'revise', reason: 'Remove the promise.' }
            : { verdict: 'accept', reason: '' };
      } else {
        const choices = [
          ['keep the reference', 'Lee, we are processing ID TX-832. Do you have the receipt?'],
          ['Spruce Hall', failGate ? 'Tuesday in the park.' : 'Tuesday at Spruce Hall.'],
          ['Keep the venue', 'Thursday at Spruce Hall.'],
          ['Leave out the venue', 'Confirmed for Thursday.'],
        ];
        if (input.request.includes('exact collection time'))
          value = { kind: 'question', text: 'collection time' };
        else
          value = {
            kind: 'draft',
            text:
              choices.find(([key]) => input.request.includes(key))?.[1] ||
              'Confirmed for Fir Park.',
          };
      }
      return { value, elapsedMs: 7, finishReason: 'stop' };
    },
  },
});
const { emailSetup, emailTurn, publicEmailText } = await import('../../lib/email-conversation.mjs');
const plan = await emailSetup();
assert.equal(plan.model.id, candidate.id);
assert.equal(plan.downloadGB, 0);
assert.equal(publicEmailText('OK\rPRIVATE: key\r\nINTERNAL: ledger\nCONFIDENTIAL x'), 'OK');
const job = { id: 'fixture', payload: { request: authorRequest, allowSetup: false } };
const task = { model: plan.model, turns: [], incoming: 'Hi' };
const signal = new AbortController().signal;
const run = () => emailTurn(job, task, signal, async () => {});
await assert.rejects(run(), /check failed/);
assert.ok(!calls.some((c) => c.request === authorRequest));
failGate = false;
const first = await run();
assert.equal(first.prepared.evidence.checks.length, 4);
Object.assign(task, {
  prepared: first.prepared,
  turns: [{ request: authorRequest, answer: first.answer }],
});
job.payload.request = 'Make the reply shorter.';
const gated = calls.filter((c) => c.request?.includes('Spruce Hall')).length;
const second = await run();
assert.equal(second.answer.kind, 'draft');
assert.equal(calls.filter((c) => c.request?.includes('Spruce Hall')).length, gated);
assert.deepEqual(calls.at(-1).history, task.turns);
cancelReview = true;
await assert.rejects(run(), /Cancelled/);
cancelReview = false;
rejectRevision = true;
const past = reviewAttempts;
await assert.rejects(run(), /did not pass/);
assert.equal(reviewAttempts - past, 2);
assert.equal(task.turns.length, 1);
rejectRevision = false;
task.turns = [
  {
    request: 'Reply to Lee about TX-832. Say it is processing and ask for the receipt.',
    answer: { kind: 'draft', text: 'Lee, we are processing ID TX-832. Do you have the receipt?' },
  },
];
job.payload.request = 'Remove the status, keep the reference and the question.';
const cleaned = await run();
assert.match(cleaned.answer.text, /receipt/);
assert.match(cleaned.answer.text, /TX-832/);
assert.doesNotMatch(cleaned.answer.text, /processing/);
assert.match(cleaned.answer.text, /Lee/);
assert.ok(calls.some((c) => c.sentences?.length === 2));

const oldChecks = 'cf516aa0ee697dd23e3ceae98cfe8c842c5f990f8a8bb258c876850d5f0a3447';
task.prepared = { ...first.prepared, recipeId: oldChecks };
job.payload.request = 'Make the reply shorter.';
const history = structuredClone(task.turns);
const beforeUpgrade = calls.length;
const upgraded = await run();
assert.notEqual(upgraded.prepared.recipeId, oldChecks);
assert.equal(upgraded.prepared.evidence.checks.length, 4);
assert.ok(calls.slice(beforeUpgrade).some(c => c.request?.includes('Spruce Hall')));
assert.deepEqual(calls.at(-1).history, history);
assert.deepEqual(task.turns, history);
task.prepared = { ...first.prepared, recipeId: 'unknown-recipe' };
await assert.rejects(run(), /email checks changed/);

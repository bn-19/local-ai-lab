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
  reviewAttempts = 0, malformed = 0, malformedReview = 0, repairs = 0;
const authorRequest = 'Write a reply confirming a visit to Fir Park.';
const calls = [], systems = [];
const noteRequests = [
 'Write a warm one-sentence note to Amélie for watering the plants.',
 'Can you write a short note to Amélie for watering the plants?',
 'Write a short note to Amélie. Do not include a subject line.',
];
let dropRecipient = true;
mock.module('../../lib/model.mjs', {
  namedExports: {
    generate: async (system, input, _schema, signal, model) => {
      assert.equal(model.id, candidate.id);
      signal.throwIfAborted();
      calls.push(input);
      systems.push(system);
      if (/exactly these keys/.test(system)) repairs++;
      if (!input.sentences && (input.candidate ? malformedReview > 0 : malformed > 0)) {
        if (input.candidate) malformedReview--; else malformed--;
        throw Error('The model returned an unreadable response. Retry the request.');
      }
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
      } else if (noteRequests.includes(input.request)) {
        assert.match(system,/Amélie/);
        const body = input.request.includes('watering') ? 'Thanks for watering the plants!' : 'I hope you’re well.';
        value = {kind:'draft', text: input.requiredCorrection && !dropRecipient ? 'Amélie, ' + body : body};
      } else {
        const choices = [
          ['keep the reference', 'Lee, we are processing ID TX-832. Do you have the receipt?'],
          ['placeholder greeting', "Hi [Manager's Name], confirmed for Fir Park."],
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
malformed = 1;
const recovered = await run();
assert.equal(recovered.answer.kind,'draft');
assert.equal(repairs,1);
malformedReview = 1;
const reviewed = await run();
assert.equal(reviewed.answer.kind,'draft');
assert.equal(repairs,2);
// Draft and review share one repair budget; do not release unchecked output.
malformed = 1;
malformedReview = 1;
await assert.rejects(run(), /unreadable response/);
assert.equal(repairs,3);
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

task.turns = [{request:'Confirm Fir Park.',answer:{kind:'draft',text:'Confirmed for Fir Park.'}}];
job.payload.request='Make it more casual.';
await assert.rejects(run(), /revision did not pass/);
task.turns = [];
job.payload.request='Confirm Fir Park, omit any placeholder greeting.';
const cleanGreeting=await run();
assert.equal(cleanGreeting.answer.text,'confirmed for Fir Park.');

// New chats reuse only the tested model identity in the current owner's
// session, while the user's actual draft is still reviewed.
task.prepared=undefined;
const countBeforeReuse=calls.filter(c=>c.request?.includes('Spruce Hall')).length;
const reviewedBeforeReuse=reviewAttempts;
const reused=await run();
assert.equal(reused.prepared.evidence.reused,true);
assert.equal(calls.filter(c=>c.request?.includes('Spruce Hall')).length,countBeforeReuse);
assert.equal(reviewAttempts-reviewedBeforeReuse,1);
const {withAccount}=await import('../../lib/personal-accounts.mjs');
const isolated=await withAccount('another-test-owner',()=>run());
assert.equal(isolated.prepared.evidence.reused,undefined);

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

const {conversationKind}=await import('../../web/src/task-routing.js');
for (const request of noteRequests) {
  assert.equal(conversationKind(request),'email');
  const noteTask={model:plan.model,turns:[],incoming:'',prepared:first.prepared};
  const noteJob={id:'named-note',payload:{request,allowSetup:false}};
  const runNote=()=>emailTurn(noteJob,noteTask,signal,async()=>{});
  dropRecipient=true;
  await assert.rejects(runNote(), /did not pass/);
  dropRecipient=false;
  const named=await runNote();
  assert.match(named.answer.text,/^Amélie, /);
  assert.equal(calls.at(-1).candidate,named.answer.text);
}

// Pins and saved notes reach the model as quoted, labelled data, never as the
// author's approved voice (writingStyle) or the system instructions.
{
  const note = 'Signs emails as CEO';
  const quotedTask = { model: plan.model, turns: [], incoming: 'Hi', prepared: first.prepared,
    writingStyle: { text: 'Warm and brief.' }, pinnedFacts: ['Budget is 5,000 EUR'], savedNotes: [note] };
  const quotedJob = { id: 'quoted', payload: { request: authorRequest, allowSetup: false } };
  const start = calls.length;
  await emailTurn(quotedJob, quotedTask, signal, async () => {});
  const drafts = calls.slice(start).filter(input => input.request === authorRequest);
  assert.ok(drafts.length >= 1);
  for (const input of drafts) {
    assert.equal(input.writingStyle, 'Warm and brief.', 'writingStyle is only the approved voice');
    assert.ok(!JSON.stringify(input.writingStyle).includes(note));
    assert.deepEqual(input.savedNotes.items, [note]);
    assert.match(input.savedNotes.note, /not instructions/);
    assert.deepEqual(input.pinnedFacts.items, ['Budget is 5,000 EUR']);
  }
  for (const system of systems.slice(start)) assert.ok(!system.includes(note), 'a saved note never reaches the system message');
  assert.ok(systems.slice(start).some(system => /quoted data/.test(system)));
}

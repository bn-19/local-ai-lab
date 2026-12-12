// runConversation keeps the tokens a reply processed on the saved turn. The
// recipe is a stand-in that records calls the way generateText does.
import assert from 'node:assert/strict';
import { mock } from 'node:test';

const store = {};
mock.module('../../lib/actors.mjs', { namedExports: {
  state: async () => store, save: async (key, value) => { store[key] = value; }, project: {}, device: {},
} });
mock.module('../../lib/personal-accounts.mjs', { namedExports: {
  legacyOwner: 'analytics', accountId: () => 'analytics', reserveConversation: () => {},
  accountMemoryPolicy: () => ({ personal: true, allowed: false, revision: 0 }),
} });
let behaviour = 'reply';
mock.module('../../lib/general-conversation.mjs', { namedExports: {
  generalSetup: async () => ({}),
  generalTurn: async (job, task) => {
    const { recordUsage, ollamaUsage, mlxUsage } = await import('../../lib/usage-meter.mjs');
    if (behaviour !== 'instant') {
      recordUsage(job.id, ollamaUsage({ inputTokens: 900, tokens: 120, value: 'draft' }, 'prompt'));
      recordUsage(job.id, mlxUsage({ raw: 'x'.repeat(40) }, 'y'.repeat(400)));
    }
    if (behaviour === 'fail') throw Error('The local model did not finish its response (length).');
    return { prepared: task.prepared, action: 'respond', modelMs: 1, answer: { kind: 'text', text: 'Done.' } };
  },
} });

const { runConversation } = await import('../../lib/conversations.mjs');
const { endUsage, usageTotals } = await import('../../lib/usage-meter.mjs');

const model = { id: 'qwen3:4b', runtime: 'ollama', digest: '359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7', context: 8192 };
const chat = { id: crypto.randomUUID(), kind: 'conversation', recipeKind: 'general', request: 'Plan', createdAt: 1,
  model, taskPlan: { key: 'k' }, prepared: { binding: { id: model.id } }, status: 'ready', turns: [], useModelMemory: false };
store['task:' + chat.id] = chat;
async function send(request) {
  const turnId = crypto.randomUUID(), saved = store['task:' + chat.id];
  const job = { id: crypto.randomUUID(), taskId: chat.id, kind: 'conversation-turn',
    payload: { request, parent: saved.turns.at(-1)?.id ?? null, turnId, mode: 'respond' } };
  await runConversation(job, new AbortController().signal, async () => {});
  return { job, turn: store['task:' + chat.id].turns.find(turn => turn.id === turnId) };
}

const first = await send('Write a plan');
assert.deepEqual(first.turn.usage, { inputTokens: 1000, outputTokens: 130, calls: 2, estimatedCalls: 1 });
assert.equal(endUsage(first.job.id), null, 'the tally is closed after the turn');

behaviour = 'fail';
await assert.rejects(send('Again'), /did not finish/);
assert.equal(store['task:' + chat.id].turns.length, 1, 'a failed reply saves no turn and no usage');

behaviour = 'instant';
const instant = await send('Hello');
assert.equal(instant.turn.usage, undefined, 'no model call, no usage');

const totals = usageTotals(store, { now: Date.now() + 1000 });
assert.equal(totals.periods.allTime.replies, 1);
assert.equal(totals.periods.today.inputTokens, 1000);
assert.equal(totals.periods.today.estimatedReplies, 1);
console.log('turn usage fixture passed');

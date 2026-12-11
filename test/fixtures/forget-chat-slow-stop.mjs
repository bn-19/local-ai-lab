// forgetChat while a background improvement run is slow to stop: deleting the
// chat must not fail; the chat is forgotten and the run is asked to stop.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
const id = '6f1d8f62-6a4b-4d0f-9d4e-2f9a3c1b7e10';
const records = { ['task:' + id]: { id, kind: 'conversation', recipeKind: 'general', turns: [] },
  'job:improve': { id: 'improve', kind: 'model-improve', status: 'running', taskId: null, payload: { modelRecordId: 'm' } } };
const calls = [];
mock.module('../../lib/actors.mjs', { namedExports: {
  state: async () => structuredClone(records), save: async (key, value) => { records[key] = value; },
  project: { forgetConversation: async chatId => { calls.push('forget'); records['forgottenChat:' + chatId] = true; } },
  device: { forgetConversation: async () => { calls.push('device'); }, read: async () => '{}' },
} });
mock.module('../../lib/improvement-runtime.mjs', { namedExports: {
  // The real stop waits up to 15 s and then throws while training stops slowly.
  stopImprovementForChat: async (chatId, reason, { wait = true } = {}) => {
    calls.push('stop:' + (wait ? 'wait' : 'no-wait'));
    if (wait) throw Error('Background work on this Mac is still stopping. Try again in a moment.');
    return 0;
  },
} });
mock.module('../../lib/embeddings.mjs', { namedExports: { deleteChatVectors: async () => { calls.push('vectors'); } } });
mock.module('../../lib/personal-storage.mjs', { namedExports: { storageReferenceUpdates: async () => ({}) } });
mock.module('../../lib/tool-artifacts.mjs', { namedExports: { ownedPath: async value => value } });
mock.module('../../lib/chat-settings.mjs', { namedExports: { chatRecord: (all, chatId) => all['task:' + chatId] } });
const { forgetChat } = await import('../../lib/account-workspace.mjs');
assert.deepEqual(await forgetChat(id, { confirm: true }), { deleted: true });
assert.equal(records['forgottenChat:' + id], true, 'the chat is forgotten');
assert.ok(calls.includes('stop:no-wait'), 'the run was asked to stop');
assert.ok(!calls.includes('stop:wait'), 'deleting never waits for a slow stop');
assert.ok(calls.indexOf('stop:no-wait') < calls.indexOf('forget'), 'asked before the chat leaves its model');
console.log('ok');

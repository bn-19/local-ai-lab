import assert from 'node:assert/strict';
import { mock } from 'node:test';
const records = {};
let personal = false,
  allowed = true;
mock.module('../../lib/personal-accounts.mjs', {
  namedExports: {
    accountMemoryPolicy: () => ({ personal, allowed }),
    reserveConversation: () => {},
  },
});
mock.module('../../lib/actors.mjs', {
  namedExports: {
    state: async () => records,
    save: async (k, v) => {
      records[k] = v;
    },
  },
});
const { updateMemory, recalledNotes, memoryKey } = await import('../../lib/chat-settings.mjs');
const task = {
  id: 'chat',
  kind: 'conversation',
  recipeKind: 'general',
  model: { id: 'local', runtime: 'mlx', revision: 'one' },
};
records['task:chat'] = task;
assert.equal(recalledNotes(records, task), '');
await updateMemory('chat', { enabled: true, notes: 'Use metric units.' });
assert.equal(recalledNotes(records, { ...task, id: 'second' }), 'Use metric units.');
for (const other of [
  { ...task, useModelMemory: false },
  { ...task, recipeKind: 'research' },
  { ...task, model: { ...task.model, revision: 'two' } },
  { ...task, model: { ...task.model, id: 'different' } },
  { ...task, prepared: { binding: { adapter: { files: { 'adapters.safetensors': { sha256: 'tuned' } } } } } },
])
  assert.equal(recalledNotes(records, other), '');
await updateMemory('chat', { enabled: false, notes: 'Use metric units.' });
assert.equal(recalledNotes(records, task), '');
await updateMemory('chat', { enabled: false, notes: '' });
assert.equal(JSON.stringify(records).includes('metric'), false);

const { historyRecall } = await import('../../lib/history-recall.mjs');
personal = true;
const target = { ...task, id: 'current', personalChat: true, turns: [] };
const scope = memoryKey(target);
const text = 'I chose folded linen for the Alder exhibit.';
const source = {
  ...target,
  id: 'source',
  turns: [
    {
      id: 'first',
      at: 20,
      request: text,
      memoryScope: scope,
      answer: { text: 'Assistant-only fictional quote: Yarrow.' },
    },
  ],
};
records['task:chat'] = {
  ...task,
  turns: [{ id: 'legacy', at: 10, request: 'The old archive uses pewter.' }],
};
records['task:source'] = source;
records['task:current'] = target;
records['task:private'] = {
  ...source,
  id: 'private',
  useModelMemory: false,
  turns: [{ id: 's', request: 'Secret citrus Orchard.' }],
};
records['task:other-scope'] = {
  ...source,
  id: 'other-scope',
  turns: [{ id: 't', request: 'Other iris garden.', memoryScope: 'different' }],
};
const wrongWeights = { ...task.model, revision: 'two' };
records['task:others'] = {
  ...target,
  id: 'others',
  model: wrongWeights,
  turns: [{ id: 'other', request: 'Separate project upland.' }],
};
await updateMemory('current', { enabled: true, notes: '' });
const recall = (request) => historyRecall(records, target, request);
assert.deepEqual(
  recall('What fabric did I choose for the Alder exhibit?').map((item) => item.excerpt),
  [text],
);
for (const query of ['citrus Orchard', 'iris garden', 'pewter', 'Yarrow', 'upland'])
  assert.deepEqual(recall(query), []);
assert.deepEqual(historyRecall(records, { ...target, useModelMemory: false }, 'Alder'), []);
assert.deepEqual(historyRecall(records, records['task:chat'], 'Alder'), []);
records['task:source'].turns.push({
  id: 'private-turn',
  request: 'hidden currant',
  privateTurn: true,
  memoryScope: scope,
});
assert.deepEqual(recall('currant'), []);
const long = 'x'.repeat(650) + ' lagoon flannel ' + 'y'.repeat(400);
records['task:source'].turns.push({ id: 'long', request: long, memoryScope: scope });
const [hit] = recall('lagoon flannel');
assert.ok(hit.excerpt.length <= 280 && hit.excerpt.includes('lagoon'));
assert.equal(long.slice(hit.start, hit.start + hit.length), hit.excerpt);
allowed = false;
assert.deepEqual(recall('Alder'), []);
allowed = true;
await updateMemory('current', { enabled: true, notes: '', includeEarlierChats: true });
assert.equal(recall('pewter')[0].chatId, 'chat');
assert.equal(historyRecall(records, records['task:chat'], 'Alder')[0].chatId, 'source');
for (let i = 0; i < 70; i++) {
  const id = 'newer-' + i;
  records['task:' + id] = {
    ...target,
    id,
    model: wrongWeights,
    turns: [{ id: 'm', at: 100 + i, request: 'Alder flowers.' }],
  };
}
assert.equal(recall('Alder')[0].chatId, 'source');
delete records['task:source'];
assert.deepEqual(recall('Alder'), []);

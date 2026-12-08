import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { salesConversation } from '../src/conversation.js';
test('a trip request opens its own local chat and a reopened itinerary keeps the follow-up in that thread', async (t) => {
  const { window, document } = parseHTML('<html></html>');
  Object.assign(globalThis, { document, Node: window.Node });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.Node;
  });
  const posts = [];
  let state = { tasks: [], jobs: [] };
  const chat = salesConversation(
    {
      get: async (path) =>
        path.includes('setup') ? { runtimeReady: true, modelCached: true } : state,
      post: async (path, body) => {
        posts.push({ path, body });
        return { jobId: 'j' + posts.length };
      },
    },
    { canPlanTrip: () => true, canMakeImage: () => true, canResearch: () => true },
  );
  async function submit(text) {
    const input = chat.element.querySelector('textarea[aria-label="Your question"]');
    input.value = text;
    input.dispatchEvent(new window.Event('input'));
    chat.element
      .querySelector('form')
      .dispatchEvent(new window.Event('submit', { cancelable: true }));
    await new Promise((r) => setImmediate(r));
  }
  await submit('Can you plan a two-day trip itinerary in Washington, DC?');
  assert.equal(posts[0].body.kind, 'trip');
  const id = posts[0].path.split('/')[3],
    turn = posts[0].body.turnId;
  const task = {
    id,
    recipeKind: 'trip',
    prepared: { evidence: { total: 1, checks: [{ label: 'Revision' }] } },
    model: { id: 'tested' },
    turns: [
      {
        id: turn,
        request: 'Plan a trip',
        answer: {
          kind: 'itinerary',
          guideChecked: '2026-11-28',
          days: [
            {
              day: 1,
              area: 'Mall',
              access: 'On foot',
              stops: [
                {
                  name: 'West Building',
                  activity: 'Look at paintings.',
                  url: 'https://www.nga.gov/visit',
                },
              ],
            },
          ],
        },
      },
    ],
  };
  state = {
    tasks: [task],
    jobs: [{ taskId: id, id: 'j1', kind: 'conversation-turn', status: 'ready', createdAt: 1 }],
  };
  chat.observe(state);
  chat.open(task);
  assert.equal(
    chat.element.querySelector('.trip-day a').getAttribute('href'),
    'https://www.nga.gov/visit',
  );
  await submit('Keep it indoors');
  assert.equal(posts[1].body.parent, turn);
  assert.equal(posts[1].body.kind, 'trip');
  assert.equal(posts[1].path, posts[0].path);
});

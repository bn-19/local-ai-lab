import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { salesConversation } from '../src/conversation.js';
test('a research question opens a sourced conversation, reopens evidence and keeps its parent', async (t) => {
  const { window, document } = parseHTML('<html></html>');
  Object.assign(globalThis, { document, Node: window.Node });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.Node;
  });
  const posts = [],
    gets = [];
  let state = { tasks: [], jobs: [] };
  const chat = salesConversation(
    {
      get: async (p) => {
        gets.push(p);
        return p.includes('/setup') ? { modelCached: true, runtimeReady: true } : state;
      },
      post: async (p, body) => {
        posts.push({ p, body });
        return { jobId: 'j' + posts.length };
      },
      upload: assert.fail,
    },
    { canResearch: () => true, canMakeImage: () => true },
  );
  async function submit(q) {
    const field = chat.element.querySelector('[aria-label="Your question"]');
    field.value = q;
    field.dispatchEvent(new window.Event('input'));
    chat.element
      .querySelector('form')
      .dispatchEvent(new window.Event('submit', { cancelable: true }));
    await new Promise((r) => setImmediate(r));
  }
  await submit('When did the first lunar landing take place?');
  assert.equal(posts[0].body.kind, 'research');
  assert.equal(gets[0], '/api/conversations/setup?kind=research');
  assert.equal(chat.element.querySelector('blockquote'), null);
  const id = posts[0].p.split('/')[3],
    first = posts[0].body.turnId;
  const record = {
    id,
    recipeKind: 'research',
    model: { id: 'local' },
    prepared: { evidence: { total: 1, checks: [{ label: 'Citations' }] } },
    turns: [
      {
        id: first,
        request: 'When?',
        answer: {
          kind: 'research',
          claims: [{ text: 'July 1969.', quote: 'July 1969. <script>ignored</script>', source: 1 }],
          sources: [
            {
              title: 'Moon landing',
              publisher: 'NASA',
              url: 'https://www.nasa.gov/mission/apollo-11/',
              accessed: '2026-11-28',
            },
          ],
        },
      },
    ],
  };
  state = {
    tasks: [record],
    jobs: [{ id: 'j1', kind: 'conversation-turn', taskId: id, status: 'ready', createdAt: 1 }],
  };
  chat.observe(state);
  chat.open(record);
  assert.equal(chat.element.querySelector('blockquote script'), null);
  assert.match(chat.element.querySelector('blockquote').textContent, /July 1969/);
  await submit('Who landed there?');
  assert.equal(posts[1].p, posts[0].p);
  assert.equal(posts[1].body.parent, first);
});

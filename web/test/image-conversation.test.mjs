import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { salesConversation } from '../src/conversation.js';

test('picture and email requests route by their main action and a saved picture stays in its conversation', async (t) => {
  const { window, document } = parseHTML('<html></html>');
  Object.assign(globalThis, { document, Node: window.Node });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.Node;
  });
  let state = { tasks: [], jobs: [] };
  const gets = [],
    posts = [];
  const api = {
    async get(path) {
      gets.push(path);
      if (path.includes('/images/')) return { preview: 'data:image/png;base64,AQ==' };
      return path.includes('/setup') ? { modelCached: true, runtimeReady: true } : state;
    },
    async post(path, body) {
      posts.push({ path, body });
      return { jobId: 'job-' + posts.length };
    },
    upload: assert.fail,
  };
  const chat = salesConversation(api, { canMakeImage: () => true });
  const root = chat.element;
  const flush = () => new Promise((r) => setImmediate(r));
  async function submit(request) {
    const p = root.querySelector('[aria-label="Your question"]');
    p.value = request;
    p.dispatchEvent(new window.Event('input'));
    root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await flush();
  }
  await submit('Draft an email asking for a photo of the new machine.');
  assert.equal(posts[0].body.kind, 'email');
  chat.reset();
  await submit('Draw a thank you card with wildflowers.');
  assert.equal(posts[1].body.kind, 'image');
  assert.equal(root.querySelector('img'), null);
  const id = posts[1].path.split('/')[3],
    turnId = posts[1].body.turnId;
  const task = {
    id,
    recipeKind: 'image',
    model: { id: 'Stable Diffusion 1.5' },
    prepared: {
      evidence: {
        total: 2,
        checks: [{ label: 'Color and detail' }, { label: 'Image-to-image revision' }],
      },
    },
    turns: [
      {
        id: turnId,
        request: posts[1].body.request,
        answer: { kind: 'image', prompt: 'Wildflower card', width: 512, height: 512 },
      },
    ],
  };
  state = {
    tasks: [task],
    jobs: [{ id: 'job-2', taskId: id, kind: 'conversation-turn', createdAt: 1, status: 'ready' }],
  };
  chat.observe(state);
  chat.open(task);
  await flush();
  assert.equal(root.querySelector('img').getAttribute('alt'), 'Wildflower card');
  assert.match(root.querySelector('.chat-checks').textContent, /2\/2 passed/);
  assert.ok(gets.includes('/api/conversations/' + id + '/images/' + turnId));
  await submit('Make the flowers blue.');
  assert.equal(posts[2].path, posts[1].path);
  assert.equal(posts[2].body.parent, turnId);
  assert.equal(posts[2].body.kind, 'image');
});

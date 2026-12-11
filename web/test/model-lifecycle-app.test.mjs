import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
const button = (root, text) => [...root.querySelectorAll('button')].find(node => node.textContent.trim() === text);
const MODEL = '9a1c2b3d-4e5f-5a6b-8c7d-0e1f2a3b4c5d';
const CHAT = '6f1d8f62-6a4b-4d0f-9d4e-2f9a3c1b7e10';
const DAY = 86400000;

test('the app opens a model page from Models, deletes with a toast and reminds about unsaved models', async t => {
  const { document, window } = parseHTML(html);
  Object.assign(globalThis, { document, window, Node: window.Node });
  let active = null;
  window.HTMLElement.prototype.focus = function () { active = this; };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => active || document.body });
  const now = Date.now();
  const model = {
    id: MODEL, name: 'Weekly update writer', purpose: 'Drafts the Friday update', kind: 'chat', recipeKind: 'general',
    baseModel: { id: 'mlx-community/Qwen3-4B-4bit', revision: null, runtime: 'mlx', bytes: 2_300_000_000, shared: false },
    adapters: [], status: 'in-use', createdAt: now - 9 * DAY, lastUsedAt: now - 8 * DAY, chatIds: [CHAT],
    chats: [{ id: CHAT, title: 'Write the weekly update', at: now - 8 * DAY }], sizeBytes: 84_000_000, unsaved: true, idle: true,
  };
  let deleted = false;
  const state = () => ({
    tasks: [{ id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Write the weekly update', createdAt: now - 8 * DAY, turns: [] }],
    jobs: [], models: deleted ? [] : [model],
  });
  const requests = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    requests.push([init.method || 'GET', path, init.body ? JSON.parse(init.body) : undefined]);
    const body = path === '/api/health'
      ? { machine: { chip: 'Apple M4', memoryGB: 32 }, runtimes: {}, models: [], features: { generalConversations: true, csvTrends: true, reusableTools: true, modelLifecycle: true } }
      : path === '/api/models' ? { models: deleted ? [] : [model], storage: { usedBytes: 2_384_000_000, freeBytes: 120_000_000_000 },
        unsavedReminder: deleted ? { count: 0, bytes: 0, ids: [], idleDays: 7 } : { count: 1, bytes: 84_000_000, ids: [MODEL], idleDays: 7 } }
      : path === '/api/models/' + MODEL ? { ...model, deletePreview: {
        keepChats: { freedBytes: 84_000_000, released: [], kept: [{ name: 'Qwen3-4B-4bit', bytes: 2_300_000_000, reason: 'kept-chats', detail: 'Kept so the chats you keep can continue' }], blockedBy: [] },
        deleteChats: { freedBytes: 2_384_000_000, released: [], kept: [], blockedBy: [] } } }
      : path === '/api/models/' + MODEL + '/delete' ? (deleted = true, { id: MODEL, name: model.name, deleted: true, freedBytes: 84_000_000, kept: [] })
      : state();
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = original; delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  await import('../src/app.js');
  const $ = id => document.getElementById(id);
  try {
    $('pair-token').value = 'fixture';
    $('pair-form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush();
    // The sidebar lists the model record.
    assert.deepEqual([...$('sidebar').querySelectorAll('.sidebar-model-name')].map(node => node.textContent), ['Weekly update writer']);
    // The Mac popover reminder after a week idle.
    $('mac-status').click(); await flush();
    const reminder = $('mac-popover').querySelector('.mac-reminder');
    assert.equal(reminder.hidden, false);
    assert.equal(reminder.textContent, '1 unsaved model is using 84 MB: Review');
    button(reminder, 'Review').click(); await flush();
    assert.equal($('models-view').hidden, false);
    assert.equal($('models-view').querySelector('.models-filter').hidden, false, 'Review shows only unsaved models');
    assert.equal(requests.some(([method, path]) => method === 'POST' && path.includes('/delete')), false, 'Review never deletes');
    assert.equal($('models-view').querySelector('.models-storage-text').textContent, '2.4 GB used by Local Lab · 120 GB free on this Mac');
    // A card opens the model page.
    $('models-view').querySelector('.model-card-open').click(); await flush();
    assert.equal($('model-view').hidden, false);
    assert.equal($('page-name').textContent, 'Model');
    assert.equal(document.querySelector('.sidebar-heading[data-view="models"]').getAttribute('aria-current'), 'page');
    assert.equal($('model-page-title').textContent, 'Weekly update writer');
    // New chat in this model opens the landing for that model.
    button($('model-view'), 'New chat in this model').click(); await flush();
    assert.equal($('conversation-view').hidden, false);
    assert.equal($('conversation-view').querySelector('.chat-model-choice').textContent, 'New chat in Weekly update writer');
    // Back to the page, then delete with the default Keep chats.
    $('sidebar').querySelector('.sidebar-model-name').closest('button').click(); await flush();
    assert.equal($('model-view').hidden, false, 'the sidebar opens the model page too');
    button($('model-view'), 'Delete model').click(); await flush();
    assert.equal($('model-view').querySelector('.model-delete-freed').textContent, 'Frees 84 MB on this Mac');
    button($('model-view'), 'Delete and free 84 MB').click(); await flush();
    assert.deepEqual(requests.find(([method, path]) => method === 'POST' && path.endsWith('/delete')), ['POST', '/api/models/' + MODEL + '/delete', { deleteChats: false }]);
    assert.equal($('models-view').hidden, false, 'back on Models after deleting');
    // The toast is a live region that stays rendered; only its text and class change.
    assert.equal($('toast').hasAttribute('hidden'), false);
    assert.equal($('toast').classList.contains('is-visible'), true);
    assert.equal($('toast').getAttribute('role'), 'status');
    assert.equal($('toast').textContent, 'Deleted Weekly update writer. Freed 84 MB on this Mac.');
  } finally { $('disconnect').click(); }
  assert.equal($('mac-popover').querySelector('.mac-reminder').hidden, true);
});

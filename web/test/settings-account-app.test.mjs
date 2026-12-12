import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseHTML} from 'linkedom';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };

test('Settings › Account mounts the account workspace, the protect banner opens it, and creating an account closes it', async t => {
  const {document, window} = parseHTML(html);
  Object.assign(globalThis, {document, window, Node: window.Node});
  let active = null;
  window.HTMLElement.prototype.focus = function () { active = this; };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(document, 'activeElement', {configurable: true, get: () => active || document.body});
  const now = Date.now();
  let accounts = {hasAccounts: false, account: null};
  let pendingGuestHealth, pendingGuestReview, pendingSignedReview;
  const chat = {id: 'chat-1', kind: 'conversation', recipeKind: 'general', request: 'Plan a workshop', createdAt: now,
    turns: [{id: 'turn-1', request: 'Plan a workshop', answer: {text: 'Here is a plan.', kind: 'text'}}]};
  const tool = {id: 'sales-tool', kind: 'tool', request: 'Weekly sales', createdAt: now - 2000, completedAt: now - 2000,
    toolResult: {recipeKind: 'email', request: 'Weekly sales', createdAt: now - 2000}};
  const state = {tasks: [chat, tool], jobs: [], trendTools: [{id: 'hours', title: 'Hours by month', rangeMode: 'file', requiredColumns: ['date', 'hours'], createdAt: now - 5000}]};
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const route = new URL(url).pathname;
    calls.push({route, method: options.method || 'GET'});
    if (route === '/api/models/recommend') {
      const signed = options.headers?.['X-Local-Lab-Session'] === 'fixture-session';
      if (!signed && pendingGuestReview) {
        await pendingGuestReview.promise;
        return new Response(JSON.stringify({ error:'Stale guest recommendation failed' }), {
          status:503, headers:{'Content-Type':'application/json'},
        });
      }
      if (signed && pendingSignedReview) await pendingSignedReview.promise;
      return new Response(JSON.stringify({ selected:null, candidates:[], machine:{}, runtime:{ ready:true },
        selectionBasis:'Signed-in setup review' }), { headers:{'Content-Type':'application/json'} });
    }
    const value = route === '/api/health'
      ? {machine: {chip: 'Apple M4', memoryGB: 32}, runtimes: {}, models: [], accounts,
        features: {generalConversations: true, csvTrends: true, reusableTools: true}}
      : route === '/api/accounts/register' ? (accounts = {hasAccounts: true, account: {id: 'owner', name: 'River'}}, {token: 'fixture-session', account: accounts.account})
      : route === '/api/accounts/last-chat' ? {chatId: null}
      : route === '/api/tasks/sales-tool' ? tool
      : route === '/api/tasks/chat-1' ? chat
      : route === '/api/state' ? state : {};
    if (route === '/api/health' && pendingGuestHealth) await pendingGuestHealth.promise;
    return new Response(JSON.stringify(value), {headers: {'Content-Type': 'application/json'}});
  };
  const $ = id => document.getElementById(id);
  t.after(() => {
    $('disconnect').click();
    globalThis.fetch = original;
    delete globalThis.document; delete globalThis.window; delete globalThis.Node;
  });
  await import('../src/app.js');
  $('pair-token').value = 'fixture';
  $('pair-form').dispatchEvent(new window.Event('submit', {cancelable: true})); await flush();
  assert.equal($('conversation-view').hidden, false);

  // Models: a report runs on a new file in a chat card (the CSV trends page is
  // retired) and a tool opens the tool workspace.
  $('sidebar').querySelector('.sidebar-model-open[data-model-key="report:hours"]').click(); await flush();
  assert.equal($('conversation-view').hidden, false, 'a report model opens in the chat');
  assert.ok($('conversation-view').querySelector('.chat-flow:not([hidden]) .trend-workspace'), 'with Run on a new file in a chat card');
  assert.match($('conversation-view').querySelector('.chat-flow').textContent, /Run on a new file/);
  $('sidebar').querySelector('.sidebar-model-open[data-model-key="tool:sales-tool"]').click(); await flush();
  assert.equal($('workspace-view').hidden, false, 'a tool model opens the tool workspace');
  assert.ok($('dashboard').querySelector('.saved-tool'), 'with the saved tool');
  $('new-chat').click(); await flush();

  // A reply in the saved state shows the slim protect banner above the composer.
  const banner = $('protect-chats');
  assert.ok(banner, 'the protect banner appears once a chat has a reply');
  assert.ok(banner.closest('.chat-dock'), 'the banner sits in the dock above the composer');
  assert.equal(banner.getAttribute('role'), 'region');
  [...banner.querySelectorAll('button')].find(button => button.textContent === 'Protect my chats').click(); await flush();
  assert.equal($('settings-dialog').hasAttribute('open'), true);
  assert.equal($('settings-tab-account').getAttribute('aria-selected'), 'true', 'it opens the Account tab');
  const workspace = $('settings-account').querySelector('.account-workspace');
  assert.ok(workspace, 'the account workspace mounts inside Settings');
  assert.equal($('settings-dialog').querySelector('#settings-account h1, #settings-account h2'), null, 'no page-level heading inside the dialog <h2>');
  assert.ok($('account-name') && $('account-password'));

  // Check connection reports inside This Mac while Settings is open.
  $('settings-tab-mac').click();
  $('notice').textContent = ''; $('notice').className = 'is-idle';
  $('retry-connection').click(); await flush();
  assert.equal($('connection-detail').classList.contains('is-idle'), false);
  assert.equal($('connection-detail').textContent, 'Your local companion is reachable.');
  assert.equal($('notice').textContent, '', 'feedback is not sent behind the modal');
  assert.equal($('notice').hasAttribute('hidden'), false, 'the live region stays rendered');
  const guestHealth = pendingGuestHealth = Promise.withResolvers();
  $('retry-connection').click(); await flush();
  pendingGuestHealth = null;
  const guestReview = pendingGuestReview = Promise.withResolvers();
  $('task').value = 'Review synthetic setup';
  const submitReview = () => $('task-form').dispatchEvent(new window.Event('submit', { cancelable:true }));
  submitReview(); await flush();
  assert.equal($('create-button').disabled, true);
  $('settings-tab-account').click(); await flush();

  // Creating an account from Settings closes the dialog.
  $('account-name').value = 'River';
  $('account-password').value = 'fixture-password';
  $('settings-account').querySelector('.account-form').dispatchEvent(new window.Event('submit', {cancelable: true})); await flush();
  assert.ok(calls.some(call => call.route === '/api/accounts/register'));
  assert.equal($('settings-dialog').hasAttribute('open'), false, 'Settings closes after creating an account');
  assert.equal($('protect-chats'), null, 'the banner is gone once chats are protected');
  assert.equal($('account-link').textContent, 'River');
  assert.equal($('create-button').disabled, false, 'the guest operation no longer owns the signed-in workflow');
  const signedReview = pendingSignedReview = Promise.withResolvers();
  submitReview(); await flush();
  guestHealth.resolve(); guestReview.resolve(); await flush();
  assert.equal($('account-link').textContent, 'River', 'late guest health cannot overwrite the current account');
  assert.equal($('create-button').disabled, true, 'late guest finalization cannot release a newer review');
  assert.doesNotMatch($('notice').textContent, /Stale guest recommendation failed/);
  assert.equal($('runtime-panel').hidden, true);
  signedReview.resolve(); await flush();
  assert.match($('runtime-panel').textContent, /Signed-in setup review/);

  // Signed in: the Account tab shows small grouped sections with valid heading levels.
  $('account-link').click(); $('settings-tab-account').click(); await flush();
  const titles = [...$('settings-account').querySelectorAll('.account-group-title')];
  assert.deepEqual(titles.slice(0, 3).map(node => node.textContent), ['Profile', 'Memory', 'Security']);
  assert.equal(titles.at(-1).textContent, 'Danger zone');
  assert.ok(titles.every(node => node.tagName === 'H4'), 'group headings sit below the dialog <h2>');
  assert.equal($('settings-account').querySelector('h1, h2, h3'), null);
  const remove = [...$('settings-account').querySelectorAll('button')].find(button => button.textContent === 'Delete account');
  assert.ok(remove.classList.contains('danger') && remove.classList.contains('secondary'), 'Delete account is a quiet destructive button');
  assert.ok(remove.closest('.account-group').querySelector('.account-group-title').textContent === 'Danger zone');
  const inline = $('settings-account').querySelector('.account-inline');
  assert.ok(inline.querySelector('#recovery-password') && inline.querySelector('button'), 'password and button share one row');
  key($('settings-tab-account'), 'Escape');
  assert.equal($('settings-dialog').hasAttribute('open'), false);
});

function key(target, name) {
  const event = new window.Event('keydown', {bubbles: true, cancelable: true});
  Object.assign(event, {key: name});
  target.dispatchEvent(event);
}

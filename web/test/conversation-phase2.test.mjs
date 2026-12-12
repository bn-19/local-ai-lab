import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { conversationWorkspace, copyToClipboard } from '../src/conversation.js';

function dom(t) {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, window, Node: window.Node });
  let active = null;
  window.HTMLElement.prototype.focus = function () { active = this; };
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => active || document.body });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const button = (root, text) => [...root.querySelectorAll('button')].find(node => node.textContent.trim() === text);
const CHAT = '6f1d8f62-6a4b-4d0f-9d4e-2f9a3c1b7e10';
const TURN = '0b8e7c55-3f1a-4a7e-8c2d-5e6f7a8b9c0d';

test('a new chat is a centred greeting with starters and the composer; a + menu holds attach and private chat', t => {
  const { window } = dom(t);
  const chat = conversationWorkspace({}, { canChat: () => true, canDraftEmail: () => true, canMakeImage: () => true, personalChats: () => true });
  document.body.append(chat.element);
  const root = chat.element;
  assert.equal(root.dataset.new, 'true');
  assert.equal(root.querySelector('h1').textContent, 'What can I help with?');
  assert.ok(root.querySelector('.chat-landing h1'), 'the greeting sits on the landing');
  assert.equal(root.querySelector('.chat-header').hidden, true, 'no header before the first message');
  const dock = root.querySelector('.chat-dock');
  assert.ok(dock.querySelector('form.chat-composer'), 'the composer lives in the dock');
  assert.ok(dock.querySelector('.chat-banners'), 'banners sit above the composer');
  assert.deepEqual([...root.querySelectorAll('.chat-turns, .chat-tail, .chat-dock')].map(node => node.className), ['chat-turns', 'chat-tail', 'chat-dock'], 'the dock follows the messages');
  assert.deepEqual([...root.querySelectorAll('.chat-starters button')].filter(b => !b.hidden).map(b => b.textContent),
    ['Write an email', 'Analyse a spreadsheet', 'Fix my code', 'Explain something', 'Create a picture'], 'a spreadsheet starts in the chat (the CSV trends page is retired)');
  assert.equal(root.querySelector('.recent-work'), null);
  // Attach and private chat are in the + menu, not on the landing.
  const plus = root.querySelector('.composer-plus');
  const menu = root.querySelector('.composer-popover');
  assert.equal(menu.hidden, true);
  assert.equal(plus.getAttribute('aria-expanded'), 'false');
  plus.click();
  assert.equal(menu.hidden, false);
  assert.equal(plus.getAttribute('aria-expanded'), 'true');
  const privacy = menu.querySelector('.chat-privacy');
  assert.ok(menu.querySelector('.chat-file') && privacy);
  assert.equal(privacy.getAttribute('role'), 'menuitemcheckbox', 'private chat is a checkable menu item');
  assert.equal(privacy.getAttribute('aria-checked'), 'false');
  assert.ok(!root.querySelector('.chat-landing .chat-privacy, .chat-landing [id^=private-chat]'), 'private chat is not a landing checkbox');
  const escape = new window.Event('keydown', { bubbles: true, cancelable: true });
  Object.assign(escape, { key: 'Escape' });
  menu.querySelector('.chat-file').dispatchEvent(escape);
  assert.equal(menu.hidden, true);
  assert.ok(document.activeElement === plus, 'Escape returns focus to the + button');
  // Escape on the + button itself closes the open menu too.
  plus.click();
  assert.equal(menu.hidden, false);
  const escapeOnButton = new window.Event('keydown', { bubbles: true, cancelable: true });
  Object.assign(escapeOnButton, { key: 'Escape' });
  plus.dispatchEvent(escapeOnButton);
  assert.equal(menu.hidden, true);
  assert.equal(plus.getAttribute('aria-expanded'), 'false');
  // Choosing private chat checks the item and shows a chip in the composer.
  privacy.click();
  assert.equal(privacy.getAttribute('aria-checked'), 'true');
  const chip = [...root.querySelectorAll('.composer-chip')].find(node => !node.hidden && /Private/.test(node.textContent));
  assert.ok(chip, 'a private chat chip shows in the composer');
});

test('an open chat has a header with its title, a model pill with facts and a ••• menu; replies have actions and feedback', async t => {
  const { window } = dom(t);
  const posts = [];
  let fail = false;
  const api = {
    get: async () => ({ tasks: [], jobs: [] }),
    post: async (url, body) => {
      posts.push({ url, body });
      if (fail) throw new Error('The companion could not save this.');
      return { turnId: TURN, feedback: body.rating ? { rating: body.rating, at: 1 } : null };
    },
  };
  const chat = conversationWorkspace(api, { canChat: () => true, canGiveFeedback: () => true, personalChats: () => true });
  document.body.append(chat.element);
  const root = chat.element;
  const record = {
    id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Plan a <b>workshop</b> for twelve people with a long title that truncates',
    model: { id: 'mlx-community/Qwen3-4B-4bit', runtime: 'mlx', revision: 'abcdef123456' }, useModelMemory: false,
    prepared: { selected: 'adapter' },
    turns: [{ id: TURN, request: 'Plan a <b>workshop</b>', answer: { kind: 'text', text: 'Start with <i>introductions</i>.' } }],
  };
  chat.open(record);
  assert.equal(root.dataset.new, 'false');
  const header = root.querySelector('.chat-header');
  assert.equal(header.hidden, false);
  assert.equal(header.querySelector('h1').textContent, record.request, 'the title is the chat request, as text');
  assert.equal(header.querySelector('b'), null);
  assert.equal(root.querySelector('.chat-landing h1'), null);
  assert.equal(root.querySelector('.chat-starters').hidden, true);
  assert.equal(header.querySelector('.chat-private-badge').hidden, false, 'a private chat is marked in the header');
  // Model pill and its popover.
  const pill = header.querySelector('.model-pill');
  assert.equal(pill.hidden, false);
  assert.equal(pill.textContent, 'Qwen3-4B-4bit · Tuned · On this Mac');
  pill.click();
  const popover = header.querySelector('.model-popover');
  assert.equal(popover.hidden, false);
  assert.equal(pill.getAttribute('aria-expanded'), 'true');
  const facts = Object.fromEntries([...popover.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]));
  assert.deepEqual(facts, { 'Model': 'Qwen3-4B-4bit', 'Base model': 'mlx-community/Qwen3-4B-4bit · abcdef1', 'Runs with': 'MLX on this Mac', 'Tuning': 'Tuned with your examples' });
  assert.equal(button(popover, 'Change model'), undefined, 'no model switching without companion support');
  pill.click();
  assert.equal(popover.hidden, true);
  // ••• menu.
  const more = header.querySelector('.chat-menu-button');
  more.click();
  const menu = header.querySelector('.chat-menu');
  assert.equal(menu.hidden, false);
  const items = [...menu.querySelectorAll('[role^=menuitem]')].filter(item => !item.hidden);
  assert.deepEqual(items.map(item => item.textContent), ['Context and settings', 'Private chat', 'Save writing style']);
  const privateItem = items[1];
  assert.equal(privateItem.getAttribute('role'), 'menuitemcheckbox');
  assert.equal(privateItem.getAttribute('aria-checked'), 'true');
  assert.equal(privateItem.disabled, true, 'privacy is chosen before the first message');
  assert.ok(document.activeElement === items[0], 'the menu focuses its first item');
  const down = new window.Event('keydown', { bubbles: true, cancelable: true }); Object.assign(down, { key: 'ArrowDown' });
  items[0].dispatchEvent(down);
  assert.ok(document.activeElement === items[2], 'arrow keys skip the disabled item');
  items[0].click();
  assert.equal(menu.hidden, true);
  assert.equal(root.querySelector('.chat-drawer').hidden, false, 'Chat settings opens the drawer');
  root.querySelector('.chat-drawer [aria-label="Close chat panel"]').click();
  assert.equal(root.querySelector('.chat-drawer').hidden, true);
  // Messages: a user bubble and a plain reply with the Local Lab mark.
  const turn = root.querySelector('.chat-turn');
  assert.equal(turn.querySelector('.chat-user .chat-bubble').textContent, 'Plan a <b>workshop</b>');
  assert.ok(turn.querySelector('.chat-reply .chat-mark'));
  assert.equal(turn.querySelector('.chat-reply .chat-answer').textContent, 'Start with <i>introductions</i>.');
  assert.equal(turn.querySelector('i'), null);
  // Action row.
  const actions = turn.querySelector('.chat-actions');
  assert.equal(actions.getAttribute('role'), 'group');
  assert.equal(button(actions, 'Retry'), undefined, 'no regenerate without companion support');
  let copied = null;
  document.execCommand = command => { copied = command === 'copy' ? document.querySelector('textarea.sr-only')?.value : null; return true; };
  button(actions, 'Copy').click(); await flush();
  assert.equal(copied, 'Start with <i>introductions</i>.');
  assert.equal(actions.querySelector('.chat-actions-note').textContent, 'Copied.');
  assert.equal(document.querySelector('textarea.sr-only'), null, 'the copy fallback cleans up');
  const good = actions.querySelector('[data-rating=good]'), needs = actions.querySelector('[data-rating=needs-work]');
  assert.equal(good.textContent, 'Good');
  assert.equal(needs.textContent, 'Needs work');
  assert.equal(good.getAttribute('aria-pressed'), 'false');
  good.click(); await flush();
  assert.deepEqual(posts.at(-1), { url: `/api/conversations/${CHAT}/turns/${TURN}/feedback`, body: { rating: 'good' } });
  assert.equal(good.getAttribute('aria-pressed'), 'true');
  needs.click(); await flush();
  assert.deepEqual(posts.at(-1).body, { rating: 'needs-work' });
  assert.equal(good.getAttribute('aria-pressed'), 'false');
  assert.equal(needs.getAttribute('aria-pressed'), 'true');
  needs.click(); await flush();
  assert.deepEqual(posts.at(-1).body, { rating: null }, 'pressing the chosen rating again clears it');
  assert.equal(needs.getAttribute('aria-pressed'), 'false');
  fail = true;
  good.click(); await flush();
  assert.equal(good.getAttribute('aria-pressed'), 'false', 'a failed save reverts the rating');
  assert.equal(actions.querySelector('.chat-actions-note').textContent, 'The companion could not save this.');
  fail = false;
  // A saved rating is shown when the chat is reopened.
  const TURN2 = '9c3e1d2a-7b6f-4e5d-8a9b-0c1d2e3f4a5b';
  chat.open({ ...record, turns: [{ ...record.turns[0], id: TURN2, feedback: { rating: 'needs-work', at: 1 } }] });
  assert.equal(root.querySelector('[data-rating=needs-work]').getAttribute('aria-pressed'), 'true');
});

test('feedback follows the companion capability, including when it arrives after the reply is drawn', t => {
  dom(t);
  let supported = false;
  const chat = conversationWorkspace({}, { canChat: () => true, canGiveFeedback: () => supported });
  chat.open({ id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Hi', model: { id: 'local' },
    turns: [{ id: TURN, request: 'Hi', answer: { kind: 'text', text: 'Hello.' } }] });
  const visible = () => [...chat.element.querySelectorAll('.chat-feedback')].filter(node => !node.hidden);
  assert.equal(visible().length, 0, 'no feedback before the companion reports it');
  assert.ok(button(chat.element.querySelector('.chat-actions'), 'Copy'));
  // Health arrives later: the same reply now offers Good and Needs work.
  supported = true; chat.refreshCapabilities();
  assert.deepEqual(visible().map(node => node.textContent), ['Good', 'Needs work']);
  supported = false; chat.refreshCapabilities();
  assert.equal(visible().length, 0);
  // Replies without saved ids never offer feedback.
  chat.open({ id: 'legacy', kind: 'conversation', recipeKind: 'general', request: 'Hi', model: { id: 'local' },
    turns: [{ id: 'old', request: 'Hi', answer: { kind: 'text', text: 'Hello.' } }] });
  supported = true; chat.refreshCapabilities();
  assert.equal(chat.element.querySelector('.chat-feedback'), null);
});

test('Edit reply: the person rewrites a reply, sees their version marked Edited by you, and can restore the original', async t => {
  const { window } = dom(t);
  const posts = [];
  let fail = false;
  const api = {
    get: async () => ({ tasks: [], jobs: [] }),
    post: async (url, body) => {
      posts.push({ url, body });
      if (fail) throw new Error('The companion could not save this.');
      const edited = body.text ? { text: body.text, at: 1 } : null;
      return { turnId: TURN, edited, feedback: edited ? { edited } : null };
    },
  };
  let supported = false;
  const chat = conversationWorkspace(api, { canChat: () => true, canEditReplies: () => supported });
  document.body.append(chat.element);
  const root = chat.element;
  const record = { id: CHAT, kind: 'conversation', recipeKind: 'general', request: 'Plan', model: { id: 'local' },
    turns: [{ id: TURN, request: 'Plan a day', answer: { kind: 'text', text: 'Morning: museum.' } }] };
  chat.open(record);
  const edit = root.querySelector('.chat-edit');
  assert.equal(edit.hidden, true, 'no Edit before the companion reports it');
  supported = true; chat.refreshCapabilities();
  assert.equal(edit.hidden, false);
  assert.equal(edit.textContent, 'Edit');
  assert.equal(edit.getAttribute('aria-label'), 'Edit reply');
  const answer = root.querySelector('.chat-answer');
  const note = root.querySelector('.chat-actions .chat-actions-note');
  assert.equal(root.querySelector('.chat-edited'), null, 'no edited note before an edit');
  const submit = form => form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  // Open the editor: it holds the reply as text; an empty version is not sent.
  edit.click();
  let form = root.querySelector('.chat-edit-form');
  const field = form.querySelector('textarea');
  assert.equal(field.value, 'Morning: museum.');
  assert.equal(answer.hidden, true);
  field.value = '   ';
  submit(form); await flush();
  assert.equal(posts.length, 0, 'an empty version is not sent');
  assert.match(note.textContent, /Write your version/);
  // Save: the chat shows their version, as text, marked Edited by you.
  field.value = 'Morning: the <b>science</b> museum.\r\nLunch nearby.';
  submit(form); await flush();
  assert.deepEqual(posts.at(-1), { url: `/api/conversations/${CHAT}/turns/${TURN}/edit`, body: { text: 'Morning: the <b>science</b> museum.\nLunch nearby.' } });
  assert.equal(root.querySelector('.chat-edit-form'), null, 'the editor closes after saving');
  assert.equal(answer.hidden, false);
  assert.equal(answer.textContent, 'Morning: the <b>science</b> museum.\nLunch nearby.');
  assert.equal(answer.querySelector('b'), null, 'their version is shown as text');
  const marker = root.querySelector('.chat-edited');
  assert.ok(marker && answer.nextElementSibling === marker, 'the note follows their version');
  assert.match(marker.textContent, /Edited by you/);
  assert.equal(marker.querySelector('summary').textContent, 'Show original');
  assert.equal(marker.querySelector('.chat-original').textContent, 'Morning: museum.');
  assert.equal(note.textContent, 'Saved your version on this Mac.');
  // Copy copies what is shown.
  let copied = null;
  document.execCommand = command => { copied = command === 'copy' ? document.querySelector('textarea.sr-only')?.value : null; return true; };
  button(root.querySelector('.chat-actions'), 'Copy').click(); await flush();
  assert.equal(copied, 'Morning: the <b>science</b> museum.\nLunch nearby.');
  // A failed save keeps the editor open with the error; Cancel leaves the reply as it was.
  fail = true;
  edit.click();
  form = root.querySelector('.chat-edit-form');
  assert.equal(form.querySelector('textarea').value, 'Morning: the <b>science</b> museum.\nLunch nearby.', 'editing again starts from their version');
  form.querySelector('textarea').value = 'Something else';
  submit(form); await flush();
  assert.ok(root.querySelector('.chat-edit-form'), 'a failed save keeps the editor');
  assert.equal(note.textContent, 'The companion could not save this.');
  button(form, 'Cancel').click();
  assert.equal(root.querySelector('.chat-edit-form'), null);
  assert.equal(answer.textContent, 'Morning: the <b>science</b> museum.\nLunch nearby.');
  fail = false;
  // Restore original.
  button(marker, 'Restore original').click(); await flush();
  assert.deepEqual(posts.at(-1).body, { text: null });
  assert.equal(answer.textContent, 'Morning: museum.');
  assert.equal(root.querySelector('.chat-edited'), null);
  assert.equal(note.textContent, 'Restored the original reply.');
  // A saved edit is shown when the chat is reopened.
  const TURN2 = '9c3e1d2a-7b6f-4e5d-8a9b-0c1d2e3f4a5b';
  chat.open({ ...record, turns: [{ ...record.turns[0], id: TURN2, feedback: { edited: { text: 'Saved version', at: 1 } } }] });
  assert.equal(root.querySelector('.chat-answer').textContent, 'Saved version');
  assert.ok(root.querySelector('.chat-edited'));
  // A saved writing style is not a reply to edit.
  const TURN3 = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
  chat.open({ ...record, turns: [{ id: TURN3, request: 'Save my style', action: 'save-style', answer: { kind: 'text', text: 'Short.' } }] });
  assert.equal(root.querySelector('.chat-edit'), null);
});

test('state refresh updates a saved edit in place and leaves a dirty editor, focus and scroll alone', t => {
  const { document, window } = dom(t);
  const chat = conversationWorkspace({get:async()=>({})}, {canChat:()=>true, canEditReplies:()=>true});
  const scroll = document.createElement('div');
  scroll.className = 'body';
  scroll.append(chat.element);
  document.body.append(scroll);
  const original = {id:TURN, request:'Choose a venue', answer:{kind:'text',text:'Birch'}};
  const record = turn => ({ id:CHAT, kind:'conversation', recipeKind:'general', request:'Choose a venue',
    model:{id:'local'}, turns:[turn] });
  const saved = (text, at) => ({ ...original, feedback:{ edited:{text,at} }, replyRevision:at });
  const refresh = turn => chat.observe({tasks:[record(turn)],jobs:[]});
  chat.open(record(original));
  const answer = chat.element.querySelector('.chat-answer');
  scroll.scrollTop = 170;
  refresh(saved('Cedar', 1));
  assert.equal(chat.element.querySelector('.chat-answer'), answer);
  assert.equal(answer.textContent, 'Cedar');
  const edit = chat.element.querySelector('.chat-edit');
  edit.click();
  const form = chat.element.querySelector('.chat-edit-form');
  const field = form.querySelector('textarea');
  assert.equal(field.value, 'Cedar');
  field.value = 'My unsaved sentence';
  Object.defineProperty(document,'activeElement',{configurable:true,value:field});
  refresh(saved('Maple', 2));
  assert.equal(chat.element.querySelector('.chat-edit-form'), form);
  assert.equal(form.querySelector('textarea'), field);
  assert.equal(field.value, 'My unsaved sentence');
  assert.equal(document.activeElement, field);
  assert.equal(scroll.scrollTop, 170);
  button(form, 'Cancel').click();
  assert.equal(answer.textContent, 'Maple');
  refresh(saved('Cedar', 1));
  assert.equal(answer.textContent, 'Maple', 'an older poll cannot put the earlier edit back');
  assert.equal(answer.hidden, false);
  refresh({...original,replyRevision:3});
  assert.equal(answer.textContent, 'Birch');
  assert.equal(chat.element.querySelector('.chat-edited'), null);
  assert.equal(scroll.scrollTop, 170);
});

const revisionFixture = (t, post) => {
  const { document, window } = dom(t);
  const chat = conversationWorkspace({get:async()=>({}), post}, {canChat:()=>true, canEditReplies:()=>true});
  document.body.append(chat.element);
  const original = {id:TURN, request:'Choose a venue', answer:{kind:'text',text:'Birch'}};
  const record = (turn, id = CHAT) => ({id, kind:'conversation', recipeKind:'general', model:{id:'local'}, turns:[turn]});
  const saved = (text, replyRevision) => ({...original, replyRevision, ...(text === null ? {} : {feedback:{edited:{text, at:replyRevision}}})});
  const refresh = (...tasks) => chat.observe({tasks,jobs:[]});
  const text = () => chat.element.querySelector('.chat-answer').textContent;
  function edit(value) {
    chat.element.querySelector('.chat-edit').click();
    const form = chat.element.querySelector('.chat-edit-form');
    form.querySelector('textarea').value = value;
    form.dispatchEvent(new window.Event('submit', {cancelable:true}));
  }
  chat.open(record(original));
  return {chat, original, record, saved, refresh, text, edit};
};

test('older polls cannot replace two acknowledged edits before either appears in a poll', async t => {
  let revision = 0;
  const {chat, original, record, saved, refresh, text, edit} = revisionFixture(t, async (_path, {text}) =>
    ({turnId:TURN, edited:{text}, replyRevision:++revision}));
  edit('Cedar'); await flush();
  assert.equal(text(), 'Cedar');
  edit('Maple'); await flush();
  assert.equal(text(), 'Maple');
  refresh(record(saved('Cedar', 1)));
  assert.equal(text(), 'Maple');
  refresh(record(saved('Maple', 2)));
  refresh(record(saved('Cedar', 1)));
  assert.equal(text(), 'Maple');
  const other = '5f1d8f62-6a4b-4d0f-9d4e-2f9a3c1b7e11';
  const otherRecord = record(saved('Aspen', 4), other);
  refresh(record(saved('Cedar', 1)), otherRecord);
  chat.open(otherRecord);
  assert.equal(text(), 'Aspen', 'the same turn ID in a distinct conversation has its own revision');
  chat.open(record(original));
  assert.equal(text(), 'Maple', 'reopening cannot replace the latest committed edit with an older record');
});

test('a newer restore beats a local edit and a delayed edit acknowledgement', async t => {
  let resolveSave;
  const {chat, record, saved, refresh, text, edit} = revisionFixture(t, () => new Promise(resolve => { resolveSave = resolve; }));
  edit('Cedar');
  resolveSave({turnId:TURN, edited:{text:'Cedar'}, replyRevision:1});
  await flush();
  assert.equal(text(), 'Cedar');
  refresh(record(saved(null, 2)));
  assert.equal(text(), 'Birch', 'a restored original can match the text before the edit');
  edit('Maple');
  refresh(record(saved(null, 4)));
  resolveSave({turnId:TURN, edited:{text:'Maple'}, replyRevision:3});
  await flush();
  assert.equal(text(), 'Birch', 'a late save receipt cannot overwrite a newer restore');
  assert.equal(chat.element.querySelector('.chat-edited'), null);
  refresh(record(saved('Maple', 3)));
  assert.equal(text(), 'Birch');
  edit('Aspen');
  resolveSave({turnId:TURN, edited:{text:'Aspen'}, replyRevision:5});
  await flush();
  chat.element.querySelector('.chat-edit-restore').click();
  resolveSave({turnId:TURN, edited:null, replyRevision:6});
  await flush();
  refresh(record(saved('Aspen', 5)));
  assert.equal(text(), 'Birch', 'an acknowledged restore also supersedes older polls');
});

test('copyToClipboard prefers the async clipboard and reports when neither path works', async t => {
  const { document } = dom(t);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => Object.defineProperty(globalThis, 'navigator', original));
  let written = null;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => { written = text; } } } });
  assert.equal(await copyToClipboard('hello', document), true);
  assert.equal(written, 'hello');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  assert.equal(await copyToClipboard('hello', document), false, 'no clipboard and no execCommand');
});

test('setup is an inline card: explicit download, real progress, Stop through the cancel path, then a ready line', async t => {
  const { window } = dom(t);
  const posts = [];
  let state = { tasks: [], jobs: [] };
  const api = {
    get: async path => path.startsWith('/api/conversations/setup')
      ? { runtimeReady: true, modelCached: false, downloadGB: 2.1, model: 'mlx-community/Qwen3-4B-4bit' } : state,
    post: async (url, body) => { posts.push({ url, body }); return url.endsWith('/cancel') ? { ok: true } : { jobId: 'job-' + posts.length }; },
  };
  const chat = conversationWorkspace(api, { canChat: () => true });
  document.body.append(chat.element);
  const root = chat.element;
  const prompt = root.querySelector('[aria-label="Your question"]');
  const send = root.querySelector('.composer-send');
  const card = root.querySelector('.setup-card');
  const submit = async () => { root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true })); await flush(); };
  prompt.value = 'Explain tides'; prompt.dispatchEvent(new window.Event('input'));
  await submit();
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.state, 'needs-model');
  assert.equal(card.querySelector('.inline-card-title').textContent, 'This chat needs a local model');
  assert.equal(card.querySelector('.inline-card-model').textContent, 'Base model · Qwen3-4B-4bit');
  assert.equal(card.querySelector('.inline-card-meta').textContent, '2.1 GB download · runs on this Mac');
  assert.equal(root.querySelector('.chat-notice').dataset.kind, 'card', 'the status line defers to the card');
  assert.equal(send.disabled, true, 'Send cannot approve a download');
  await submit();
  assert.equal(posts.length, 0, 'submitting again is not an approval');
  assert.equal(prompt.value, 'Explain tides', 'the question stays in the composer while the card waits');
  button(card, 'Download and continue').click(); await flush();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.allowSetup, true);
  const chatId = posts[0].url.split('/')[3];
  const payload = posts[0].body;
  const record = { id: chatId, kind: 'conversation', recipeKind: 'general', request: 'Explain tides', turns: [], model: { id: 'mlx-community/Qwen3-4B-4bit', runtime: 'mlx' } };
  const observe = job => chat.observe(state = { tasks: [record], jobs: [{ taskId: chatId, kind: 'conversation-turn', payload, ...job }] });
  observe({ id: 'job-1', createdAt: 1, status: 'running', stage: 'Preparing Qwen3-4B-4bit · 512 of 2048 MB', progress: { completed: 512, total: 2048 } });
  assert.equal(card.dataset.state, 'downloading');
  assert.equal(card.querySelector('.inline-card-title').textContent, 'Getting Qwen3-4B-4bit ready');
  assert.match(card.querySelector('.inline-card-stage').textContent, /512 of 2048 MB/);
  const progress = card.querySelector('progress');
  assert.equal(progress.hidden, false);
  assert.equal(Number(progress.max), 2048);
  assert.equal(Number(progress.value), 512);
  assert.equal(button(card, 'Download and continue').hidden, true);
  observe({ id: 'job-1', createdAt: 1, status: 'running', stage: 'Checking files' });
  assert.equal(card.querySelector('progress').hidden, true, 'no progress bar without real progress');
  button(card, 'Stop').click(); await flush();
  assert.deepEqual(posts.at(-1), { url: '/api/jobs/job-1/cancel', body: undefined });
  observe({ id: 'job-1', createdAt: 1, status: 'cancelled' });
  assert.equal(card.hidden, true);
  const notice = root.querySelector('.chat-notice');
  assert.equal(notice.dataset.kind, 'stopped');
  assert.equal(notice.querySelector('.chat-status').textContent, 'Stopped.');
  assert.equal(prompt.value, 'Explain tides', 'a stopped request keeps the question');
  // Try again: approve, the model finishes preparing, then the reply arrives.
  await submit();
  assert.equal(card.dataset.state, 'needs-model');
  button(card, 'Download and continue').click(); await flush();
  const second = posts.at(-1);
  assert.equal(second.body.allowSetup, true);
  observe({ id: 'job-' + posts.length, createdAt: 2, payload: second.body, status: 'running', stage: 'Responding on this Mac' });
  assert.equal(card.hidden, true);
  const ready = root.querySelector('.chat-tail .chat-setup-ready');
  assert.ok(ready, 'a ready line replaces the card');
  assert.equal(ready.textContent, 'Qwen3-4B-4bit is ready');
  assert.equal(notice.dataset.kind, 'progress');
  assert.equal(notice.querySelector('.chat-status').textContent, 'Thinking…');
  assert.equal(button(notice, 'Stop').hidden, false, 'Thinking keeps the stop button');
  record.turns = [{ id: second.body.turnId, request: 'Explain tides', answer: { kind: 'text', text: 'The moon pulls the sea.' } }];
  observe({ id: 'job-' + posts.length, createdAt: 2, payload: second.body, status: 'ready' });
  const turn = root.querySelector('.chat-turn');
  assert.equal(turn.querySelector('.chat-setup-ready').textContent, 'Qwen3-4B-4bit is ready', 'the ready line stays with its reply');
  assert.equal(root.querySelector('.chat-tail .chat-setup-ready'), null);
  assert.equal(turn.querySelector('.chat-answer').textContent, 'The moon pulls the sea.');
});

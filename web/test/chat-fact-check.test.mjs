import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { chatFactCheck } from '../src/task-routing.js';
import { conversationWorkspace } from '../src/conversation.js';

const request = 'Verify the Apollo 11 lunar landing date with NASA.';

test('in-chat fact checks are explicitly sourced, bounded, and separate from editing', () => {
  assert.deepEqual(chatFactCheck(request), { query:'Apollo 11 lunar landing date', provider:'NASA' });
  assert.deepEqual(chatFactCheck('Look up Ada Lovelace birthplace on Wikipedia.'), { query:'Ada Lovelace birthplace', provider:'Wikipedia' });
  assert.equal(chatFactCheck('Change the title to First Footsteps.'), null);
  assert.equal(chatFactCheck('Check this draft for clarity.'), null);
  for (const text of ['Check Sunday hours on the library website.', 'Verify redacted@example.net with NASA.',
    'Verify this confidential project with NASA.', 'Verify Apollo 11 with NASA and rewrite the draft.',
    'Check Apollo 11 and send this note with NASA.']) assert.ok(chatFactCheck(text)?.error, text);
});

test('public handoff needs a separate confirmation and renders a sourced answer without replacing the draft', async t => {
  const { document, window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, Node:window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.Node; });
  const posts = [];
  let supportsLookup = true;
  const draft = 'First Footsteps\nThis is the keeper draft. It must stay on the Mac.';
  const task = { id:'test-chat', kind:'conversation', recipeKind:'general', prepared:{}, model:{id:'local'},
    turns:[{ id:'draft', request:'Revise the label', answer:{kind:'text', text:draft} }] };
  let snapshot = { tasks:[task], jobs:[] };
  const chat = conversationWorkspace({
    post:async (url, body) => { posts.push({url,body}); return {jobId:'lookup'}; },
    get:async () => snapshot,
  }, {canChat:()=>true, canResearch:()=>true, canFactCheck:()=>supportsLookup, canPlanTasks:()=>true});
  document.body.append(chat.element);
  chat.open(task);
  const form = chat.element.querySelector('form');
  const prompt = chat.element.querySelector('[aria-label="Your question"]');
  const send = form.querySelector('[type=submit]');
  const submit = async () => {
    form.dispatchEvent(new window.Event('submit', {cancelable:true}));
    await new Promise(resolve => setImmediate(resolve));
  };
  prompt.value = request;
  await submit();
  assert.equal(posts.length, 0);
  const card = chat.element.querySelector('.lookup-card');
  const button = label => [...card.querySelectorAll('button')].find(x=>x.textContent===label);
  assert.equal(card.hidden, false);
  assert.match(card.textContent, /Only “Apollo 11 lunar landing date” will be sent to NASA/);
  assert.equal(button('Search NASA').hidden, false);
  assert.equal(send.disabled, true, 'Send cannot confirm a lookup');
  const enter = new window.Event('keydown',{cancelable:true}); Object.defineProperty(enter,'key',{value:'Enter'});
  prompt.dispatchEvent(enter);
  assert.equal(posts.length, 0, 'Enter in the composer cannot confirm a lookup');
  await submit();
  assert.equal(posts.length, 0, 'submitting again cannot confirm a lookup');
  button('Not now').click();
  assert.equal(card.hidden, true);
  assert.equal(posts.length, 0);
  assert.equal(prompt.value, request);
  assert.equal(chat.element.querySelector('.chat-answer').textContent, draft);
  await submit();
  supportsLookup = false;
  chat.refreshCapabilities();
  assert.equal(card.hidden, true);
  await submit();
  assert.equal(posts.length,0);
  assert.match(chat.element.textContent, /Update the local companion/);
  supportsLookup = true;
  await submit();
  await submit();
  assert.equal(posts.length,0);
  button('Search NASA').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posts.length,1);
  assert.equal(posts[0].url, '/api/conversations/test-chat/turns');
  assert.equal(posts[0].body.parent, 'draft');
  assert.equal(posts[0].body.confirmPublicLookup, true);
  assert.equal(posts[0].body.allowSetup, false);
  assert.ok(!JSON.stringify(posts[0]).includes('keeper draft'));
  snapshot={ tasks:[{...task,turns:[...task.turns,{id:'check',request,
    answer:{kind:'research',text:'July 20, 1969.',claims:[{source:1,text:'July 20, 1969.',quote:'July 20, 1969.'}],
      sources:[{title:'Apollo 11',url:'https://www.nasa.gov/mission/apollo-11/',publisher:'NASA'}],pagesRead:1}}]}],
    jobs:[{id:'lookup',taskId:task.id,kind:'conversation-turn',status:'ready',createdAt:2}] };
  chat.observe(snapshot);
  assert.equal(chat.element.querySelector('.chat-answer').textContent,draft);
  assert.match(chat.element.querySelector('.research-answer').textContent,/July 20, 1969/);
  assert.ok(chat.element.querySelector('a[href="https://www.nasa.gov/mission/apollo-11/"]'));
});

test('an older research-capable companion never receives an in-chat lookup as a plain reply', async t => {
  const { document, window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, Node:window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.Node; });
  const chat = conversationWorkspace({post:assert.fail, get:assert.fail}, {canChat:()=>true, canResearch:()=>true});
  chat.open({ id:'legacy-chat', kind:'conversation', recipeKind:'general', prepared:{}, model:{id:'local'},
    turns:[{ id:'draft', request:'Revise the label', answer:{kind:'text', text:'Saved draft'} }] });
  const form = chat.element.querySelector('form');
  const field = chat.element.querySelector('[aria-label="Your question"]');
  field.value = request;
  for (let attempt=0; attempt<2; attempt++) {
    form.dispatchEvent(new window.Event('submit', {cancelable:true}));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.match(chat.element.textContent, /Update the local companion/);
  assert.equal(form.querySelector('[type=submit]').textContent, 'Send');
  assert.equal(field.value, request);
});

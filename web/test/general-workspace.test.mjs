import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';
import { conversationWorkspace } from '../src/conversation.js';

function dom(t, html) {
  const { window, document } = parseHTML(html);
  Object.assign(globalThis, { document, window, Node: window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('a reopened response shows exact same-chat excerpts from both speakers and supports older saved counts', t => {
  dom(t, '<html><body></body></html>');
  const chat = conversationWorkspace({}, { canChat: () => true });
  const previous = { id:'original', request:'Earlier: carve a <leaf>.', answer:{kind:'text',text:'Name: Reed Chime.'} };
  const reply = { id:'reply', request:'What name?', answer:{kind:'text',text:'Reed Chime',contextWindow:{
    used:1,total:4,expandedSearch:true,sources:[{turnId:'original',request:[9,14],response:[6,10]}],
  }} };
  const saved = { id:'test',kind:'conversation',recipeKind:'general',model:{id:'local'},request:previous.request,turns:[previous,reply] };
  chat.open(saved);
  const details = chat.element.querySelector('.chat-context-sources');
  assert.equal(details.querySelector('summary').textContent, 'Context from this chat');
  assert.match(details.textContent,/related wording/);
  assert.deepEqual([...details.querySelectorAll('.context-excerpt')].map(node => node.textContent), ['carve a <leaf>', 'Reed Chime']);
  assert.equal(details.querySelector('leaf'), null);
  chat.open({ ...saved, turns:[previous,{ ...reply, answer:{ ...reply.answer, contextWindow:{used:1,total:4} } }] });
  assert.equal(chat.element.querySelector('.chat-context-sources'), null);
  assert.match(chat.element.textContent, /latest 1 of 4 prior exchanges in full/);
});

test('file-free requests stay local by default and explicit starters keep the chosen workflow', async t => {
  const { window } = dom(t, '<html><body></body></html>');
  const calls = [], posts = [];
  const chat = conversationWorkspace({
    get: async path => {
      calls.push(path);
      return path.includes('/setup') ? { modelCached: true, runtimeReady: true } : { tasks: [], jobs: [] };
    },
    post: async (url, body) => { posts.push({ url, body }); return { jobId: 'next' }; },
    upload: assert.fail,
  }, { canChat:()=>true, canDraftEmail:()=>true, canMakeImage:()=>true, canResearch:()=>true, canPlanTrip:()=>true });
  const root=chat.element, field=root.querySelector('[aria-label="Your question"]');
  const submit=async text=>{
    field.value=text; field.dispatchEvent(new window.Event('input'));
    root.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
    await flush();
  };
  for (const [request,kind] of [
    ['Help me plan a hands-on workshop.', 'general'], ['What makes a good opening paragraph?', 'general'],
    ['Write a short poem about an oil painting.', 'general'], ['A checklist for moving day', 'general'],
    ['Tell a story about a rainy afternoon.', 'general'], ['Reply saying Thursday works.', 'email'],
    ['Sketch out a plan for a book club.', 'general'],
    ['Write a warm one-sentence note to Amélie for watering the plants.', 'email'],
    ['Can you write a short note to Amélie for watering the plants?', 'email'],
    ['Write a short note to Amélie. Do not include a subject line.', 'email'],
    ['Draft an email to Robin about the picture.', 'email'], ['Draw a picture of a hiking trail.', 'image'],
    ['Plan a trip to Washington, DC.', 'trip'], ['Research the northern lights with sources.', 'research'],
  ]) {
    chat.reset(); await submit(request);
    assert.equal(posts.at(-1).body.kind,kind,request);
    assert.equal(calls.at(-2),'/api/conversations/setup?kind='+kind);
    assert.equal(posts.at(-1).body.datasetId,undefined);
  }
  chat.reset();
  assert.deepEqual([...root.querySelectorAll('.chat-starters button')].filter(b=>!b.hidden).map(b=>b.textContent),
    ['Write an email','Analyse a spreadsheet','Fix my code','Explain something','Research a question','Plan a trip'],'at most six starters; the spreadsheet starter replaces the CSV trends page');
  const emailStarter=[...root.querySelectorAll('.chat-starters button')].find(b=>b.textContent==='Write an email');
  let focused=false;
  field.focus=()=>{focused=true;};
  emailStarter.click();
  assert.equal(focused,true);
  assert.equal(field.value,'');
  assert.equal(root.querySelector('.chat-original').open,false);
  assert.match(field.placeholder,/who are you writing to/i);
  await submit('Confirm Thursday at Birch Studio with Maya.');
  assert.equal(posts.at(-1).body.kind,'email');
  chat.reset();
  // Explicit research and trip starters keep their workflow even for a request
  // that automatic routing would send to an ordinary chat.
  for (const [title,kind] of [['Research a question','research'],['Plan a trip','trip']]) {
    chat.reset();
    [...root.querySelectorAll('.chat-starters button')].find(b=>b.textContent===title).click();
    await submit('Why does the sky look blue?');
    assert.equal(posts.at(-1).body.kind,kind,title);
    assert.equal(calls.at(-2),'/api/conversations/setup?kind='+kind);
  }
  chat.reset();
  const starter=[...root.querySelectorAll('.chat-starters button')].find(b=>b.textContent==='Create a picture');
  starter.click();
  assert.match(field.placeholder,/describe the picture/i);
  await submit('A quiet harbour at dawn');
  assert.equal(posts.at(-1).body.kind,'image');
  const first=posts.at(-1);
  const saved={ id:first.url.split('/')[3], kind:'conversation', recipeKind:'general', request:'Brainstorm a workshop',
    turns:[{id:first.body.turnId,request:'Brainstorm a workshop',answer:{kind:'text',text:'Try a zine workshop.'}}],
    model:{id:'local'},prepared:{ evidence:{ total:2,checks:[{label:'Writing'},{label:'Revision'}] } } };
  chat.open(saved);
  assert.equal(root.querySelectorAll('h1').length,1);
  assert.equal(root.querySelector('.chat-header h1').textContent,'Brainstorm a workshop','the header names the chat');
  assert.match(root.querySelector('.chat-answer').textContent,/zine/);
  await submit('Write an email invitation for that workshop.');
  assert.equal(posts.at(-1).body.kind,'general');
  assert.equal(posts.at(-1).body.parent,first.body.turnId);
});

test('a general-only companion opens to Conversation and resumes work across task types', async t => {
  const { document,window }=dom(t,await readFile(new URL('../index.html',import.meta.url),'utf8'));
  window.HTMLElement.prototype.scrollIntoView=()=>{};
  const saved={id:'workshop',kind:'conversation',recipeKind:'general',request:'Plan a workshop',model:{id:'local'},
    turns:[{id:'one',at:12,request:'Plan a workshop',answer:{kind:'text',text:'Begin with introductions.'}}]};
  const report={id:'csv',kind:'trend',request:'Monthly hours',trendResult:{completedAt:5,datasetName:'hours.csv'}};
  const original=globalThis.fetch;
  globalThis.fetch=async url=>new Response(JSON.stringify(url.endsWith('/health')
    ? {machine:{},runtimes:{},models:[],features:{generalConversations:true}}
    :url.endsWith('/tasks/workshop')?saved:{tasks:[report,saved],jobs:[]}),{headers:{'Content-Type':'application/json'}});
  t.after(()=>{globalThis.fetch=original});
  await import('../src/app.js');
  try {
    assert.equal(document.getElementById('connection-view').hidden,false);
    document.getElementById('pair-token').value='fixture';
    document.getElementById('pair-form').dispatchEvent(new window.Event('submit',{cancelable:true})); await flush();
    const page=document.getElementById('conversation-view');
    assert.equal(page.hidden,false);
    assert.equal(document.getElementById('new-chat').hidden,false);
    assert.equal(page.querySelector('[data-chat-id]'),null,'the chat list lives in the sidebar only');
    assert.equal(page.querySelector('h1').textContent,'What can I help with?');
    assert.deepEqual([...page.querySelectorAll('.chat-starters button')].filter(b=>!b.hidden).map(b=>b.textContent),['Fix my code','Explain something']);
    assert.equal(page.querySelector('.chat-file').hidden,true);
    assert.equal(page.querySelector('.recent-work'),null,'the sidebar lists recent work, not the landing');
    assert.equal(page.querySelector('.chat-privacy').hidden,true,'private chat lives in the composer menu, for local accounts');
    const sidebar=document.getElementById('sidebar');
    assert.equal(sidebar.querySelector('.sidebar-chat-title').textContent,'Plan a workshop');
    sidebar.querySelector('[data-chat-id]').click(); await flush();
    assert.equal(sidebar.querySelector('[data-chat-id]').getAttribute('aria-current'),'page');
    assert.match(page.querySelector('.chat-answer').textContent,/introductions/);
  } finally { document.getElementById('disconnect').click(); }
});

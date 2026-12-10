import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {conversationWorkspace} from '../src/conversation.js';
import {chatSidebar} from '../src/sidebar.js';
const tick = () => new Promise(resolve=>setImmediate(resolve));
function fixture(t, post) {
  const {window,document}=parseHTML('<html><body></body></html>');
  Object.assign(globalThis,{window,document,Node:window.Node});
  t.after(()=>{delete globalThis.window;delete globalThis.document;delete globalThis.Node;});
  let state={tasks:[],jobs:[]};
  const calls=[];
  const api={get:async path=>path.includes('/setup')?{modelCached:true,runtimeReady:true}:state,
    post:async(path,body)=>{calls.push({path,body});return post?post(path,body):{jobId:'job-'+calls.length};}};
  // The chat list lives in the app sidebar, fed by the workspace.
  const sidebar=chatSidebar({onOpenChat:id=>chat.selectChat(id),onNewChat:()=>chat.newChat()});
  const chat=conversationWorkspace(api,{canChat:()=>true,personalChats:()=>true,onHistory:sidebar.update});
  document.body.append(sidebar.element,chat.element);
  const field=chat.element.querySelector('[aria-label="Your question"]');
  return {chat,sidebar,calls,field,document,window,
    observe(value){state=value;chat.observe(value);},
    row(id){return sidebar.element.querySelector(`[data-chat-id="${id}"]`);},
    async send(text){field.value=text;field.dispatchEvent(new window.Event('input'));chat.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));await tick();}};
}
const record=(id,request,turns=[])=>({id,request,kind:'conversation',recipeKind:'general',createdAt:1,useModelMemory:false,model:{id:'same-cache'},prepared:{evidence:{total:0,checks:[]}},turns});
const turn=(id,request,text)=>({id,request,answer:{kind:'text',text}});
const job=(id,taskId,status,request,turnId)=>({id,taskId,status,kind:'conversation-turn',createdAt:2,payload:{request,turnId}});

test('switching chats routes replies and per-chat queue state, preserves drafts and searches all saved chats',async t=>{
 const f=fixture(t), a=record('a','Alpha'), b=record('b','Beta',[turn('b1','Beta','B answer')]);
 f.observe({tasks:[a,b,record('c','Gamma'),record('d','Delta',[turn('d1','Delta','needle <script>private</script>')])],jobs:[job('ja','a','running','Alpha','a1')]});
 f.row('a').click();
 assert.match(f.row('a').textContent,/Replying/);
 assert.equal(f.sidebar.element.querySelector('.new-chat').disabled,false);
 f.sidebar.element.querySelector('.new-chat').click();
 assert.equal(f.chat.element.querySelector('.chat-answer'),null);
 f.row('b').click();f.field.value='Unsent beta draft';
 f.row('a').click();f.row('b').click();assert.equal(f.field.value,'Unsent beta draft');
 const completed={...a,turns:[turn('a1','Alpha','Only A reply')]};
 f.observe({tasks:[completed,b],jobs:[job('ja','a','ready','Alpha','a1'),job('jb','b','queued','Beta followup','b2')]});
 assert.equal(f.chat.element.querySelector('.chat-answer').textContent,'B answer');
 assert.match(f.row('a').textContent,/Saved/);assert.match(f.row('b').textContent,/Queued/);
 f.row('a').click();assert.match(f.chat.element.querySelector('.chat-answer').textContent,/Only A reply/);
 f.observe({tasks:[completed,b,record('c','Gamma'),record('d','Delta',[turn('d1','Delta','needle <script>private</script>')])],jobs:[]});
 const search=f.sidebar.element.querySelector('[aria-label="Search chats"]');
 search.value='NEEDLE';search.dispatchEvent(new f.window.Event('input'));
 assert.equal(f.sidebar.element.querySelectorAll('[data-chat-id]').length,1);assert.ok(f.row('d'));
 assert.equal(f.sidebar.element.querySelector('script'),null);assert.equal(f.chat.element.querySelector('[data-chat-id]'),null,'one chat list only');
 const old=f.row('d');f.chat.observe({tasks:[record('d','Delta',[turn('d1','Delta','needle')])],jobs:[]});assert.equal(f.row('d'),old);
 search.value='absent';search.dispatchEvent(new f.window.Event('input'));assert.match(f.sidebar.element.querySelector('.sidebar-empty').textContent,/No chats/);
 f.chat.reset();assert.equal(search.value,'');assert.equal(f.sidebar.element.querySelectorAll('[data-chat-id]').length,0);
});

test('a delayed acknowledgement remains attached to its chat while a fresh private chat is submitted',async t=>{
 let resolveFirst; const f=fixture(t,(_p,_b)=>f.calls.length===1?new Promise(r=>resolveFirst=r):{jobId:'jb'});
 f.chat.open(record('seed','Private',[turn('s1','Private','Seed')]));f.chat.newChat();
 await f.send('Alpha secret violet-pear');const first=f.calls[0],a=first.path.split('/')[3];
 assert.equal(first.body.useModelMemory,false);assert.equal(first.body.parent,null);assert.equal(first.body.allowSetup,false);
 assert.match(f.row(a).textContent,/Sending/);
 f.chat.newChat();await f.send('Beta independent');const second=f.calls[1],b=second.path.split('/')[3];
 assert.notEqual(a,b);assert.equal(second.body.parent,null);assert.equal(second.body.useModelMemory,false);
 const bRecord=record(b,'Beta independent');
 f.observe({tasks:[record(a,'Alpha secret violet-pear'),bRecord],jobs:[job('ja',a,'running',first.body.request,first.body.turnId),job('jb',b,'queued',second.body.request,second.body.turnId)]});
 resolveFirst({jobId:'ja'});await tick();await tick();
 assert.equal(f.row(b).getAttribute('aria-current'),'page');assert.match(f.row(a).textContent,/Replying/);assert.match(f.row(b).textContent,/Queued/);
 assert.doesNotMatch(f.chat.element.querySelector('.chat-main').textContent,/Alpha secret/);
 f.row(a).click();assert.match(f.chat.element.querySelector('.chat-question').textContent,/Alpha secret/);
});

test('disconnect clears history and ignores a late submission response',async t=>{
 let done;const f=fixture(t,()=>new Promise(r=>done=r));await f.send('Synthetic private request');
 f.chat.reset();done({jobId:'old'});await tick();await tick();
 assert.equal(f.sidebar.element.querySelectorAll('[data-chat-id]').length,0);
 assert.equal(f.field.value,'');assert.equal(f.chat.element.querySelector('.chat-answer'),null);
});

test('uncertain submissions can reopen and retry the same turn, while memory-enabled chats retain their setting',async t=>{
 let rejectFirst;const f=fixture(t,()=>f.calls.length===1?new Promise((_r,reject)=>rejectFirst=reject):{jobId:'retried'});
 f.chat.open({...record('seed','Memory enabled'),useModelMemory:true});f.chat.newChat();
 await f.send('Synthetic uncertain request');const first=f.calls[0],id=first.path.split('/')[3];
 assert.equal(first.body.useModelMemory,true);
 f.chat.newChat();rejectFirst(Error('Connection lost'));await tick();
 assert.match(f.row(id).textContent,/Check submission/);
 f.row(id).click();assert.equal(f.field.value,first.body.request);
 f.chat.element.querySelector('form').dispatchEvent(new f.window.Event('submit',{cancelable:true}));await tick();
 assert.equal(f.calls[1].path,first.path);assert.equal(f.calls[1].body.turnId,first.body.turnId);
});

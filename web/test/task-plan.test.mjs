import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { conversationWorkspace } from '../src/conversation.js';

test('open-ended chat reviews the actual request, invalidates consent on edits and keeps the model for follow-ups', async t => {
  const {window,document}=parseHTML('<html><body></body></html>');
  Object.assign(globalThis,{window,document,Node:window.Node});
  t.after(()=>{delete globalThis.window;delete globalThis.document;delete globalThis.Node;});
  const calls=[],plan={key:'a'.repeat(64),modelId:'reviewed-model',capability:'Text conversation',reason:'Fits this Mac',
    hardware:{memoryGB:8,availableGB:5,diskGB:6},downloadGB:2.3};
  const api={get:async()=>({tasks:[],jobs:[]}),post:async(path,body)=>{
    calls.push({path,body});
    if(path.endsWith('/plan'))return {plan,modelCached:false,runtimeReady:true,downloadGB:2.3};
    return {jobId:'job'};
  }};
  const chat=conversationWorkspace(api,{canChat:()=>true,canPlanTasks:()=>true});
  document.body.append(chat.element);
  const field=chat.element.querySelector('[aria-label="Your question"]');
  const type=(node,text)=>{node.value=text;node.dispatchEvent(new window.Event('input'));};
  const submit=async()=>{chat.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));await new Promise(r=>setImmediate(r));};
  type(field,'Design a rehearsal schedule.');await submit();
  assert.equal(calls.length,1);assert.equal(calls[0].body.request,field.value);
  assert.match(chat.element.querySelector('.chat-setup').textContent,/reviewed-model.*8 GB/);
  type(field,'Compare two rehearsal schedules.');await submit();
  assert.equal(calls.length,2);assert.equal(calls[1].path,'/api/conversations/plan');
  const card=chat.element.querySelector('.setup-card');
  assert.equal(card.hidden,false);assert.equal(card.dataset.state,'needs-model');
  assert.match(card.textContent,/This chat needs a local model/);assert.match(card.textContent,/reviewed-model/);
  assert.match(card.textContent,/2\.3 GB download · runs on this Mac/);assert.match(card.textContent,/Fits this Mac/);
  await submit();assert.equal(calls.length,2,'sending again never approves the download');
  [...card.querySelectorAll('button')].find(b=>b.textContent==='Download and continue').click();
  await new Promise(r=>setImmediate(r));const queued=calls[2];
  assert.equal(queued.body.allowSetup,true);assert.equal(queued.body.planKey,plan.key);
  const record={id:queued.path.split('/')[3],kind:'conversation',recipeKind:'general',model:{id:plan.modelId,runtime:'mlx'},
    taskPlan:plan,prepared:{selected:'baseline',taskBrief:{objective:'Compare schedules',deliverable:'Comparison',constraints:[]},evidence:{checks:[],total:0}},
    turns:[{id:queued.body.turnId,request:queued.body.request,answer:{kind:'text',text:'Schedule A finishes earlier.'}}]};
  chat.open(record);type(field,'Keep the same musicians and try a later start.');await submit();
  assert.equal(calls.length,4);assert.equal(calls[3].body.parent,queued.body.turnId);
  assert.equal(calls[3].body.planKey,undefined);
  record.turns.push({id:calls[3].body.turnId,request:calls[3].body.request,answer:{kind:'text',text:'Later schedule.'}});
  chat.open(record);type(field,'An unfinished follow-up');
  const req=chat.element.querySelector('[aria-label="Example request"]'),answer=chat.element.querySelector('[aria-label="Preferred answer"]');
  const button=name=>[...chat.element.querySelectorAll('button')].find(b=>b.textContent===name);
  for(let i=0;i<6;i++){type(req,'example '+i);type(answer,'response '+i);button('Add example').click();}
  button('Test and tune on this Mac').click();await new Promise(r=>setImmediate(r));
  assert.equal(calls.at(-1).body.mode,'tune');assert.equal(calls.at(-1).body.examples.length,6);
  assert.equal(field.value,'An unfinished follow-up');
});

test('a first message joins the active text model download in one submission', async t => {
  const {window,document}=parseHTML('<html><body></body></html>');
  Object.assign(globalThis,{window,document,Node:window.Node});
  t.after(()=>{delete globalThis.window;delete globalThis.document;delete globalThis.Node;});
  const setup={id:crypto.randomUUID(),kind:'chat-setup',status:'running',stage:'250 MB received',createdAt:1,payload:{revision:'test'}};
  const state={tasks:[],jobs:[setup]}, calls=[];
  const api={get:async()=>state,post:async(path,body)=>{
    calls.push({path,body});
    if(path.endsWith('/plan'))return {modelCached:false,runtimeReady:false,setupJobId:setup.id,plan:{key:'a'.repeat(64),modelId:'local',capability:'Text'}};
    return {jobId:'queued-reply'};
  }};
  const chat=conversationWorkspace(api,{canChat:()=>true,canPlanTasks:()=>true});
  chat.observe(state);
  const field=chat.element.querySelector('[aria-label="Your question"]');
  assert.match(chat.element.querySelector('.chat-preparation').textContent,/250 MB received/);
  assert.equal(field.disabled,false);
  field.value='Help me plan a workshop.';
  chat.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,2);
  assert.equal(calls[1].body.setupJobId,setup.id);
  assert.equal(calls[1].body.allowSetup,false);
  assert.equal(calls[1].body.request,'Help me plan a workshop.');
});

test('an instant plan submits from the ordinary composer without granting setup consent', async t => {
  const {document, window} = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {document, Node:window.Node});
  t.after(() => { delete globalThis.document; delete globalThis.Node; });
  const posts = [];
  const prompt = 'Give a first hint to solve 5x + 3 = 18.';
  const chat = conversationWorkspace({
    get:async () => ({tasks:[], jobs:[]}),
    post:async (path, body) => {
      posts.push({path, body});
      if (path.endsWith('/plan')) return body.request === prompt
        ? {kind:'general', instantReply:true}
        : {kind:'general', modelCached:false, runtimeReady:false, downloadGB:1};
      return {jobId:'ready'};
    },
  }, {canChat:()=>true, canPlanTasks:()=>true});
  const form = chat.element.querySelector('form');
  const field = chat.element.querySelector('[aria-label="Your question"]');
  const submit = async request => {
    field.value = request;
    field.dispatchEvent(new window.Event('input'));
    form.dispatchEvent(new window.Event('submit', {cancelable:true}));
    await new Promise(resolve => setImmediate(resolve));
  };
  await submit(prompt);
  assert.equal(posts.length,2);
  assert.equal(posts[0].body.instantReplyVersion,1);
  assert.match(posts[1].path,/\/turns$/);
  assert.equal(posts[1].body.allowSetup,false);
  assert.equal(posts[1].body.planKey,undefined);
  assert.equal(posts[1].body.parent,null);
  chat.reset();
  await submit('Explain how a clutch works.');
  assert.equal(posts.length,3);
  assert.equal(chat.element.querySelector('.setup-card').hidden,false);
  assert.match(chat.element.querySelector('.setup-card').textContent,/This chat needs a local model.*1\.0 GB download/);
});

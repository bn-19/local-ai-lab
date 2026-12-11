import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {parseHTML} from 'linkedom';
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
// Make this a reusable model runs from the chat (the Create a tool page is
// retired). Stop before the companion acknowledges creation must survive
// navigation attempts: the card stays until creation is confirmed stopped.
test('saved-task navigation cannot discard Stop before creation acknowledgement',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const {document,window}=parseHTML(await readFile(new URL('../index.html',import.meta.url),'utf8'));
 globalThis.document=document;globalThis.window=window;globalThis.Node=window.Node;window.HTMLElement.prototype.scrollIntoView=()=>{};
 Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||'';},set(value){for(const o of this.querySelectorAll('option'))o.toggleAttribute('selected',o.value===value);}});
 const original=globalThis.fetch;let acknowledge,stopped=false,creates=0,cancels=0,uploads=0,typedUploads=0;const toolBodies=[];
 const dataset={id:'csv',name:'sales.csv',rows:7,columns:['InvoiceNo','StockCode','Quantity','UnitPrice'].map(name=>({name,type:'INTEGER'}))};
 globalThis.fetch=async (url,options)=>{let result;
  if(url.endsWith('/api/health'))result={machine:{},models:[],runtimes:{},features:{reusableTools:true,generalConversations:true,salesConversations:true}};
  else if(url.endsWith('/api/state'))result={tasks:[{id:'old',request:'Existing report',status:'ready',dashboard:{kpis:[],charts:[]}}],jobs:[]};
  // A chat import keeps text columns; a reusable model reads the file once, with types.
  else if(url.endsWith('/api/trends/datasets')){uploads++;result={...dataset,id:'csv-text',columns:dataset.columns.map(c=>({...c,type:'VARCHAR'}))};}
  else if(url.endsWith('/api/datasets')){typedUploads++;result=dataset;}
  else if(url.endsWith('/api/tools/recommend'))result={compatible:true,model:{},setup:{runtimeReady:true,modelCached:true},reasons:[]};
  else if(url.endsWith('/api/tools')&&options?.method==='POST'){creates++;toolBodies.push(JSON.parse(options.body));return new Promise(resolve=>acknowledge=()=>resolve(new Response(JSON.stringify({taskId:'new',jobId:'job'}),{headers:{'Content-Type':'application/json'}})));}
  else if(url.endsWith('/api/jobs/job/cancel')){cancels++;stopped=true;result={};}
  else if(url.endsWith('/api/jobs/job'))result={id:'job',taskId:'new',status:stopped?'cancelled':'running'};
  else if(url.endsWith('/api/tools'))result=[];
  else throw Error('Unexpected request '+url);
  return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
 };
 const click=node=>node.dispatchEvent(new window.Event('click'));
 const $=id=>document.getElementById(id);
 try{
  await import('../src/app.js');$('pair-token').value='fixture';$('pair-form').dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();
  assert.equal($('conversation-view').hidden,false);
  const chat=$('conversation-view');
  // Attach the CSV in the composer: a chip; nothing is uploaded until Send.
  // The composer's input is the first file input in the conversation view.
  const input=chat.querySelector('input[type=file]');
  assert.equal(input.getAttribute('aria-label'),'File to attach');
  Object.defineProperty(input,'files',{configurable:true,value:[{name:'sales.csv',size:111}]});input.dispatchEvent(new window.Event('change'));await flush();
  assert.equal(uploads,0);assert.equal(typedUploads,0);assert.equal(chat.querySelector('.file-chip').hidden,false);assert.equal(chat.querySelector('.file-chip').dataset.state,'chosen');
  const prompt=chat.querySelector('[aria-label="Your question"]');
  prompt.value='Make me a reusable sales report I can run every week';prompt.dispatchEvent(new window.Event('input'));
  chat.querySelector('form.chat-composer').dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();
  const card=chat.querySelector('.chat-flow .chat-tool-card');
  assert.ok(card,'a repeatable request offers Make this a reusable model in the chat');
  assert.equal(typedUploads,1,'the attached file is read once, with column types, for the model');
  assert.equal(uploads,0,'and never as a text-only chat import too');
  assert.equal(card.querySelector('.chat-tool-file').hidden,true,'no second file choice when the attachment can be used');
  assert.match(card.querySelector('h2').textContent,/Make this a reusable model/);
  assert.equal(card.querySelector('input[aria-label="Tool description"]').value,'Make me a reusable sales report I can run every week','the request prefills the description');
  assert.match(chat.querySelector('.chat-flow .chat-attachment').textContent,/sales\.csv/);
  // Review, then approve: nothing is created before the approval click.
  card.querySelector('.tool-builder form').dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();
  assert.equal(creates,0);
  click(card.querySelector('[data-action=start-learning]'));await flush();
  assert.equal(creates,1);assert.equal(toolBodies[0].datasetId,'csv','the chat attachment is the training file');
  assert.equal(card.querySelector('.tool-builder').hidden,true);assert.equal(card.querySelector('.tool-build-surface').hidden,false);
  click(card.querySelector('[data-action=stop-build]'));
  // Navigation is held while Stop waits for the companion.
  click(document.querySelector('.sidebar-heading[data-view=models]'));await flush();
  click($('other-work-list').querySelector('button'));await flush();
  assert.equal($('conversation-view').hidden,false,'opening other saved work waits for the build to stop');
  click($('new-chat'));await flush();
  assert.ok(chat.querySelector('.chat-flow .chat-tool-card'),'a new chat cannot discard the card');
  assert.equal(card.querySelector('.tool-build-surface').hidden,false);assert.match(card.querySelector('.tool-build-surface h1').textContent,/Stopping/);
  acknowledge();await flush();assert.equal(creates,1);assert.equal(cancels,1);assert.match(card.querySelector('.tool-build-surface').textContent,/This run stopped/);
  // Once stopped, Models and Other saved work open again.
  click(document.querySelector('.sidebar-heading[data-view=models]'));await flush();
  assert.equal($('models-view').hidden,false);
  assert.ok([...$('other-work-list').querySelectorAll('h3')].some(node=>node.textContent==='Existing report'));
 }finally{click($('disconnect'));globalThis.fetch=original;delete globalThis.document;delete globalThis.window;delete globalThis.Node;}
});

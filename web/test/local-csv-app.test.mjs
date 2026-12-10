import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseHTML} from 'linkedom';
const flush=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));};
test('saved CSV dashboards keep their measures and follow-up controls across datasets',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {document,window}=parseHTML(await readFile(new URL('../index.html',import.meta.url),'utf8'));
 globalThis.document=document;globalThis.window=window;globalThis.Node=window.Node;window.HTMLElement.prototype.scrollIntoView=()=>{};
 const tasks=[{id:'factory',request:'Compare cycle time',dashboard:{kpis:[{label:'mean: cycle_minutes',value:12}],charts:[],source:{measure:{operation:'mean',column:'cycle_minutes'},groupColumn:'station'}}},{id:'legacy',request:'Sales by region',dashboard:{kpis:[{label:'mean: revenue',value:50}],charts:[],source:{measure:{operation:'mean',column:'revenue'},groupColumn:'region'}}}].map(t=>({...t,status:'ready'}));
 const original=globalThis.fetch;
 globalThis.fetch=async url=>new Response(JSON.stringify(url.endsWith('/health')?{machine:{},runtimes:{},models:[]}:url.endsWith('/state')?{tasks,jobs:[]}:tasks.find(t=>url.endsWith('/tasks/'+t.id))),{headers:{'Content-Type':'application/json'}});
 try{
  await import('../src/app.js');
  assert.equal(document.getElementById('connection-view').hidden,false);
  assert.equal(document.getElementById('mac-download').hidden,false);
  assert.match(document.querySelector('#mac-download a.primary').getAttribute('href'),/Local-Lab-Mac-App\.zip$/);
  assert.equal(document.getElementById('pair-options').open,false);
  document.getElementById('pair-token').value='fixture';document.getElementById('pair-form').dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();
  assert.equal(document.getElementById('workspace-view').hidden,false);
  assert.equal(document.getElementById('mac-download').hidden,true);
  assert.equal(document.querySelector('.tool-builder'),null,'reusable models are made from a chat, not this page');assert.equal(document.querySelector('.quick-task').open,true);assert.match(document.getElementById('workspace-heading').textContent,/one-time tasks/);
  document.querySelector('.sidebar-heading[data-view=models]').dispatchEvent(new window.Event('click'));await flush();
  const buttons=[...document.querySelectorAll('#other-work-list button')];assert.equal(buttons.length,2);
  for (const [index, button] of buttons.entries()) {
    button.dispatchEvent(new window.Event('click')); await flush();
    assert.ok(document.getElementById('followup'));
    assert.ok(document.getElementById('dashboard').textContent.includes(tasks[index].dashboard.kpis[0].label));
  }
 }finally{globalThis.fetch=original;delete globalThis.document;delete globalThis.window;delete globalThis.Node;}
});

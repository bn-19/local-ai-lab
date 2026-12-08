import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { conversationWorkspace } from '../src/conversation.js';

test('saved writing guide reopens and new notes explicitly exclude previous facts', async t => {
 const {window,document}=parseHTML('<html><body></body></html>');
 globalThis.document=document;globalThis.Node=window.Node;
 t.after(()=>{delete globalThis.document;delete globalThis.Node;});
 const posts=[];
 const task={id:'saved',recipeKind:'general',model:{id:'local'},writingStyle:{text:'Use Shipped / Risks / Next. Missing deadlines: date not set.'},prepared:{evidence:{total:2,checks:[{label:'writing'},{label:'revision'}]}},turns:[{id:'old',request:'Last week',answer:{kind:'text',text:'Old project facts'}}]};
 const api={post:async(p,b)=>{posts.push(b);return {jobId:'new'};},get:async()=>({tasks:[task],jobs:[]})};
 const chat=conversationWorkspace(api,{canChat:()=>true});document.body.append(chat.element);chat.open(task);
 const button=label=>[...chat.element.querySelectorAll('button')].find(b=>b.textContent===label);
 assert.match(chat.element.querySelector('.writing-guide-text').textContent,/date not set/);
 button('New update with this style').click();
 const prompt=chat.element.querySelector('[aria-label="Your question"]');prompt.value='Fresh notes, new owner';
 chat.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
 await new Promise(setImmediate);
 assert.equal(posts[0].mode,'fresh');assert.equal(posts[0].parent,'old');assert.equal(posts[0].request,'Fresh notes, new owner');
 assert.equal(button('Save writing style').disabled,true,'a queued draft cannot race a style save');
});

test('a fresh conversation can select a legacy guide without carrying its parent or facts',async t=>{
 const {window,document}=parseHTML('<html><body></body></html>');globalThis.document=document;globalThis.Node=window.Node;t.after(()=>{delete globalThis.document;delete globalThis.Node;});
 const posts=[];const old={id:'legacy',recipeKind:'general',createdAt:1,writingStyle:{text:'Short weekly updates',savedAt:2},turns:Array.from({length:40},()=>({id:'old',request:'Cedar facts',answer:{text:'Cedar'}})),model:{id:'local'}};
 const api={get:async p=>p.includes('/setup')?{runtimeReady:true,modelCached:true}:{tasks:[old],jobs:[]},post:async(p,b)=>{posts.push(b);return {jobId:'new'};}};
 const chat=conversationWorkspace(api,{canChat:()=>true});document.body.append(chat.element);chat.observe({tasks:[old],jobs:[]});
 const button=[...chat.element.querySelectorAll('button')].find(x=>x.textContent.startsWith('Use guide ·'));assert.ok(button);button.click();
 chat.element.querySelector('[aria-label="Your question"]').value='Maple weekly update\nInez owns the review.';
 chat.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));await new Promise(setImmediate);
 assert.equal(posts[0].guideId,'legacy');assert.equal(posts[0].parent,null);assert.equal(posts[0].kind,'general');assert.equal(posts[0].history,undefined);
});

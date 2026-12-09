import test from 'node:test';import assert from 'node:assert/strict';import {parseHTML} from 'linkedom';
import {personalProfiles} from '../src/personal-profiles.js';import {conversationWorkspace} from '../src/conversation.js';
const kinds={writing:{label:'Writing',fields:{tone:['direct','warm'],format:['paragraph','bullets']}},image:{label:'Image',fields:{style:['flat comic','watercolor'],palette:['teal and gold','black and white']}}};
const choose=(el,v)=>{for(const o of el.options)o.selected=false;[...el.options].find(o=>o.value===v).selected=true;el.dispatchEvent(new window.Event('change'));};
function dom(t){const {document,window}=parseHTML('<html><body></body></html>');Object.assign(globalThis,{document,window,Node:window.Node});t.after(()=>{delete globalThis.document;delete globalThis.window;delete globalThis.Node;});}
test('profile UI starts default and adaptation off, requires reviewed examples, clears on account reset',async t=>{
 dom(t);const calls=[],p={id:'p',name:'Writer',kind:'writing',revision:1,preferences:{tone:'direct',format:'paragraph'},examples:[],versions:[],activeVersion:'original',adaptationEnabled:false};const snapshot={profiles:[p],profileKinds:kinds,jobs:[]};
 const panel=personalProfiles({get:async()=>snapshot,post:async(path,body)=>{calls.push({path,body});return p;}});document.body.append(panel.element);panel.update(snapshot);
 assert.equal(panel.selected(),null);choose(panel.element.querySelector('[aria-label="Personal profile"]'),'p');assert.equal(panel.selected().id,'p');
 assert.equal(panel.element.querySelector('[aria-label="Allow background weight updates"]').checked,false);
 const add=[...panel.element.querySelectorAll('button')].find(b=>b.textContent==='Approve example');assert.equal(add.disabled,true);
 const request=panel.element.querySelector('[aria-label="Reviewed example request"]'),response=panel.element.querySelector('[aria-label="Reviewed preferred answer"]');request.value='Synthetic request';response.value='Synthetic answer';request.dispatchEvent(new window.Event('input'));assert.equal(add.disabled,true);
 const approve=panel.element.querySelector('[aria-label="Approve sanitized example"]');approve.checked=true;approve.dispatchEvent(new window.Event('input'));assert.equal(add.disabled,false);add.click();await new Promise(r=>setImmediate(r));
 assert.equal(calls[0].body.reviewedCorrections,true);assert.equal(calls[0].body.containsPrivateMaterial,false);assert.equal(calls[0].body.sourceChatId,undefined);
 panel.reset(true);assert.equal(panel.selected(),null);assert.equal(request.value,'');assert.doesNotMatch(panel.element.textContent,/Writer/);
});
test('fresh profile chats send only the selected profile and New chat returns to the untouched default',async t=>{
 dom(t);const posts=[],p={id:crypto.randomUUID(),name:'Images',kind:'image',revision:1,preferences:{style:'flat comic',palette:'teal and gold'},examples:[],versions:[],activeVersion:'original'};
 const snapshot={profiles:[p],profileKinds:kinds,tasks:[],jobs:[]};
 const chat=conversationWorkspace({get:async path=>path.includes('setup')?{modelCached:true,runtimeReady:true}:snapshot,post:async(path,body)=>{posts.push({path,body});return {jobId:'j'};}},{canChat:()=>true,canMakeImage:()=>true});chat.observe(snapshot);
 choose(chat.element.querySelector('[aria-label="Personal profile"]'),p.id);
 const input=chat.element.querySelector('[aria-label="Your question"]');input.value='A new boat';input.dispatchEvent(new window.Event('input'));chat.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));await new Promise(r=>setImmediate(r));
 assert.equal(posts[0].body.kind,'image');assert.equal(posts[0].body.profileId,p.id);assert.equal(posts[0].body.parent,null);assert.equal(posts[0].body.history,undefined);
 chat.newChat();input.value='Say hello';input.dispatchEvent(new window.Event('input'));chat.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));await new Promise(r=>setImmediate(r));assert.equal(posts[1].body.profileId,undefined);assert.equal(posts[1].body.kind,'general');
});

test('creating a new profile submits only named reviewed fields',async t=>{
 dom(t);let body;const panel=personalProfiles({post:async(_p,b)=>{body=b;throw Error('Captured');},get:assert.fail});panel.update({profileKinds:kinds,profiles:[]});document.body.append(panel.element);
 panel.element.querySelector('[aria-label="Profile name"]').value='Personal writing';choose(panel.element.querySelector('[aria-label="Profile type"]'),'writing');
 [...panel.element.querySelectorAll('button')].find(b=>b.textContent==='Approve and save preferences').click();await new Promise(r=>setImmediate(r));
 assert.equal(body.kind,'writing');assert.deepEqual(body.preferences,{tone:'direct',format:'paragraph'});assert.equal(body.approved,true);
});

test('older companions do not show profile controls or advertise unsupported profile mutations',async t=>{
 dom(t);
 let calls=0;
 const panel=personalProfiles({get:assert.fail,post:async()=>{calls++;}});
 const normal={tasks:[],jobs:[],datasets:[]};
 panel.update(normal);assert.equal(panel.element.hidden,true);
 [...panel.element.querySelectorAll('button')].find(x=>x.textContent==='Approve and save preferences').click();
 await new Promise(r=>setImmediate(r));assert.equal(calls,0);assert.deepEqual(panel.input(),{});
 panel.update({...normal,profileKinds:kinds,profiles:[]});assert.equal(panel.element.hidden,false);
 panel.update(normal);assert.equal(panel.element.hidden,true);
});

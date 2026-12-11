import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { chatSettings } from '../src/chat-settings.js';

test('chat delete gives Cancel focus and returns to the opener on Escape or Cancel', async t=>{
  const {document,window}=parseHTML('<html><body></body></html>');
  Object.assign(globalThis,{document,Node:window.Node});
  t.after(()=>{delete globalThis.document;delete globalThis.Node;});
  let focused, deleted=0;
  const calls=[];
  window.HTMLElement.prototype.focus=function(){focused=this;};
  const settings=chatSettings({post:async(...args)=>calls.push(args),get:async()=>({})},
    {deleted:()=>deleted++});
  document.body.append(settings.element);
  settings.update({id:'synthetic-chat'},false);
  const dialog=settings.element.querySelector('dialog');
  dialog.showModal=()=>dialog.setAttribute('open','');
  dialog.close=()=>dialog.removeAttribute('open');
  const [cancel,confirm]=dialog.querySelectorAll('button');
  const trigger=[...settings.element.querySelectorAll('button')].find(button=>button.textContent==='Delete this chat');
  trigger.click();
  assert.equal(dialog.hasAttribute('open'),true);
  assert.equal(focused,cancel);
  assert.deepEqual(calls,[],'opening the prompt never deletes');
  dialog.dispatchEvent(new window.Event('cancel',{cancelable:true}));
  assert.equal(dialog.hasAttribute('open'),false);
  assert.equal(focused,trigger);
  confirm.click();
  assert.deepEqual(calls,[],'the closed confirmation cannot delete');
  trigger.click();
  cancel.click();
  assert.equal(focused,trigger);
  trigger.click();
  confirm.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[['/api/conversations/synthetic-chat/delete',{confirm:true}]]);
  assert.equal(deleted,1);
});

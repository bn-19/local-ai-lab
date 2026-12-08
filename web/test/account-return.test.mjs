import test from 'node:test';
import assert from 'node:assert/strict';
import {restoreAccount} from '../src/account-return.js';
test('return credentials survive temporary outages and are cleared only when rejected',async t=>{
 const actions=[];
 globalThis.window={localLabNativeCapabilities:{protectedAccountReturn:true},webkit:{messageHandlers:{accountCredential:{postMessage:async input=>{actions.push(input.action);return input.action==='read'?'saved-credential':'';}}}}};
 t.after(()=>delete globalThis.window);
 for(const status of [undefined,500,503]){
   actions.length=0;
   assert.equal(await restoreAccount({post:async()=>{throw Object.assign(Error('unavailable'),{status});}}),null);
   assert.deepEqual(actions,['read']);
 }
 actions.length=0;
 await restoreAccount({post:async()=>{throw Object.assign(Error('invalid'),{status:401});}});
 assert.deepEqual(actions,['read','clear']);
 let accepted;actions.length=0;
 const result=await restoreAccount({post:async()=>({token:'session',account:{id:'owner'}}),acceptAccount:value=>{accepted=value;}});
 assert.equal(accepted,'session');assert.equal(result.account.id,'owner');assert.deepEqual(actions,['read']);
});

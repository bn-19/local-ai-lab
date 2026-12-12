import assert from 'node:assert/strict';
import {mock} from 'node:test';
const calls=[];
mock.module('../../lib/conversation-model.mjs',{namedExports:{
 localTextSetup:async()=>({model:{id:'local',runtime:'mlx'},modelCached:true,runtimeReady:true}),
 textModelBinding:async(_j,t)=>({prepared:t.prepared,binding:{}}),
 generateText:async(_j,_m,_b,input,signal)=>{signal.throwIfAborted();calls.push(input);return {value:input.request.includes('meeting room Cedar')?'Tuesday in Cedar':input.request.includes('Change the day to Friday')?'Friday in Cedar':input.request.includes('Summarize')?{text:'Use bullets. Missing deadline: date not set.'}:'A bounded JSON string draft',elapsedMs:1};},
}});
const {generalTurn}=await import('../../lib/general-conversation.mjs');
const task={model:{id:'local',runtime:'mlx'},turns:[
 {id:'old',request:'Old project facts',answer:{text:'Old draft'}},
 {id:'fresh',action:'fresh',request:'New project facts',answer:{text:'New draft'}},
 {id:'save',action:'save-style',request:'Save guide',answer:{text:'Saved guide'}},
],writingStyle:{text:'Saved rules'}};
const signal=new AbortController().signal;
const run=(mode,request='New notes')=>generalTurn({id:'job',payload:{mode,request,parent:'save'}},task,signal,async()=>{});
const first=await run('respond');
assert.equal(first.answer.text,'A bounded JSON string draft');
task.prepared=first.prepared;calls.length=0;
const saved=await run('save-style');
assert.equal(saved.writingStyle.sourceTurn,'save');
assert.match(saved.writingStyle.text,/date not set/);
assert.equal(saved.action,'save-style');
calls.length=0;
const fresh=await run('fresh');
assert.equal(fresh.action,'fresh');
assert.deepEqual(calls[0].history,[]);
assert.equal(calls[0].writingStyle,'Saved rules');
calls.length=0;
await run('respond','Revise only the new draft');
assert.deepEqual(calls[0].history,[{request:'New project facts',response:'New draft'}]);
// A reply the person rewrote is history as their version, like the chat shows it.
task.turns[1]={...task.turns[1],feedback:{rating:'good',at:1,edited:{text:'My own draft',at:2}}};
calls.length=0;
await run('respond','Revise only the new draft');
assert.deepEqual(calls[0].history,[{request:'New project facts',response:'My own draft'}]);
const aborted=new AbortController();aborted.abort();
await assert.rejects(generalTurn({payload:{mode:'fresh',request:'notes'}},task,aborted.signal,async()=>{}));

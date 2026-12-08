import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {weeklyGuide} from '../../lib/weekly-writing.mjs';
const calls=[];
mock.module('../../lib/conversation-model.mjs',{namedExports:{
 localTextSetup:async()=>({model:{id:'local',runtime:'mlx'},modelCached:true,runtimeReady:true}),
 textModelBinding:async(_j,t)=>({prepared:t.prepared,binding:{}}),
 generateText:async(_j,_m,_b,input,signal)=>{signal.throwIfAborted();calls.push(input);return {elapsedMs:1,value:input.notes?{sections:input.notes.map(()=> 'Next')}:input.request.includes('meeting room Cedar')?'Tuesday in Cedar':'Friday in Cedar'};},
}});
const {generalTurn}=await import('../../lib/general-conversation.mjs');
const teaching='Learn my weekly update style: Shipped / Risks / Next, at most 150 words.';
const preference='Use date not set for missing deadlines.';
let task={id:crypto.randomUUID(),model:{id:'local',runtime:'mlx'},writingStyle:weeklyGuide([teaching,preference]),turns:[{id:crypto.randomUUID(),request:'Cedar weekly update\nAna owns review; no deadline agreed.',answer:{text:'Cedar old draft',sourceNotes:{title:'Cedar weekly update',notes:['Ana owns review; no deadline agreed.']}}}]};
async function run(request,mode='respond'){
 const result=await generalTurn({id:crypto.randomUUID(),payload:{mode,request,parent:task.turns.at(-1).id}},task,new AbortController().signal,async()=>{});
 task={...task,prepared:result.prepared,...(result.writingStyle?{writingStyle:result.writingStyle}:{}),turns:[...task.turns,{id:crypto.randomUUID(),request,...result}]};return result;
}
for(const mode of ['respond','fresh']){
 const result=await run('Maple weekly update\nInez owns the materials deadline: date not set',mode);
 assert.match(result.answer.text,/Maple/);assert.match(result.answer.text,/Inez/);assert.doesNotMatch(result.answer.text,/Cedar|Ana/);
 assert.equal(result.action,'fresh');
}
await run('Maple weekly update\nThe May 12 launch is confirmed. No date changes are planned\nInez owns the review; no deadline agreed.');
const off=await run('Stop adding date not set.');assert.equal(off.writingStyle.missingDeadline,false);
assert.doesNotMatch(off.answer.text,/date not set/);
task=JSON.parse(JSON.stringify(task));
const next=await run('Pine weekly update\nTess owns the review; no deadline agreed.');
assert.doesNotMatch(next.answer.text,/date not set|Maple|May 12/);
const on=await run('Use date not set for missing deadlines.');assert.equal(on.writingStyle.missingDeadline,true);assert.match(on.answer.text,/date not set/);

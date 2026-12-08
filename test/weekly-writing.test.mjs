import test from 'node:test';
import assert from 'node:assert/strict';
import {weeklyGuide, readWeeklyNotes, renderWeekly, weeklyLabels, draftWeekly} from '../lib/weekly-writing.mjs';
const teaching='Teach my weekly project update style. One headline then Shipped / Risks / Next. Bullets, at most 150 words.';
const correction='For a missing deadline, write the literal words date not set beside that task.';
const guide=weeklyGuide([teaching,correction]);
test('the exact teaching survives and deadlines are annotated only on the undated source item',()=>{
 assert.deepEqual(guide.teaching,[teaching,correction]);
 const notes=readWeeklyNotes('Elm weekly update\n- Dana shipped search on April 1.\n- Jules targets April 9, conditional on approval; not committed.\n- Dana will write recovery notes. No deadline agreed.');
 const result=renderWeekly(notes,['Shipped','Next','Next'],guide);
 assert.match(result.text,/Jules targets April 9, conditional on approval; not committed\.\n/);
 assert.match(result.text,/Dana will write recovery notes\. No deadline agreed — date not set\./);
 assert.deepEqual(result.items.map(x=>x.source),notes.notes);
 assert.equal(result.text.split('date not set').length-1,1);
});
test('missing-date variants stay with their source while tentative and withdrawn targets remain unchanged',()=>{
 for(const phrase of ['No replacement date','Deadline remains unset','Date TBD','No agreed deadline','Deadline not yet agreed','without a deadline']){
  const source='Kai owns the review. '+phrase+'.';
  assert.match(renderWeekly({title:'Elm',notes:[source]},['Next'],guide).text,/date not set/);
 }
 const source='Kai targets May 2; date remains tentative. The former May 1 target is withdrawn.';
 assert.equal(renderWeekly({title:'Elm',notes:[source]},['Risks'],guide).items[0].text,source);
});
test('coverage, format and length failures do not publish a partial draft',()=>{
 assert.throws(()=>weeklyLabels(['Next'],2));
 assert.throws(()=>weeklyLabels(['Completed'],1));
 assert.throws(()=>renderWeekly({title:'Elm',notes:['word '.repeat(160)]},['Next'],guide),/No facts were removed/);
 assert.equal(readWeeklyNotes('Teach my weekly update style\nShipped\nRisks\nNext'),null);
 assert.equal(readWeeklyNotes('a single paragraph'),null);
});
test('malformed model assignment retries without changing notes; cancellation prevents publication',async()=>{
 let calls=0;
 const notes={title:'Elm',notes:['Dana finished the audit.','Kai targets next week.']};
 const run=await draftWeekly({}, {}, {},notes,guide,new AbortController().signal,async()=>{},async()=>({value:{sections:++calls===1?['Next']:['Shipped','Next']},elapsedMs:1}));
 assert.equal(calls,2);assert.equal(run.modelMs,2);assert.deepEqual(run.answer.sourceNotes,notes);
 const controller=new AbortController();
 await assert.rejects(draftWeekly({}, {}, {},notes,guide,controller.signal,async()=>{},async()=>{controller.abort();return {value:{sections:['Shipped','Next']},elapsedMs:1};}));
});

test('confirmed dates and no date changes never mean a missing deadline; disabling wins',()=>{
 const source='The May 12 launch is confirmed. No date changes are planned';
 assert.equal(renderWeekly({title:'Maple',notes:[source]},['Next'],guide).items[0].text,source);
 const off=weeklyGuide([...guide.teaching,'Stop adding date not set.'],guide);
 assert.equal(off.missingDeadline,false);
 assert.equal(renderWeekly({title:'Maple',notes:['Inez will write the review; no deadline agreed.']},['Next'],off).items[0].text,'Inez will write the review; no deadline agreed.');
 const restored=weeklyGuide(off.teaching,JSON.parse(JSON.stringify(off)));
 assert.equal(restored.missingDeadline,false);
});

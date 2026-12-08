import test from 'node:test';import assert from 'node:assert/strict';
import {reusableWritingGuide,writingGuides} from '../lib/writing-guides.mjs';
const oldId='12345678-1234-1234-1234-123456789abc';
const old={id:oldId,kind:'conversation',recipeKind:'general',createdAt:1,turns:Array.from({length:40},()=>({request:'Teach my weekly update style: Shipped / Risks / Next.',answer:{text:'Cedar secret facts'}})),writingStyle:{text:'Weekly update. Shipped / Risks / Next.',savedAt:2}};
test('legacy guides remain selectable at the turn cap, with no project history imported',()=>{
 const guide=reusableWritingGuide({['task:'+oldId]:old},oldId,'general');
 assert.equal(guide.id,oldId);assert.equal(guide.version,'weekly-source-v1');
 assert.equal(guide.turns,undefined);assert.equal(guide.model,undefined);assert.doesNotMatch(guide.text,/Cedar/);
 assert.throws(()=>reusableWritingGuide({['task:'+oldId]:old},oldId,'email'),/conversation type/);
});
test('the newest saved preference wins across copies of a guide',()=>{
 const newer={...old,id:'new',writingStyle:{...old.writingStyle,id:oldId,savedAt:5,version:'weekly-source-v1',missingDeadline:false,teaching:['Teach my weekly update style: Shipped / Risks / Next.','Use date not set for missing deadlines.','Stop adding date not set.']}};
 const snapshot={['task:'+oldId]:old,'task:new':newer};assert.equal(writingGuides(snapshot).size,1);
 assert.equal(reusableWritingGuide(snapshot,oldId,'general').missingDeadline,false);
});
test('a legacy email draft masquerading as a guide is rejected before it can leak project facts',()=>{
 const source={...old,recipeKind:'email',writingStyle:{text:'Hi Mia,\nThe workshop is confirmed at Oak Studio.',savedAt:3}};
 assert.throws(()=>reusableWritingGuide({['task:'+oldId]:source},oldId,'email'),/contains an email draft/);
});

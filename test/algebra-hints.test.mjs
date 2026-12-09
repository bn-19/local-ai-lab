import test from 'node:test';
import assert from 'node:assert/strict';
import {algebraHint} from '../lib/algebra-hints.mjs';

test('a one-step hint identifies the inverse operation without solving',()=>{
 const q='I am solving 4x + 7 = 31. Give me one useful hint as a question, no answer.';
 const hint=algebraHint(q);
 assert.match(hint,/subtract 7 from both sides/);
 assert.doesNotMatch(hint,/x\s*=|\b6\b/);
 const next=algebraHint('I subtracted 7 from both sides. Give me the next hint.',[{request:q}]);
 assert.match(next,/divide both sides by 4/);
 assert.doesNotMatch(next,/x\s*=|\b6\b/);
 const fresh='I am solving -3y - 8 = 10. Give me just the first hint.';
 assert.match(algebraHint(fresh),/add 8 to both sides/);
 assert.match(algebraHint('I added 8 to both sides. Give me the next hint.',[{request:fresh}]),/divide both sides by -3/);
 assert.match(algebraHint('Give me one hint to solve 5m = 40.'),/divide both sides by 5/);
});
test('does not carry equations from unrelated turns or override a full-solution request',()=>{
 const q='Give me one hint for 4x + 7 = 31.';
 assert.equal(algebraHint('Do not give hints. Solve 4x + 7 = 31.'),null);
 assert.equal(algebraHint('Give me a hint to solve 4x + 7 = 31, then give the answer.'),null);
 assert.equal(algebraHint('Give me a hint for x^2 + 7 = 31.'),null);
 assert.equal(algebraHint('Give me a hint for 1/2x + 7 = 31.'),null);
 assert.equal(algebraHint('Give me a hint for 4x + 7 = 2x.'),null);
 assert.equal(algebraHint('I subtracted 7 from both sides. Give me the next hint.',[{request:q},{request:'Write a short poem.'}]),null);
 assert.equal(algebraHint('Give me one hint while comparing 0.6 and 0.58.',[{request:q}]),null);
 assert.match(algebraHint('Give me a hint for 2z - 9 = 8.',[{request:q}]),/add 9/);
});

test('keeps the last supported exercise across narrated steps, never across a new topic',()=>{
 const initial={request:'Give me a hint for 2x - 7 = 9.'};
 const wrong={request:'I subtracted 7 from both sides. Give me another hint.'};
 assert.match(algebraHint(wrong.request,[initial]),/add 7/);
 assert.match(algebraHint('I already added 7 to both sides. Give me the next hint.',[initial,wrong]),/divide both sides by 2/);
 assert.equal(algebraHint('I already added 7 to both sides. Give me the next hint.',[initial,{request:'Give me a hint about my history essay.'}]),null);
});

test('validates the entire equation before offering a deterministic hint', () => {
 for (const expression of [
   '3 + 2x + 5 = 17', 'x + 2x + 5 = 17', '5 * 2x + 5 = 17', '(2x + 5 = 17',
   '2x + 5 = 17 -', '2x + 5 = 17,5', '2x + 5 = 17 % 3', '2x + 5 = 17abc',
   '2x + 5 = 17 +', '2x + 5 = 17 and 3x + 5', '2x + 5 = 17\\sqrt{2}', '2x + 5 = 17.5',
 ]) assert.equal(algebraHint('Give me a hint for '+expression+'.'), null, expression);
 assert.match(algebraHint('Give me a hint for '+String.fromCharCode(96)+'2x − 5 = 17'+String.fromCharCode(96)+'.'), /add 5/);
 assert.match(algebraHint('Give me a hint: 2x + 5 = 17'), /subtract 5/);
 assert.equal(algebraHint('Give me a hint: 3 + 2x + 5 = 17'),null);
 assert.match(algebraHint('Give me a hint for (2x + 5 = 17), as a question, no answer.'), /subtract 5/);
});

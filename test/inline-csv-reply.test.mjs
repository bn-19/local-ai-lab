import test from 'node:test';
import assert from 'node:assert/strict';
import {inlineCsvTotals} from '../lib/inline-csv-reply.mjs';
test('calculates bounded inline group totals without an inference',()=>{
 assert.equal(inlineCsvTotals('This CSV lists hours by project. Add the hours for each project and sort highest total first. Return only two lines in the format Project: total.\nproject,hours\nOrchid,2\nMaple,4\nOrchid,5\nMaple,2\nOrchid,1'),'Orchid: 8\nMaple: 6');
 assert.equal(inlineCsvTotals('Sum the units for each item in this CSV. Return only two lines in the format Item: total, largest total first.\nunits,item\n3,Quartz\n-6,Amber\n4,Quartz\n8,Amber'),'Quartz: 7\nAmber: 2');
});
test('does not infer a schema, constraints or malformed input',()=>{
 const start='Sum the units for each item. Return only two lines in the format Item: total, largest total first.';
 assert.equal(inlineCsvTotals(start+'\nitem,units\nQuartz,3.5\nAmber,1'),null);
 assert.equal(inlineCsvTotals(start+'\nitem,hours\nQuartz,3\nAmber,1'),null);
 assert.equal(inlineCsvTotals(start+'\nitem,units\nQuartz,3'),null);
 assert.equal(inlineCsvTotals("Omit Quartz. "+start+'\nitem,units\nQuartz,3\nAmber,1'),null);
 assert.equal(inlineCsvTotals(start.replace('largest','smallest')+'\nitem,units\nQuartz,3\nAmber,1'),null);
});

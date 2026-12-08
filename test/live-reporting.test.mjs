import test from 'node:test';
import assert from 'node:assert/strict';
import {validateMapping,validateReportingPlan,reportSQL,retailMapping} from '../lib/live-reporting.mjs';
test('live report rejects invented operations and columns; identifiers are quoted',()=>{
 const d={columns:Object.values(retailMapping).map(name=>({name,type:['Quantity','UnitPrice'].includes(name)?'DOUBLE':'VARCHAR'}))};
 assert.deepEqual(validateMapping(d,retailMapping),retailMapping);
 assert.throws(()=>validateMapping(d,{...retailMapping,quantity:'DROP TABLE'}),/Missing/);
 assert.throws(()=>validateReportingPlan({metric:'revenue',returns:'include',scope:'all',sql:'DELETE'}),/unsupported/);
 assert.throws(()=>validateReportingPlan({metric:'sql',returns:'include',scope:'all'}),/unsupported/);
 const sql=reportSQL('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',{...retailMapping,product:'a"b'},{metric:'average_order_value',returns:'exclude',scope:'merchandise'});
 assert.ok(sql.summary.includes('count(DISTINCT "InvoiceNo")'));
 assert.ok(sql.summary.includes('"a""b"'));
 assert.ok(sql.summary.includes('"Quantity" >= 0'));
});

test('a repeated CSV column cannot pass setup or generate report SQL',()=>{
 const d={columns:Object.values(retailMapping).map(name=>({name,type:'DOUBLE'}))};
 const plan={metric:'revenue',returns:'include',scope:'all'};
 for(const mapping of [{...retailMapping,unitPrice:'Quantity'},{...retailMapping,product:'InvoiceNo'}]){
  assert.throws(()=>validateMapping(d,mapping),/different CSV column/);
  assert.throws(()=>reportSQL('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',mapping,plan),/different CSV column/);
 }
 assert.match(reportSQL('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',retailMapping,plan).summary,/"Quantity" AS DOUBLE\) \* CAST\("UnitPrice"/);
});

test('a two-unit row at 20 each calculates 40 in DuckDB',async()=>{
 const {DuckDBInstance}=await import('@duckdb/node-api');
 const db=await DuckDBInstance.create(':memory:');
 const c=await db.connect();
 try{
  const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  await c.run('CREATE TABLE "d_'+id+'" AS SELECT \'001\' AS "InvoiceNo", \'Test item\' AS "StockCode", 2 AS "Quantity", 20 AS "UnitPrice"');
  const {summary}=reportSQL(id,retailMapping,{metric:'revenue',returns:'include',scope:'all'});
  assert.equal((await c.runAndReadAll(summary)).getRowObjectsJson()[0].revenue,40);
 }finally{c.closeSync();db.closeSync();}
});

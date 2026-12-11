import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('the CSV dashboard preserves observed zero, missing measures and empty months', async () => {
  const original = process.cwd();
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'local-lab-dashboard-months-'));
  process.chdir(scratch);
  try {
    const { dashboard, profile, root } = await import('../lib/data.mjs');
    const id = 'a79ab182-18bb-43c8-a1da-f44f4b540140';
    const csv = [
      'date,station,amount',
      '2025-01-08,Wood,2',
      '2025-01-24,Wood,-2',
      '2025-02-01,Wood,',
      '2025-03-16,Print,7',
      '2025-04-05,Wood,1.23456789e120',
      '2025-05-20,Wood,-1.23456789e120',
      '9999-07-02,Wood,1',
    ].join('\n') + '\n';
    await mkdir(path.join(root, 'data'), { recursive:true });
    await writeFile(path.join(root, 'data', id + '.csv'), csv);
    const dataset = await profile(id,'Synthetic workshop.csv');
    const task = { measure:{operation:'sum',column:'amount'}, groupColumn:'station',
      dateColumn:'date', filterColumn:'station', negativePolicy:'include' };
    const filter = { column:'station', value:'Wood' };
    const trend = result => result.charts.find(chart => chart.kind === 'line').points;

    const result = await dashboard(dataset,task,filter);
    const points = trend(result);
    assert.deepEqual(points.slice(0,5), [
      {label:'2025-01',value:0,rows:2},
      {label:'2025-02',value:null,rows:1},
      {label:'2025-03',value:null,rows:0},
      {label:'2025-04',value:1.23456789e120,rows:1},
      {label:'2025-05',value:-1.23456789e120,rows:1},
    ]);
    assert.equal(points.length,240,'the far-future outlier must not generate an unbounded range');
    assert.deepEqual(points.at(-1),{label:'2044-12',value:null,rows:0});
    assert.equal(result.source.filteredRows,6);

    const nonnegative = await dashboard(dataset,{...task,negativePolicy:'exclude'},filter);
    assert.deepEqual(trend(nonnegative).slice(0,3),[
      {label:'2025-01',value:2,rows:2},
      {label:'2025-02',value:null,rows:1},
      {label:'2025-03',value:null,rows:0},
    ]);
    assert.deepEqual(trend(nonnegative)[4],{label:'2025-05',value:null,rows:1});
    assert.equal(nonnegative.source.filteredRows,3,'the headline row count retains its existing filter policy');

    const counted = await dashboard(dataset,{...task,measure:{operation:'count'}},filter);
    assert.deepEqual(trend(counted).slice(1,3),[
      {label:'2025-02',value:1,rows:1},
      {label:'2025-03',value:null,rows:0},
    ]);
    assert.deepEqual(trend(await dashboard(dataset,task,{...filter,value:'Unlisted'})),[]);
  } finally {
    process.chdir(original);
    await rm(scratch,{recursive:true,force:true});
  }
});

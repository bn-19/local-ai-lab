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
      '2001-02-01,Sparse,0',
      '2001-03-01,Sparse,',
      '2025-04-05,Sparse,1250',
      '2025-05-20,Sparse,850',
      '9999-07-02,Far,1',
      '2025-02-02,Far,3',
    ].join('\n') + '\n';
    await mkdir(path.join(root, 'data'), { recursive:true });
    await writeFile(path.join(root, 'data', id + '.csv'), csv);
    const dataset = await profile(id,'Synthetic workshop.csv');
    const task = { measure:{operation:'sum',column:'amount'}, groupColumn:'station',
      dateColumn:'date', filterColumn:'station', negativePolicy:'include' };
    const filter = { column:'station', value:'Wood' };
    const monthly = result => result.charts.find(chart => chart.kind === 'line');
    const trend = result => monthly(result).points;

    const result = await dashboard(dataset,task,filter);
    const points = trend(result);
    assert.deepEqual(points.slice(0,5), [
      {label:'2025-01',value:0,rows:2},
      {label:'2025-02',value:null,rows:1},
      {label:'2025-03',value:null,rows:0},
      {label:'2025-04',value:1.23456789e120,rows:1},
      {label:'2025-05',value:-1.23456789e120,rows:1},
    ]);
    assert.equal(points.length,5);
    assert.deepEqual(monthly(result).earlierPoints,[]);
    assert.equal(result.source.filteredRows,5);

    const nonnegative = await dashboard(dataset,{...task,negativePolicy:'exclude'},filter);
    assert.deepEqual(trend(nonnegative).slice(0,3),[
      {label:'2025-01',value:2,rows:2},
      {label:'2025-02',value:null,rows:1},
      {label:'2025-03',value:null,rows:0},
    ]);
    assert.deepEqual(trend(nonnegative)[4],{label:'2025-05',value:null,rows:1});
    assert.equal(nonnegative.source.filteredRows,2,'the headline row count retains its existing filter policy');

    const counted = await dashboard(dataset,{...task,measure:{operation:'count'}},filter);
    assert.deepEqual(trend(counted).slice(1,3),[
      {label:'2025-02',value:1,rows:1},
      {label:'2025-03',value:null,rows:0},
    ]);
    const sparse=await dashboard(dataset,task,{...filter,value:'Sparse'});
    assert.equal(sparse.kpis[0].value,2100);
    const long=monthly(sparse);
    assert.equal(long.points.length,40);
    assert.deepEqual(long.points[0],{label:'2022-02',value:null,rows:0});
    assert.deepEqual(long.points.slice(-2),[
      {label:'2025-04',value:1250,rows:1},
      {label:'2025-05',value:850,rows:1},
    ]);
    assert.deepEqual(long.earlierPoints,[
      {label:'2001-02',value:0,rows:1},
      {label:'2001-03',value:null,rows:1},
    ],'distant observations survive without generating their surrounding empty months');

    const far=monthly(await dashboard(dataset,task,{...filter,value:'Far'}));
    assert.equal(far.points.length,40,'the far-future outlier cannot generate an unbounded range');
    assert.deepEqual(far.points.at(-1),{label:'9999-07',value:1,rows:1});
    assert.deepEqual(far.earlierPoints,[{label:'2025-02',value:3,rows:1}]);

    const single=monthly(await dashboard(dataset,task,{...filter,value:'Print'}));
    assert.deepEqual(single.points,[{label:'2025-03',value:7,rows:1}]);
    assert.deepEqual(single.earlierPoints,[]);
    const empty=monthly(await dashboard(dataset,task,{...filter,value:'Unlisted'}));
    assert.deepEqual(empty.points,[]);
    assert.deepEqual(empty.earlierPoints,[]);
  } finally {
    process.chdir(original);
    await rm(scratch,{recursive:true,force:true});
  }
});

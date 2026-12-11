import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { chartView, statisticalInsightsView } from '../src/dashboard.js';

function dom(t) {
  const {document,window}=parseHTML('<html><body></body></html>');
  Object.assign(globalThis,{document,Node:window.Node});
  t.after(()=>{ delete globalThis.document; delete globalThis.Node; });
  return window;
}
function openTable(view, window) {
  const details=view.querySelector('details');
  details.open=true;
  details.dispatchEvent(new window.Event('toggle'));
  return [...details.querySelectorAll('tbody tr')].map(row=>[...row.children].map(cell=>cell.textContent));
}
test('comparison rows keep full group names, exact values and a common signed zero at finite extremes', t=>{
  const window=dom(t);
  const points=[
    {label:'North Annex ceramics',value:Number.MAX_VALUE},
    {label:'North Annex textiles',value:-Number.MAX_VALUE},
    {label:'South Annex woodworking',value:0},
    {label:'Tiny',value:Number.MIN_VALUE},
    {label:'No group total',value:null},
  ];
  const view=chartView({kind:'bar',title:'Workshop hours',points});
  const rows=[...view.querySelectorAll('.chart-comparison-row')];
  assert.deepEqual(rows.map(row=>row.querySelector('.chart-comparison-label').textContent),points.slice(0,4).map(point=>point.label));
  assert.deepEqual(rows.map(row=>row.querySelector('line').getAttribute('x1')),['50','50','50','50']);
  assert.deepEqual(rows.slice(0,2).map(row=>[row.querySelector('rect').getAttribute('x'),row.querySelector('rect').getAttribute('width')]),[['50','50'],['0','50']]);
  assert.equal(rows[2].querySelector('rect'),null);
  assert.deepEqual(rows.map(row=>row.querySelector('strong').textContent),['1.80e+308','-1.80e+308','0','4.94e-324']);
  assert.deepEqual(openTable(view,window),points.slice(0,4).map(point=>[point.label,String(point.value)]));
});
test('a capped comparison still makes every original value available in the table',t=>{
  const window=dom(t);
  const points=Array.from({length:43},(_,i)=>({label:'Station '+i,value:i}));
  const view=chartView({kind:'bar',title:'All stations',points});
  assert.equal(view.querySelectorAll('.chart-comparison-row').length,40);
  assert.match(view.querySelector('summary').textContent,/first 40 plotted/);
  assert.deepEqual(openTable(view,window).at(-1),['Station 42','42']);
});
test('a line leaves a gap in bounded geometry and keeps a zero observation',t=>{
  const window=dom(t);
  const points=[Number.MAX_VALUE,-Number.MAX_VALUE,null,null,0,Number.MIN_VALUE]
    .map((value,i)=>({label:'Jan '+i,value,rows:i===3?0:1}));
  const view=chartView({kind:'line',title:'Workshop trend',points});
  assert.equal(view.querySelectorAll('.chart-line').length,2);
  assert.equal(view.querySelectorAll('.chart-dot').length,5);
  assert.doesNotMatch(view.querySelector('svg').outerHTML,/Infinity|NaN/);
  assert.ok([...view.querySelectorAll('svg text')].every(node=>node.textContent.length<=12));
  assert.deepEqual(openTable(view,window).slice(2),[
    ['Jan 2','No value'],['Jan 3','No rows'],['Jan 4','0'],['Jan 5',String(Number.MIN_VALUE)],
  ]);
});


test('the monthly plot discloses its range and retains earlier observations in the exact table',t=>{
  const window=dom(t);
  const points=[
    {label:'2025-03',value:null,rows:0},
    {label:'2025-04',value:1250,rows:1},
    {label:'2025-05',value:850,rows:1},
  ];
  const earlierPoints=[
    {label:'2001-02',value:0,rows:1},
    {label:'2001-03',value:null,rows:1},
  ];
  const chart={kind:'line',title:'Monthly trend',points,earlierPoints};
  const view=chartView(chart);
  assert.match(view.textContent,/Plot covers 2025-03 to 2025-05\. 2 earlier months are in the exact table\./);
  assert.equal(view.querySelectorAll('.chart-line').length,1);
  assert.match(view.querySelector('svg').textContent,/2025-05/);
  assert.doesNotMatch(view.querySelector('svg').textContent,/2001/);
  assert.deepEqual(openTable(view,window),[
    ['2001-02','0'],['2001-03','No value'],['2025-03','No rows'],['2025-04','1250'],['2025-05','850'],
  ]);
  assert.match(statisticalInsightsView({charts:[chart]}).textContent,/From 2001-02 to 2025-05, the selected measure changed from 0 to 850/);
});

test('saved monthly charts without history metadata plot recent available months and keep their exact values',t=>{
  const window=dom(t);
  const points=Array.from({length:42},(_,i)=>({label:'Period '+(i+1),value:i}));
  const view=chartView({kind:'line',title:'Saved monthly chart',points});
  assert.match(view.textContent,/Plot covers Period 3 to Period 42\. 2 earlier months are in the exact table\./);
  assert.equal(view.querySelectorAll('.chart-dot').length,41);
  assert.deepEqual(openTable(view,window)[0],['Period 1','0']);
  assert.equal(view.querySelectorAll('tbody tr').length,42);

  const single=chartView({kind:'line',title:'Single month',points:[{label:'2025-05',value:0,rows:1}]});
  assert.match(single.querySelector('svg').textContent,/2025-05/);
  assert.doesNotMatch(single.textContent,/earlier/);
  const empty=chartView({kind:'line',title:'Empty',points:[],earlierPoints:[]});
  assert.match(empty.textContent,/No values for this filter/);
  assert.equal(empty.querySelector('details'),null);
});

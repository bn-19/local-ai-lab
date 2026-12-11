import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { chartView } from '../src/dashboard.js';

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

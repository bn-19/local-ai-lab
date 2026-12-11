const valuesFormat = new Intl.NumberFormat('en-US', {maximumFractionDigits:2});
const axisFormat = new Intl.NumberFormat('en-US', {notation:'compact',maximumFractionDigits:1});
export const number = value => typeof value === 'number' && Number.isFinite(value) ? valuesFormat.format(value) : String(value ?? '—');
export function element(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== false && value != null) node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child != null) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}
function svgNode(tag, attrs = {}, text = '') {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key,value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text) node.textContent = text;
  return node;
}
let chartSeq = 0;
// Rounded top corners only, so bars sit flat on the baseline.
function barPath(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
export function chartView(chart) {
  const points = (chart.points || []).filter(p => Number.isFinite(Number(p.value))).map(p => ({ label:String(p.label), value:Number(p.value) }));
  const line = chart.kind === 'line';
  const head = element('div', {class:'chart-head'}, element('h3',{},chart.title));
  const box = element('section', {class:`chart chart--${line?'trend':'comparison'}`}, head);
  if (!points.length) return box.appendChild(element('p',{class:'chart-empty'},'No values for this filter.')), box;
  const shown = points.slice(0,40);
  head.append(element('span',{class:'chart-meta'},`${points.length} ${line?(points.length===1?'period':'periods'):(points.length===1?'group':'groups')}`));
  const width=line?640:360, height=280, left=52, right=line?64:12, top=24, bottom=36;
  let max=Math.max(0,...shown.map(p=>p.value)); const min=Math.min(0,...shown.map(p=>p.value));
  if(max===min)max=min+1;
  const range=max-min || 1, plotH=height-top-bottom, plotW=width-left-right;
  const y=v=>top+(max-v)/range*plotH;
  const svg=svgNode('svg',{viewBox:`0 0 ${width} ${height}`,role:'img','aria-label':`${chart.title}. Exact values are in the data table below.`});
  for(let i=0;i<4;i++) {
    const value=min+range*i/3, yy=y(value);
    svg.append(svgNode('line',{x1:left,y1:yy,x2:width-right,y2:yy,class:value===0||i===0?'chart-grid chart-baseline':'chart-grid'}));
    svg.append(svgNode('text',{x:left-12,y:yy+4,'text-anchor':'end',class:'chart-axis'},axisFormat.format(value)));
  }
  const x=i=>left+(chart.kind==='bar' ? (i+.5)*plotW/shown.length : (shown.length===1 ? plotW/2 : i*plotW/(shown.length-1)));
  if(line) {
    const id=`chart-fill-${++chartSeq}`;
    const grad=svgNode('linearGradient',{id,x1:0,y1:0,x2:0,y2:1});
    grad.append(svgNode('stop',{offset:'0%',class:'chart-fill-top'}),svgNode('stop',{offset:'100%',class:'chart-fill-bottom'}));
    const defs=svgNode('defs');defs.append(grad);svg.append(defs);
    const path=shown.map((p,i)=>`${i?'L':'M'}${x(i)},${y(p.value)}`).join(' ');
    const base=y(Math.max(min,0));
    svg.append(svgNode('path',{d:`${path} L${x(shown.length-1)},${base} L${x(0)},${base} Z`,class:'chart-area',style:`fill:url(#${id})`}));
    svg.append(svgNode('path',{d:path,class:'chart-line'}));
    const last=shown.at(-1),lx=x(shown.length-1),ly=y(last.value);
    svg.append(svgNode('circle',{cx:lx,cy:ly,r:8,class:'chart-halo'}));
    svg.append(svgNode('circle',{cx:lx,cy:ly,r:3.5,class:'chart-dot'}));
    svg.append(svgNode('text',{x:lx+12,y:ly+4,class:'chart-value'},axisFormat.format(last.value)));
  } else {
    const barW=Math.min(56,plotW/shown.length*.62);
    const lead=shown.reduce((best,p,i)=>p.value>shown[best].value?i:best,0);
    shown.forEach((p,i)=>{
      const top0=Math.min(y(0),y(p.value)),h=Math.max(1,Math.abs(y(p.value)-y(0)));
      svg.append(svgNode('path',{d:barPath(x(i)-barW/2,top0,barW,h,p.value>=0?5:0),class:i===lead?'chart-bar chart-bar--lead':'chart-bar'}));
      if(shown.length<=12)svg.append(svgNode('text',{x:x(i),y:top0-7,'text-anchor':'middle',class:i===lead?'chart-value':'chart-value chart-value--quiet'},axisFormat.format(p.value)));
    });
  }
  const stride=Math.max(1,Math.ceil(shown.length/(line?5:6)));
  shown.forEach((p,i)=>{if(i%stride===0)svg.append(svgNode('text',{x:x(i),y:height-10,'text-anchor':'middle',class:'chart-axis'},p.label.length>13?p.label.slice(0,12)+'…':p.label));});
  box.append(svg);
  const values = element('details', {}, element('summary', {}, `${points.length} calculated values${points.length>40?' (first 40 plotted)':''}`));
  values.addEventListener('toggle', function buildTable() {
    if (!values.open) return;
    values.append(element('div',{class:'table-scroll'},element('table',{},
      element('thead',{},element('tr',{},element('th',{},'Group / period'),element('th',{},'Value'))),
      element('tbody',{},points.map(p=>element('tr',{},element('td',{},p.label),element('td',{},number(p.value))))))));
    values.removeEventListener('toggle', buildTable);
  });
  box.append(values);
  return box;
}

// DuckDB profile types, not column names, determine the initial measure choices.
export function measureColumns(columns, includeText = false) {
  return columns.filter(column => includeText || /^(?:U?TINYINT|U?SMALLINT|U?INTEGER|U?BIGINT|U?HUGEINT|FLOAT|REAL|DOUBLE|DECIMAL|NUMERIC)(?:\b|\()/i.test(column.type || '')).map(column => column.name);
}

// Saved measurements only. Reporting adapters do not replace the dashboard planner.
export function tuningResultView(result) {
  const el=element;
  const valid=(value,total)=>Number.isFinite(value)&&Number.isFinite(total)&&total>0&&value>=0&&value<=total;
  const total=result.total,baseline=result.baseline?.score,adapted=result.adapted?.score;
  const comparison=el('div',{class:'training-comparison'});
  for(const [label,value] of [[result.baselineAdapter?'Previous tuned version':'Untuned model',baseline],['Tuned version',adapted]]) {
    const measured=valid(value,total);
    comparison.append(el('div',{class:'training-score'},el('span',{},label),el('strong',{},measured?`${value} / ${total}`:'Not measured'),measured?el('meter',{min:0,max:total,value,'aria-label':`${label}: ${value} of ${total} checks passed`}):null));
  }
  const selection=result.selected==='adapter'?'Tuned version selected':result.selected==='baseline'?'Baseline retained':`Selection: ${result.selected||'Not recorded'}`;
  const panel=el('section',{class:'training-result','aria-labelledby':'training-result-title'},
    el('div',{class:'training-result-heading'},el('h3',{id:'training-result-title'},'Tuned reporting model'),el('span',{class:'badge connected'},selection)),
    comparison,
    el('div',{class:'training-facts'},el('span',{},'Synthetic benchmark'),el('span',{},'Held-out checks'),result.model?el('span',{},typeof result.model==='string'?result.model:result.model.id||'Local model'):null,Number.isFinite(result.elapsedSeconds)?el('span',{},`${Math.round(result.elapsedSeconds)} seconds · training + evaluation`):null),
    el('details',{},el('summary',{},'Model scope and evidence'),el('p',{},'This tuned model answers reporting questions. A separate local planner and trusted calculations build the CSV dashboard.'),el('pre',{},JSON.stringify(result,null,2))));
  return panel;
}

// Descriptive statements from computed chart values, never model-invented statistics.
export function statisticalInsightsView(data) {
  const source=data.source||{},measure=source.measure||{};
  const chart=(data.charts||[]).find(c=>c.kind==='bar'&&c.title!=='Rows by group');
  const points=(chart?.points||[]).filter(p=>typeof p.value==='number'&&Number.isFinite(p.value)).slice().sort((a,b)=>b.value-a.value);
  const items=[];
  const percent=source.unit==='percent';
  if(points.length)items.push(element('li',{},element('strong',{},String(points[0].label)),` has the highest shown ${measure.operation==='count'?'row count':measure.operation==='mean'?'average '+(measure.column||'value'):'value'}: ${number(points[0].value)}${percent?'%':''}.`));
  if(points.length>1)items.push(element('li',{},`The gap between the two highest shown groups is ${number(points[0].value-points[1].value)}${percent?' percentage points':' in the selected measure'}.`));
  const trend=(data.charts||[]).find(c=>c.kind==='line');
  const periods=(trend?.points||[]).filter(p=>typeof p.value==='number'&&Number.isFinite(p.value));
  if(periods.length>1){const first=periods[0],last=periods.at(-1);items.push(element('li',{},`From ${first.label} to ${last.label}, the selected measure changed from ${number(first.value)} to ${number(last.value)}.`));}
  if(!items.length)items.push(element('li',{},'No comparable values for this selection.'));
  return element('section',{class:'data-insights','aria-labelledby':'data-insights-title'},element('h3',{id:'data-insights-title'},'What stands out'),element('ul',{},items),element('details',{},element('summary',{},'How these insights are calculated'),element('p',{},'Comparisons use the calculated groups and periods shown in this dashboard. They describe this selection, not causation or statistical significance.')));
}

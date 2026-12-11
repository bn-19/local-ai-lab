const valuesFormat = new Intl.NumberFormat('en-US', {maximumFractionDigits:2});
const axisFormat = new Intl.NumberFormat('en-US', {notation:'compact',maximumFractionDigits:1});
export const number = value => typeof value === 'number' && Number.isFinite(value) ? valuesFormat.format(value) : String(value ?? '—');
export function dashboardNumber(value, format = valuesFormat) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value ?? '—');
  const magnitude = Math.abs(value);
  return magnitude >= 1e12 || (magnitude > 0 && magnitude < 0.01)
    ? value.toExponential(2) : format.format(value);
}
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
// Scale first so even opposite finite extremes fit in a bounded plot.
function chartScale(points) {
  const magnitude = Math.max(...points.map(point => Math.abs(point.value)));
  const values = points.map(point => magnitude ? point.value / magnitude : 0);
  const min = Math.min(0, ...values), max = Math.max(0, ...values);
  const position = value => max === min ? 0 : 100 * ((value - min) / (max - min));
  return { magnitude, values, min, max, position, zero: position(0) };
}

function comparisonChart(points, title) {
  const { values, position, zero } = chartScale(points);
  const lead = points.reduce((best, point, i) => point.value > points[best].value ? i : best, 0);
  return element('ul', {class:'chart-comparison-list', role:'list', 'aria-label':title}, points.map((point, i) => {
    const end = position(values[i]);
    const plot = svgNode('svg', {viewBox:'0 0 100 10', preserveAspectRatio:'none', 'aria-hidden':'true', class:'chart-comparison-plot'});
    plot.append(svgNode('line', {x1:zero, x2:zero, y1:0, y2:10, class:'chart-comparison-zero'}));
    if (end !== zero) plot.append(svgNode('rect', {x:Math.min(zero, end), y:1, width:Math.abs(end - zero), height:8,
      class:i === lead ? 'chart-bar chart-bar--lead' : 'chart-bar'}));
    return element('li', {class:'chart-comparison-row'},
      element('span', {class:'chart-comparison-label'}, point.label),
      element('strong', {class:'chart-comparison-value'}, dashboardNumber(point.value)), plot);
  }));
}

// Round-trip the original JS number, including values smaller than the display precision.
const exactChartNumber = value => String(value);

function seriesChart(points, title) {
  const observed = points.filter(point => point.value !== null);
  const { magnitude, min, max, position, zero } = chartScale(observed);
  const width=640, height=280, left=86, right=94, top=24, bottom=36, plotH=height-top-bottom, plotW=width-left-right;
  const x = i => left + (points.length === 1 ? plotW / 2 : i * plotW / (points.length - 1));
  const y = value => top + (1 - position(value) / 100) * plotH;
  const base = top + (1 - zero / 100) * plotH;
  const svg = svgNode('svg', {viewBox:`0 0 ${width} ${height}`,role:'img',
    'aria-label':`${title}. Missing values break the line. Exact values are in the data table below.`});
  for (let i=0; i < (min === max ? 1 : 4); i++) {
    const value = min + (max-min) * (i/3), yy = y(value);
    svg.append(svgNode('line', {x1:left,y1:yy,x2:width-right,y2:yy,class:'chart-grid'}),
      svgNode('text', {x:left-12,y:yy+4,'text-anchor':'end',class:'chart-axis'}, dashboardNumber(magnitude * Math.max(min, Math.min(max, value)), axisFormat)));
  }
  svg.append(svgNode('line', {x1:left,y1:base,x2:width-right,y2:base,class:'chart-grid chart-baseline'}));
  const id=`chart-fill-${++chartSeq}`;
  const grad=svgNode('linearGradient',{id,x1:0,y1:0,x2:0,y2:1});
  grad.append(svgNode('stop',{offset:'0%',class:'chart-fill-top'}),svgNode('stop',{offset:'100%',class:'chart-fill-bottom'}));
  const defs=svgNode('defs');defs.append(grad);svg.append(defs);
  let segment=[], last=null;
  const flush = () => {
    if (segment.length > 1) {
      const path = segment.map(([cx,cy],i)=>`${i?'L':'M'}${cx},${cy}`).join(' ');
      svg.append(svgNode('path',{d:`${path} L${segment.at(-1)[0]},${base} L${segment[0][0]},${base} Z`,class:'chart-area',style:`fill:url(#${id})`}),
        svgNode('path',{d:path,class:'chart-line'}));
    }
    for (const [cx,cy] of segment) svg.append(svgNode('circle',{cx,cy,r:2.5,class:'chart-dot'}));
    segment=[];
  };
  const lastIndex=points.length-1, stride=Math.max(1,Math.ceil(lastIndex/5));
  points.forEach((point,i) => {
    if (point.value === null) flush();
    else {
      const cx=x(i),cy=y(magnitude ? point.value/magnitude : 0);
      segment.push([cx,cy]);
      last={cx,cy,value:point.value};
    }
    if (i===lastIndex || (i%stride===0 && lastIndex-i>=Math.ceil(stride/2))) svg.append(svgNode('text',{x:x(i),y:height-10,'text-anchor':'middle',class:'chart-axis'},
      point.label.length>13 ? point.label.slice(0,12)+'…' : point.label));
  });
  flush();
  if (last) {
    svg.append(svgNode('circle',{cx:last.cx,cy:last.cy,r:8,class:'chart-halo'}),
      svgNode('circle',{cx:last.cx,cy:last.cy,r:3.5,class:'chart-dot'}),
      svgNode('text',{x:last.cx+12,y:last.cy+4,class:'chart-value'},dashboardNumber(last.value, axisFormat)));
  }
  return svg;
}

export function chartView(chart) {
  const line = chart.kind === 'line';
  const points = [];
  for (const point of chart.points || []) {
    const value = point.value == null || !Number.isFinite(Number(point.value)) ? null : Number(point.value);
    if (line || value !== null) points.push({label:String(point.label),value,rows:point.rows});
  }
  const head = element('div', {class:'chart-head'}, element('h3',{},chart.title));
  const box = element('section', {class:`chart chart--${line?'trend':'comparison'}`}, head);
  const shown = line ? points.slice(-40) : points.slice(0,40);
  const earlier = line && Array.isArray(chart.earlierPoints) ? chart.earlierPoints : [];
  const omitted = line ? earlier.length + points.length - shown.length : 0;
  if (omitted && shown.length) {
    const start = shown[0].label, end = shown.at(-1).label;
    const range = start === end ? start : start + ' to ' + end;
    box.append(element('p', {class:'chart-meta'},
      'Plot covers ' + range + '. ' + omitted + (omitted === 1 ? ' earlier month is' : ' earlier months are') + ' in the exact table.'));
  }
  if (!shown.some(point => point.value !== null)) box.append(element('p',{class:'chart-empty'},
    (omitted || points.some(point => point.value !== null)) ? 'No values in the plotted periods. See the exact table.' : 'No values for this filter.'));
  else {
    const unit = line ? 'period' : 'group';
    const total = line ? shown.length : points.length;
    head.append(element('span',{class:'chart-meta'},total + ' ' + unit + (total === 1 ? '' : 's')));
    box.append(line ? seriesChart(shown, chart.title) : comparisonChart(shown, chart.title));
  }
  if (!points.length && !earlier.length) return box;
  const total = earlier.length + points.length;
  const caption = line ? total + ' months in the exact table' :
    points.length + ' calculated values' + (points.length > 40 ? ' (first 40 plotted)' : '');
  const values = element('details', {}, element('summary', {}, caption));
  values.addEventListener('toggle', function buildTable() {
    if (!values.open) return;
    values.append(element('div',{class:'table-scroll'},element('table',{},
      element('thead',{},element('tr',{},element('th',{scope:'col'},line ? 'Month' : 'Group / period'),element('th',{scope:'col'},'Value'))),
      element('tbody',{},[...earlier,...points].map(p=>element('tr',{},element('th',{scope:'row'},p.label),element('td',{},p.value === null ? (p.rows === 0 ? 'No rows' : 'No value') : exactChartNumber(p.value))))))));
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
  if(points.length)items.push(element('li',{},element('strong',{},String(points[0].label)),` has the highest shown ${measure.operation==='count'?'row count':measure.operation==='mean'?'average '+(measure.column||'value'):'value'}: ${dashboardNumber(points[0].value)}${percent?'%':''}.`));
  const difference=points.length>1 ? points[0].value-points[1].value : null;
  if(Number.isFinite(difference))items.push(element('li',{},`The gap between the two highest shown groups is ${dashboardNumber(difference)}${percent?' percentage points':' in the selected measure'}.`));
  const trend=(data.charts||[]).find(c=>c.kind==='line');
  const periods=[...(trend?.earlierPoints||[]),...(trend?.points||[])].filter(p=>typeof p.value==='number'&&Number.isFinite(p.value));
  if(periods.length>1){const first=periods[0],last=periods.at(-1);items.push(element('li',{},`From ${first.label} to ${last.label}, the selected measure changed from ${dashboardNumber(first.value)} to ${dashboardNumber(last.value)}.`));}
  if(!items.length)items.push(element('li',{},'No comparable values for this selection.'));
  return element('section',{class:'data-insights','aria-labelledby':'data-insights-title'},element('h3',{id:'data-insights-title'},'What stands out'),element('ul',{},items),element('details',{},element('summary',{},'How these insights are calculated'),element('p',{},'Comparisons use the calculated groups and periods in this dashboard, including earlier months in the exact table. They describe this selection, not causation or statistical significance.')));
}

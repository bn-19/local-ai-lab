// Separate, versioned one-shot flow. Existing saved-tool policies are unchanged.
export const trendVersion='monthly-trend-v1';
export const dateFormats={iso:'YYYY-MM-DD',mdy:'MM/DD/YYYY',dmy:'DD/MM/YYYY',timestamp:'ISO timestamp: use the date as written (no timezone conversion)'};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.includes(k));
export function calendarDate(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw Error('Choose a calendar date in YYYY-MM-DD format');const d=new Date(value+'T00:00:00Z');if(!Number.isFinite(d.valueOf())||d.toISOString().slice(0,10)!==value||value<'1900-01-01'||value>'2200-12-31')throw Error('Choose a valid calendar date between 1900 and 2200');return value;}
export function monthRange(start,end){calendarDate(start);calendarDate(end);if(start>=end)throw Error('The end date must be after the start date');const result=[];let cursor=start.slice(0,7)+'-01';while(cursor<end){result.push(cursor.slice(0,7));if(result.length>120)throw Error('Choose a range of at most 120 calendar months');const d=new Date(cursor+'T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);cursor=d.toISOString().slice(0,10);}return result;}
export function validateTrendDefinition(dataset,d){
 const keys=['dateColumn','dateFormat','start','end','valueMode','amountColumn','quantityColumn','priceColumn','categoryColumn','excludedCodes','refunds','metricLabel'];
 if(!exact(d,keys)||keys.some(k=>!Object.hasOwn(d,k)))throw Error('Review every field in the trend definition');
 const col=(name,required=true)=>{if(!required&&name===null)return null;if(typeof name!=='string'||!dataset.columns.some(c=>c.name===name))throw Error('Choose an existing CSV column');return name;};
 col(d.dateColumn);if(!Object.hasOwn(dateFormats,d.dateFormat))throw Error('Confirm how the dates are written; ambiguous dates are not inferred');monthRange(d.start,d.end);
 if(!['column','product'].includes(d.valueMode))throw Error('Choose a value column or quantity multiplied by price');
 if(d.valueMode==='column'){col(d.amountColumn);if(d.quantityColumn!==null||d.priceColumn!==null)throw Error('Clear unused quantity and price columns');}
 else{col(d.quantityColumn);col(d.priceColumn);if(d.amountColumn!==null)throw Error('Clear the unused amount column');}
 col(d.categoryColumn,false);if(!Array.isArray(d.excludedCodes)||d.excludedCodes.length>100||d.excludedCodes.some(x=>typeof x!=='string'||!x.trim()||x.length>100)||new Set(d.excludedCodes).size!==d.excludedCodes.length)throw Error('Use distinct exclusion codes, one per line (at most 100)');
 if(d.excludedCodes.length&&!d.categoryColumn)throw Error('Choose the column containing the codes to exclude');
 if(!['include','exclude'].includes(d.refunds))throw Error('Confirm whether negative row amounts are included');
 if(typeof d.metricLabel!=='string'||!d.metricLabel.trim()||d.metricLabel.length>80)throw Error('Name the measure without assuming a currency or unit');
 return {...d,metricLabel:d.metricLabel.trim(),excludedCodes:d.excludedCodes.map(x=>x.trim())};
}
const phrase=value=>String(value??'').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}_]+/gu)?.join(' ')??'';
// A purely generic request gives no basis to preselect a date or value.
const genericWords=new Set('a the this that me my our please can could you i want would like to of for with from in on by per each every all csv data file dataset see get give show list display make tell calculate compute summarize draw plot graph chart compare changes change over time month months monthly monthwise trends trend trendline total totals sum sums'.split(' '));
const hasTaskDetail=request=>phrase(request).split(' ').some(word=>word&&!genericWords.has(word));
// Before inference, prefill only literal header references with an explicit role.
export function csvTrendPlan(dataset, request) {
  const tokens = text => String(text).normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}_-]+/gu)?.join(' ') ?? '';
  const question = ' ' + tokens(request) + ' ';
  const named = dataset.columns.map(({name}) => {
    const readable = tokens(name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' '));
    const matches = [tokens(name),readable].filter(alias => alias && question.includes(' ' + alias + ' '));
    return {name,readable,matches};
  }).filter(column => column.matches.length);
  const dates = named.filter(column => /\b(date|day|timestamp)\b/.test(column.readable));
  const measures = named.filter(column => !dates.includes(column));
  const prefixes = ['sum ', 'sum of ', 'add ', 'total ', 'total of '];
  const [measure] = measures;
  const amountColumn = measures.length === 1 && measure.matches.some(alias =>
    prefixes.some(prefix => question.includes(' ' + prefix + alias + ' '))) ? measure.name : null;
  return {intent:'monthly_total', dateColumn:dates.length === 1 ? dates[0].name : null,
    valueMode:amountColumn ? 'column' : null, amountColumn, quantityColumn:null,
    priceColumn:null, categoryColumn:null, metricLabel:null};
}
export function groundedTrendLabel(label,request){
 if(typeof label!=='string'||label.length>80||/[\p{Cc}\p{Cf}]/u.test(label))return null;
 const clean=label.trim(),words=phrase(clean);
 return words&&(` ${phrase(request)} `).includes(` ${words} `)?clean:null;
}
export function validateTrendPlan(dataset,p,request=''){
 const keys=['intent','dateColumn','valueMode','amountColumn','quantityColumn','priceColumn','categoryColumn'];
 // Normalize only the two known synonymous model outputs. Ambiguous keys,
 // invented columns and unknown operations still go through strict rejection.
 if(exact(p,[...keys,'unitPriceColumn','metricLabel'])){
  if(Object.hasOwn(p,'unitPriceColumn')&&!Object.hasOwn(p,'priceColumn')){
   const {unitPriceColumn,...rest}=p;p={...rest,priceColumn:unitPriceColumn};
  }
  if(p.valueMode==='amount')p={...p,valueMode:'column'};
 }
 if(!exact(p,[...keys,'metricLabel'])||keys.some(k=>!Object.hasOwn(p,k))||!['monthly_total','clarify'].includes(p.intent)||![null,'column','product'].includes(p.valueMode))throw Error('The local model did not return a supported monthly-total plan');
 for(const k of ['dateColumn','amountColumn','quantityColumn','priceColumn','categoryColumn'])if(p[k]!==null&&(typeof p[k]!=='string'||!dataset.columns.some(c=>c.name===p[k])))throw Error('The model suggested a column that is not in this CSV');
 if(request&&p.intent==='monthly_total'&&!hasTaskDetail(request)){
  return {...p,dateColumn:null,valueMode:null,amountColumn:null,quantityColumn:null,priceColumn:null,categoryColumn:null,metricLabel:null};
 }
 if(!Object.hasOwn(p,'metricLabel'))return p; // Compatibility with previous worker output.
 const complete=p.intent==='monthly_total'&&(p.valueMode==='column'?p.amountColumn:p.valueMode==='product'&&p.quantityColumn&&p.priceColumn);
 return {...p,metricLabel:complete?groundedTrendLabel(p.metricLabel,request):null};
}
export function finishTrend(definition,aggregates,counts){
 const lookup=new Map(aggregates.map(x=>[x.month,x]));const months=monthRange(definition.start,definition.end).map(month=>{const row=lookup.get(month);return {month,value:row?.value==null?null:Number(row.value),rows:row?Number(row.rows):0,datedRows:row?Number(row.datedRows??row.rows):0,partial:(month===definition.start.slice(0,7)&&!definition.start.endsWith('-01'))||(month===definition.end.slice(0,7)&&!definition.end.endsWith('-01'))};});
 if(months.some(x=>x.value!==null&&!Number.isFinite(x.value)))throw Error('The calculated total is outside the supported numeric range');
 const comparisons=months.slice(1).map((m,i)=>{const previous=months[i];if(m.value===null||previous.value===null)return {month:m.month,previousMonth:previous.month,change:null,percent:null,reason:'A month is missing; no adjacent comparison'};const change=m.value-previous.value,percent=previous.value>0?(change/previous.value)*100:null;if(!Number.isFinite(change)||(percent!==null&&!Number.isFinite(percent)))throw Error('Monthly comparison outside the supported numeric range');return {month:m.month,previousMonth:previous.month,change,percent,reason:previous.value<=0?'Percentage change is not reported from a zero or negative base':null};});
 const total=months.reduce((n,m)=>n+(m.value??0),0);if(!Number.isFinite(total))throw Error('Total outside supported numeric range');
 const noRows=months.filter(m=>!m.datedRows).map(m=>m.month),noValues=months.filter(m=>m.datedRows&&m.value===null).map(m=>m.month),fmt=n=>new Intl.NumberFormat('en-US',{maximumFractionDigits:4}).format(n);
 const explanation=[`${definition.metricLabel}: ${fmt(total)} across ${counts.included??0} included rows, from ${definition.start} inclusive to ${definition.end} exclusive.`,...(noRows.length?[`No dated rows in ${noRows.join(', ')}. These months are gaps, not zero.`]:[]),...(noValues.length?[`Rows exist but none had usable, included values in ${noValues.join(', ')}. These months are gaps, not zero.`]:[])];
 for(const c of comparisons)if(c.change!==null)explanation.push(`${c.month} versus ${c.previousMonth}: ${c.change>=0?'+':''}${fmt(c.change)}${c.percent===null?' (percentage not defined from a non-positive base)':` (${c.percent>=0?'+':''}${fmt(c.percent)}%)`}.`);
 if(months.some(m=>m.partial))explanation.push('The range includes partial calendar months; these totals are not normalized.');
 explanation.push('Describes the selected rows only; it does not establish causes or forecast future values.');
 return {version:trendVersion,definition,months,comparisons,total,counts,explanation,numericMethod:'Deterministic double-precision sums; no currency/unit inference or currency rounding. Negative amounts follow your confirmed rule.',datePolicy:definition.dateFormat==='timestamp'?'Written calendar date; no timezone conversion':dateFormats[definition.dateFormat]};
}

export function trendRequiredColumns(d) {
  return [...new Set([d.dateColumn, ...(d.valueMode==='column'?[d.amountColumn]:[d.quantityColumn,d.priceColumn]), d.categoryColumn].filter(Boolean))];
}

export function validateTrendToolDataset(dataset, tool) {
  const missing=trendRequiredColumns(tool.definition).filter(name=>!dataset.columns.some(c=>c.name===name));
  if(missing.length)throw Error('This CSV is missing required columns: '+missing.join(', '));
  return validateTrendDefinition(dataset,tool.definition);
}

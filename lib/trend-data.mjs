import {ownedPath} from './tool-artifacts.mjs';
import path from 'node:path';
import {query} from './data.mjs';
import {validateTrendDefinition,finishTrend} from './trend-policy.mjs';
const ident=s=>'"'+s.replaceAll('"','""')+'"',lit=s=>"'"+String(s).replaceAll("'","''")+"'";
function csv(dataset){if(!/^[a-f0-9-]{36}$/.test(dataset.id))throw Error('Invalid CSV identity');return `read_csv(${lit(path.resolve('.local-lab/data',dataset.id+'.csv'))}, header=true, all_varchar=true, max_line_size=1048576)`;}
function dateExpr(column,format){const c=`trim(${ident(column)})`;const definitions={iso:['[0-9]{4}-[0-9]{2}-[0-9]{2}','%Y-%m-%d'],mdy:['[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}','%m/%d/%Y'],dmy:['[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}','%d/%m/%Y']};if(format==='timestamp')return `CASE WHEN regexp_full_match(${c}, '[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})?') AND try_cast(${c} AS TIMESTAMPTZ) IS NOT NULL THEN CAST(try_strptime(substr(${c},1,10),'%Y-%m-%d') AS DATE) END`;const [pattern,fmt]=definitions[format];return `CASE WHEN regexp_full_match(${c},${lit(pattern)}) THEN CAST(try_strptime(${c},${lit(fmt)}) AS DATE) END`;}
export async function trendDateHints(dataset,column){await ownedPath(path.join('.local-lab/data',dataset.id+'.csv'));if(!dataset.columns.some(c=>c.name===column))return null;const c=`trim(${ident(column)})`;const [row]=await query(`SELECT count(*) AS rows, count(*) FILTER(WHERE ${c} IS NULL OR ${c}='') AS blank, count(*) FILTER(WHERE regexp_full_match(${c},'[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}')) AS slash, count(*) FILTER(WHERE ${c} LIKE '%:%') AS timestamp, min(${dateExpr(column,'iso')})::VARCHAR AS lo, max(${dateExpr(column,'iso')})::VARCHAR AS hi FROM ${csv(dataset)}`);let end=null;if(row.hi){const d=new Date(row.hi.slice(0,7)+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);end=d.toISOString().slice(0,10);}return {dateFormat:Number(row.slash)||Number(row.timestamp)?null:row.lo?'iso':null,start:row.lo?row.lo.slice(0,7)+'-01':null,end,blank:Number(row.blank),note:Number(row.slash)?'Slash dates need your explicit MM/DD or DD/MM choice.':Number(row.timestamp)?'Timestamps need an explicit written-date choice; no timezone conversion is performed.':'Suggested dates cover the data in this column. Adjust the range to match your question.'};}
export async function calculateTrend(dataset,input){
 await ownedPath(path.join('.local-lab/data',dataset.id+'.csv'));
 const d=validateTrendDefinition(dataset,input),date=dateExpr(d.dateColumn,d.dateFormat),value=d.valueMode==='column'?`try_cast(${ident(d.amountColumn)} AS DOUBLE)`:`try_cast(${ident(d.quantityColumn)} AS DOUBLE)*try_cast(${ident(d.priceColumn)} AS DOUBLE)`;
 const excluded=d.excludedCodes.length?`_trend_code IN (${d.excludedCodes.map(lit).join(',')})`:'false';
 const cte=`WITH raw AS (SELECT ${ident(d.dateColumn)} AS _trend_rawdate,${d.categoryColumn?`trim(${ident(d.categoryColumn)})`:'NULL'} AS _trend_code,${date} AS _trend_date,${value} AS _trend_value FROM ${csv(dataset)}), classified AS (SELECT *, CASE WHEN _trend_rawdate IS NULL OR trim(_trend_rawdate)='' THEN 'blankDate' WHEN _trend_date IS NULL THEN 'invalidDate' WHEN _trend_date<DATE ${lit(d.start)} OR _trend_date>=DATE ${lit(d.end)} THEN 'outsideRange' WHEN ${excluded} THEN 'excludedCode' WHEN _trend_value IS NULL OR NOT isfinite(_trend_value) THEN 'invalidNumber' WHEN ${d.refunds==='exclude'?'_trend_value<0':'false'} THEN 'negativeAmount' ELSE 'included' END AS _trend_reason FROM raw)`;
 const rows=await query(cte+` SELECT _trend_reason AS reason,count(*) AS n FROM classified GROUP BY 1`),counts=Object.fromEntries(['included','blankDate','invalidDate','outsideRange','excludedCode','invalidNumber','negativeAmount'].map(k=>[k,0]));for(const r of rows)counts[r.reason]=Number(r.n);counts.sourceRows=Object.values(counts).reduce((a,b)=>a+b,0);
 if(!counts.included)throw Error('No usable rows match this definition. Check the dates, range, amount columns and exclusions; no zero total was inferred.');
 const aggregates=await query(cte+` SELECT strftime(_trend_date,'%Y-%m') AS month,sum(_trend_value) FILTER (WHERE _trend_reason='included') AS value,count(*) FILTER (WHERE _trend_reason='included') AS rows,count(*) AS "datedRows" FROM classified WHERE _trend_reason NOT IN ('blankDate','invalidDate','outsideRange') GROUP BY 1 ORDER BY 1`);
 return finishTrend(d,aggregates,counts);
}

export async function replacementTrendDefinition(dataset, definition, rangeMode) {
  if(rangeMode==='fixed')return definition;
  if(rangeMode!=='file')throw Error('Unknown saved date-range policy');
  const d=validateTrendDefinition(dataset,definition);
  await ownedPath(path.join('.local-lab/data',dataset.id+'.csv'));
  const parseDate=dateExpr(d.dateColumn,d.dateFormat);
  const [dates]=await query(`SELECT min(day)::VARCHAR AS lo,max(day)::VARCHAR AS hi FROM (SELECT ${parseDate} AS day FROM ${csv(dataset)})`);
  if(!dates.lo)throw Error('The new CSV has no dates matching the saved date format. Check the file and try again.');
  const next=new Date(dates.hi.slice(0,7)+'-01T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth()+1);
  return validateTrendDefinition(dataset,{...d,start:dates.lo.slice(0,7)+'-01',end:next.toISOString().slice(0,10)});
}

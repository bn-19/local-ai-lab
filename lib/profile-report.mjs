import {state} from './actors.mjs';
import {query} from './data.mjs';
import {checkedPreferences} from './profile-policy.mjs';
import {formatReportMetrics} from './profile-report-format.mjs';
export async function profileReport(profile,input,request) {
 if(profile?.kind!=='reporting')throw Error('Choose a Statistical reporting profile.');
 const preferences=checkedPreferences(profile.kind,profile.preferences);
 const dataset=(await state())['dataset:'+input.datasetId];
 const column=dataset?.columns?.find(c=>c.name===input.column);
 if(!column||!/^(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|FLOAT|DOUBLE|DECIMAL)/.test(column.type))throw Error('Choose a validated numeric CSV column.');
 if(!/^[a-f0-9-]{36}$/.test(dataset.id))throw Error('Invalid dataset reference.');
 const quote=s=>'"'+s.replaceAll('"','""')+'"';
 // Only fixed app-authored SQL, with the exact owned dataset and validated column.
 const [row]=await query(`SELECT count(${quote(column.name)}) AS n, median(${quote(column.name)}) AS median, avg(${quote(column.name)}) AS mean FROM ${quote('d_'+dataset.id)}`);
 const n=Number(row.n), digits=preferences.precision==='2 decimals'?2:3;
 const number=value=>value===null?'not available':Number.isFinite(Number(value))?Number(value).toFixed(digits):'not available';
 const values={median:number(row.median),mean:number(row.mean),n:String(n)};
 const first=preferences.first.startsWith('median')?'median':'mean';
 return {kind:'text',text:formatReportMetrics(values,first,request),calculation:{datasetId:dataset.id,column:column.name,nonMissing:n,median:row.median,mean:row.mean,engine:'DuckDB',modelGenerated:false}};
}

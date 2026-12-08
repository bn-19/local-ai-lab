import {reportingSchema} from './reporting.mjs';
// Audited against the public UCI CSV descriptions; explicit live dataset policy.
export const retailExcludedCodes=['POST','ADJUST','DOT','D','M','C2','BANK CHARGES','AMAZONFEE','B','CRUK'];
export function validateExclusions(codes=retailExcludedCodes){
 if(!Array.isArray(codes)||codes.length>100||codes.some(c=>typeof c!=='string'||!c.length||c.length>100))throw Error('Supply at most 100 non-product codes');
 return [...new Set(codes)];
}
export const retailMapping={order:'InvoiceNo',product:'StockCode',quantity:'Quantity',unitPrice:'UnitPrice'};
const mappingKeys=Object.keys(retailMapping);
function validateDistinctColumns(mapping){
 if(!mapping||Object.keys(mapping).length!==mappingKeys.length||mappingKeys.some(key=>!Object.hasOwn(mapping,key)||typeof mapping[key]!=='string'||!mapping[key].trim()))throw Error('Choose a CSV column for order reference, product code, quantity and price per item.');
 if(new Set(mappingKeys.map(key=>mapping[key])).size!==mappingKeys.length)throw Error('Choose a different CSV column for each field. If you are reusing a saved tool, create a new one with the corrected columns.');
}
export function validateMapping(dataset,mapping){
 validateDistinctColumns(mapping);
 for(const key of Object.keys(retailMapping)){
  const column=dataset.columns.find(c=>c.name===mapping[key]);
  if(!column)throw Error('Missing mapped column: '+key);
  if(['quantity','unitPrice'].includes(key)&&!/INT|DOUBLE|FLOAT|DECIMAL/.test(column.type))throw Error(key+' must be numeric');
 }
 return Object.fromEntries(Object.keys(retailMapping).map(k=>[k,mapping[k]]));
}
export function validateReportingPlan(plan){
 if(!plan||Object.keys(plan).length!==3||Object.entries(reportingSchema.properties).some(([k,v])=>!v.enum.includes(plan[k])))throw Error('Adapter returned an unsupported reporting plan; no calculation was run');
 return plan;
}
export function reportSQL(datasetId,mapping,plan,excludedProductCodes=retailExcludedCodes){
 validateDistinctColumns(mapping);
 const exclusions=validateExclusions(excludedProductCodes);
 validateReportingPlan(plan);
 if(!/^[a-f0-9-]{36}$/.test(datasetId))throw Error('Invalid dataset');
 const quote=s=>'"'+s.replaceAll('"','""')+'"';
 const cols=Object.fromEntries(Object.entries(mapping).map(([k,v])=>[k,quote(v)]));
 const table=quote('d_'+datasetId);
 const where=[`${cols.order} IS NOT NULL`,`${cols.product} IS NOT NULL`,`${cols.quantity} IS NOT NULL`,`${cols.unitPrice} IS NOT NULL`];
 if(plan.scope==='merchandise'&&exclusions.length)where.push(`CAST(${cols.product} AS VARCHAR) NOT IN (${exclusions.map(c=>"'"+c.replaceAll("'","''")+"'").join(',')})`);
 if(plan.returns==='exclude')where.push(`${cols.quantity} >= 0`);
 const base=`FROM ${table} WHERE ${where.join(' AND ')}`;
 const value=`CAST(${cols.quantity} AS DOUBLE) * CAST(${cols.unitPrice} AS DOUBLE)`;
 return {
  summary:`SELECT count(*) AS includedRows, count(DISTINCT ${cols.order}) AS orders, sum(${value}) AS revenue ${base}`,
  products:`SELECT CAST(${cols.product} AS VARCHAR) AS product, sum(${value}) AS revenue ${base} GROUP BY ${cols.product} ORDER BY revenue DESC, product ASC LIMIT 12`,
 };
}

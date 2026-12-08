// Authored rules and independent calculation fixtures for the reviewed sales recipe.
export const rules = {
  revenue: 'Net merchandise revenue is sum(quantity * unitPrice). Include negative quantities (returns). Exclude non-product codes POST and ADJUST.',
  average_order_value: 'Net merchandise revenue divided by distinct order IDs among merchandise rows, including return orders. Never average line values.',
  top_products: 'Rank product codes by net merchandise revenue, including returns and excluding POST and ADJUST.',
  orders: 'Count distinct order IDs among merchandise rows, including return orders.',
  unsupported: 'Profit or margin requires missing cost data: request clarification; never substitute revenue.',
};
export const rows = [
  {order:'1',product:'A',quantity:2,unitPrice:10},
  {order:'1',product:'B',quantity:1,unitPrice:30},
  {order:'1',product:'POST',quantity:1,unitPrice:5},
  {order:'2',product:'A',quantity:3,unitPrice:10},
  {order:'2',product:'B',quantity:1,unitPrice:30},
  {order:'3',product:'B',quantity:-2,unitPrice:30},
  {order:'4',product:'ADJUST',quantity:1,unitPrice:100},
];
export const reportingSchema = {
  type:'object', additionalProperties:false, required:['metric','returns','scope'],
  properties:{metric:{type:'string',enum:['revenue','average_order_value','top_products','orders','clarify']},returns:{type:'string',enum:['include','exclude']},scope:{type:'string',enum:['merchandise','all']}},
};
export function calculateReport(plan, inputRows=rows) {
  if (!plan || Object.entries(reportingSchema.properties).some(([key,s])=>!s.enum.includes(plan[key]))) throw Error('Invalid reporting plan');
  if(plan.metric==='clarify') return {clarification:'Cost data is required to calculate profit or margin.'};
  const selected=inputRows.filter(r=>(plan.scope==='all'||!['POST','ADJUST'].includes(r.product))&&(plan.returns==='include'||r.quantity>=0));
  const net=selected.reduce((n,r)=>n+r.quantity*r.unitPrice,0);
  const orders=new Set(selected.map(r=>r.order)).size;
  if(plan.metric==='orders')return orders;
  if(plan.metric==='revenue')return net;
  if(plan.metric==='average_order_value')return orders?net/orders:null;
  const totals=new Map();
  for(const r of selected)totals.set(r.product,(totals.get(r.product)||0)+r.quantity*r.unitPrice);
  return [...totals].map(([product,revenue])=>({product,revenue})).sort((a,b)=>b.revenue-a.revenue||a.product.localeCompare(b.product));
}

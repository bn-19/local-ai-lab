const reportMetric = /\b(mean|median|sample size|(?:observation|row|value) count|number of (?:observations|rows|values))\b/ig;

// Filter display only for an explicit exclusive list. The number and the
// provenance of each statistic still come from the validated attached CSV.
export function requestedReportMetrics(request) {
 if(typeof request!=='string')return null;
 const firstInstruction=request.match(/(?:^|[.!?;]\s*)\s*(?:(?:please\s+)?(?:give|show|return|report|list|output|include)\s+(?:me\s+)?(?:only|just)\s+)([^.!?;\r\n]+)/i)?.[1];
 const exclusive = /\b(?:no other (?:statistics|metrics)|nothing else)\b/i.test(request);
 const described=firstInstruction ?? (exclusive?request.match(/(?:^|[.!?;]\s*)\s*(?:please\s+)?(?:give|show|return|report|list|output|include)\s+(?:me\s+)?([^.!?;\r\n]+)/i)?.[1]:null);
 if(!described||/\b(?:not|without|except|instead of|rather than)\b/i.test(described))return null;
 const scope=described.split(/(?:,|\band)\s+(?:and\s+)?(?:no other|nothing else)/i)[0];
 const matches=[...scope.matchAll(reportMetric)].map(m=>m[1].toLowerCase());
 // Unsupported requests, even if mixed with a known statistic, must not
 // silently turn into a different requested list.
 if(!matches.length||/\b(?:mode|range|minimum|maximum|percentile|quartile|total|sum|standard deviation|variance)\b/i.test(scope))return null;
 return [...new Set(matches.map(m=>m==='mean'||m==='median'?m:'n'))];
}
export function formatReportMetrics(values,first,request) {
 const metrics=requestedReportMetrics(request)??[first,'n',first==='median'?'mean':'median'];
 const label={mean:'Mean',median:'Median',n:'Sample size'};
 return metrics.map(m=>label[m]+': '+values[m]).join('\n');
}

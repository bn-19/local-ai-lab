import {responseGuidance} from './task-plan.mjs';

const words = ['one','two','three','four','five','six','seven','eight','nine','ten'];

// Deliberately narrow: two unquoted columns, explicitly named group and
// integer total, explicit descending order and an exact output shape. No
// guessed mapping, model-written code, files, or filters. Anything else
// remains a normal conversation.
export function inlineCsvTotals(request) {
 if (typeof request!=='string'||request.length>6000) return null;
 const [brief,...data]=request.trim().split(/\r?\n/);
 if (data.length<2||data.length>101) return null;
 const match=brief.match(/^(?:This CSV lists [\w -]+ by [\w -]+\.\s+)?(?:Add|Sum|Total)\s+(?:the\s+)?([a-z][\w-]*)\s+(?:for|by|per)\s+(?:each\s+)?([a-z][\w-]*)(?:\s+in (?:this|the) CSV)?(?:(?:\s+and sort (?:highest|largest) total first)\.)?\s*\.?\s*Return\s+(?:only|exactly)\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|[1-9]\d?)\s+lines?\s+in the format\s+([a-z][\w-]*):\s*total(?:,\s+(?:highest|largest) total first)?\.?$/i);
 if (!match||!/(?:highest|largest) total first/i.test(brief)) return null;
 const [,measure,group,display]=match.map(v=>v.toLowerCase());
 if(measure===group||display!==group)return null;
 const header=data.shift().split(',').map(v=>v.trim().toLowerCase());
 if(header.length!==2||!header.includes(measure)||!header.includes(group))return null;
 const mi=header.indexOf(measure),gi=header.indexOf(group),totals=new Map();
 for(const row of data){
  const pair=row.split(',').map(v=>v.trim());
  if(pair.length!==2||!/^[+-]?\d{1,15}$/.test(pair[mi])||!/^\p{L}[\p{L}\p{N} '-]{0,79}$/u.test(pair[gi]))return null;
  const label=pair[gi];
  totals.set(label,(totals.get(label)??0n)+BigInt(pair[mi]));
 }
 const raw=responseGuidance(brief).lines?.[1]?.toLowerCase();
 const limit=Number(raw)||words.indexOf(raw)+1;
 if(totals.size!==limit)return null;
 return [...totals].sort((a,b)=>a[1]===b[1]?0:a[1]>b[1]?-1:1).map(([key,value])=>key+': '+value).join('\n');
}

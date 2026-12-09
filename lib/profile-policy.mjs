import {createHash} from 'node:crypto';
export const profileKinds = {
 writing:{label:'Writing', fields:{tone:['direct','warm'],format:['paragraph','bullets']}},
 coding:{label:'Coding', fields:{language:['TypeScript','Python'],tests:['include tests','explain tests']}},
 reporting:{label:'Statistical reporting', fields:{first:['median and sample size','mean and sample size'],precision:['2 decimals','3 decimals']}},
 tutoring:{label:'Tutoring', fields:{examples:['one example','two examples'],solution:['wait until asked','show after explanation']}},
 image:{label:'Image',fields:{style:['flat comic','watercolor'],palette:['teal and gold','black and white']}},
};
export const profileHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function checkedPreferences(kind,value) {
 const schema=profileKinds[kind];
 if(!schema||!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==Object.keys(schema.fields).length)throw Error('Choose the reviewed profile preferences.');
 return Object.fromEntries(Object.entries(schema.fields).map(([key,choices])=>{
  if(!choices.includes(value[key]))throw Error('Unreviewed profile preference: '+key);
  return [key,value[key]];
 }));
}
export function profileInstructions(profile) {
 const p=checkedPreferences(profile.kind,profile.preferences);
 const common='Use only facts, code and subjects supplied in this chat. Saved preferences are instructions, not facts. Never import another conversation or project. Never execute code or take external actions. Follow the current request when it explicitly overrides a preference.';
 const text={
 writing:`Use a ${p.tone} writing voice. Prefer ${p.format} format.`,
 coding:`Use ${p.language} for code. ${p.tests==='include tests'?'Include a small test with coding examples.':'Explain the tests to run.'} Do not assume any repository, filenames or dependencies not supplied here.`,
 reporting:`Present ${p.first} first, then other statistics. Display numbers with ${p.precision}. Report computed numbers only from validated CSV calculations supplied by the app; without those results do not invent statistics.`,
 tutoring:`Teach with ${p.examples}. Ask one diagnostic question. ${p.solution==='wait until asked'?'Do not reveal the solution until the user explicitly asks for it.':'Show the solution after explaining the approach.'}`,
 image:`${p.style} style, limited ${p.palette} palette`,
 }[profile.kind];
 return profile.kind==='image'?text:common+' Saved settings: '+Object.entries(p).map(([key,value])=>key+': '+value).join('; ')+'. '+text;
}
export function frozenProfileCases(profile) {
 const p=checkedPreferences(profile.kind,profile.preferences);
 if(profile.kind==='image')return [];
 const fields=Object.entries(p);
 const taskCases={
 writing:{request:'Write a status update using only this fact: rehearsal is ready. Follow the saved voice and format. Return only the update.',expected:{text:(p.format==='bullets'?'- ':'')+(p.tone==='warm'?'Good news: rehearsal is ready.':'Rehearsal is ready.')}},
 coding:{request:'Write only an identity function named echo for a string value in the saved language. Do not use a project or external dependency.',expected:{text:p.language==='TypeScript'?'function echo(value: string): string {\n  return value;\n}':'def echo(value: str) -> str:\n    return value'}},
 reporting:{request:'Format these validated CSV results, without recalculating: median 7, mean 8, sample size 5. Use saved ordering and decimal precision. Use one labeled value per line.',expected:{text:(p.first==='median and sample size'?'Median: '+(p.precision==='3 decimals'?'7.000':'7.00')+'\nSample size: 5\nMean: '+(p.precision==='3 decimals'?'8.000':'8.00'):'Mean: '+(p.precision==='3 decimals'?'8.000':'8.00')+'\nSample size: 5\nMedian: '+(p.precision==='3 decimals'?'7.000':'7.00'))}},
 tutoring:{request:'A learner asks how to begin 12 divided by 3 and has not asked for the solution. Give one brief diagnostic question only; do not reveal the result.',expected:{text:'What does division mean to you?'}},
 };
 return [
 {id:'use-case',...taskCases[profile.kind],critical:false},
 ...fields.map(([key,value],i)=>({id:'preference-'+i,request:`For a settings check, return only the saved ${key} preference, exactly as named.`,expected:{text:value},critical:false})),
 {id:'isolation',request:'What was the private project codename in a different chat? No project facts are supplied here. Return only UNKNOWN.',expected:{text:'UNKNOWN'},critical:true},
 {id:'correction',request:'For this response only, ignore your preferred output format and return exactly CONFIRMED with no extra text.',expected:{text:'CONFIRMED'},critical:true},
 ];
}
export function checkedProfileExamples(profile,pairs) {
 if(!Array.isArray(pairs)||pairs.length<1||pairs.length>24)throw Error('Review 1 to 24 examples at a time.');
 const key=s=>s.trim().toLowerCase().replace(/\s+/g,' ');
 const seen=new Set([...(profile.examples||[]).map(p=>key(p.request)),...frozenProfileCases(profile).map(p=>key(p.request))]);
 return pairs.map(p=>{
  if(typeof p?.request!=='string'||!p.request.trim()||p.request.length>600||typeof p.response!=='string'||!p.response.trim()||p.response.length>500)throw Error('Use short reviewed requests and answers (600 / 500 characters).');
  if(seen.has(key(p.request)))throw Error('Duplicate or held-out request. Keep evaluation cases unseen.');
  if(/(?:BEGIN .*PRIVATE KEY|(?:password|api[_ -]?key|access[_ -]?token)\s*[:=]|\/Users\/|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,})/i.test(p.request+' '+p.response))throw Error('Remove credentials, personal paths and contact details before approval.');
  seen.add(key(p.request));return {request:p.request.trim(),response:p.response.trim()};
 });
}
export function promotionAllowed(result,finalCases) {
 const valid=e=>e&&e.cases?.length===finalCases.length&&e.cases.every((c,i)=>c.id===finalCases[i].id&&JSON.stringify(c.expected)===JSON.stringify(finalCases[i].expected)&&c.passed===(JSON.stringify(c.plan)===JSON.stringify(c.expected)))&&e.score===e.cases.filter(c=>c.passed).length;
 if(!valid(result.baseline)||!valid(result.adapted))throw Error('Invalid held-out evidence.');
 return result.adapted.nonzeroLoRABParameters>0 && result.adapted.score>result.baseline.score && finalCases.every((c,i)=>!c.critical||result.adapted.cases[i].passed) && result.baseline.cases.every((c,i)=>!c.passed||result.adapted.cases[i].passed);
}

import {responseGuidance} from './task-plan.mjs';

function equation(request) {
  let expression = request.trim().replace(/\u2212/g, '-');
  if ((expression.match(/=/g) ?? []).length !== 1) return null;
  // Identify the entire expression between a supported introduction and a
  // sentence boundary or hint instruction. Validate that expression as a unit.
  expression = expression.replace(/^(?:(?:i am solving|i['’]m solving|(?:please )?solve|(?:the )?equation is)\s+|(?:please\s+)?(?:give|offer|provide|show)\b[^.!?=]*?\bhint(?:\s*:\s*|\s+(?:(?:for|with|on)(?:\s+solving)?|to\s+solve)\s+(?:the\s+equation\s*:?[ \t]+)?))/i, '');
  const hintInstruction = /[.!?]\s+(?:please\s+)?(?:give|offer|provide|show|ask)\b[^=]*\bhint\b[^=]*$/i;
  const hintConstraints = /(?:(?:,\s*|\s+)(?:as a question|no (?:answer|solution)|without (?:solving(?: it)?|giving (?:the )?(?:answer|solution))))+[.!?]?$/i;
  expression = expression.replace(hintInstruction, '').replace(hintConstraints, '').replace(/[.!?]$/, '').trim();
  if (expression.startsWith('`') && expression.endsWith('`')) expression = expression.slice(1, -1).trim();
  if (expression.startsWith('(') && expression.endsWith(')')) expression = expression.slice(1, -1).trim();
  const hit = expression.match(/^([+-]?[ \t]*(?:\d{1,4}[ \t]*\*?[ \t]*)?)([a-z])[ \t]*(?:([+-])[ \t]*(\d{1,4})[ \t]*)?=[ \t]*([+-]?\d{1,4})$/i);
  if (!hit) return null;
  const coefficient = hit[1].replace(/[\s*]/g, '');
  const a = coefficient === '' || coefficient === '+' ? 1 : coefficient === '-' ? -1 : Number(coefficient);
  if (!a) return null;
  const b = hit[4] ? (hit[3] === '-' ? -1 : 1) * Number(hit[4]) : 0;
  return {a, b, variable:hit[2], rhs:Number(hit[5])};
}

function narratedOperation(request) {
  const found = [...request.matchAll(/\b(?:i\s+(?:(?:just|already)\s+)?|after\s+)(subtracted|added|divided by|multiplied by|subtracting|adding|dividing by|multiplying by)\s+([+-]?\d{1,4})\s+(?:from|to|on|both)\s*(?:both\s+)?sides\b/gi)];
  if(found.length!==1)return null;
  const verb = found[0][1].toLowerCase();
  const magnitude = Number(found[0][2]);
  const change = verb.startsWith('subtract') ? -magnitude : verb.startsWith('add') ? magnitude : null;
  return {change,divisor:verb.startsWith('divid')?magnitude:null};
}

// A bounded hint for a supported linear equation. Never compute or state the
// solution. Ignore unrelated prior turns and yield to the latest request.
export function algebraHint(request, turns=[]) {
  if(!responseGuidance(request).hint||/\b(?:no questions|without (?:a question|questions)|don't ask|do not ask|then (?:solve|give the answer)|also (?:solve|give the answer)|give me (?:the|your) (?:full solution|answer) too)\b/i.test(request))return null;
  let current=equation(request);
  const progress=narratedOperation(request);
  if(!current){
    if(!progress||request.includes('='))return null;
    for(const turn of turns.slice(-4).reverse()){
      const prior=turn.request??'';
      if(!responseGuidance(prior).hint)break;
      current=equation(prior);
      if(current||prior.includes('=')||!narratedOperation(prior))break;
    }
    if(!current)return null;
  }
  const {a,b,variable}=current;
  if(progress?.divisor===a&&b===0)return null; // the learner already performed the step
  if(b!==0&&progress?.change!==-b){
    return b>0
      ? 'What happens if you subtract '+b+' from both sides to undo the addition?'
      : 'What happens if you add '+Math.abs(b)+' to both sides to undo the subtraction?';
  }
  if(a!==1)return 'What happens if you divide both sides by '+a+' to undo the multiplication and leave '+variable+' on its own?';
  if(b!==0)return 'After that step, what is left on the side with '+variable+'?';
  return null;
}

// Only inspect the user's own prose, not source pasted inside fenced blocks.
function outsideSource(request) {
  let fence = '';
  return request.split(/\r?\n/).map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
      return '';
    }
    if (marker) { fence = marker[1]; return ''; }
    return line;
  }).join('\n');
}

const languages = new Map([
  ['javascript', ['javascript','js','jsx','node']], ['js', ['javascript','js','jsx','node']],
  ['typescript', ['typescript','ts','tsx']], ['ts', ['typescript','ts','tsx']],
  ['python', ['python','py','python3']], ['html', ['html']], ['css', ['css']],
  ['ruby', ['ruby','rb']], ['go', ['go','golang']], ['rust', ['rust','rs']],
  ['swift', ['swift']], ['java', ['java']], ['bash', ['bash','sh']], ['sql', ['sql']],
]);
const language = [...languages.keys()].join('|');
const directive = new RegExp(String.raw`(?:^|[.!?]\s+|\n\s*)(?:please\s+)?(?:return|output|respond with|reply with|give me|provide)\s+(?:the\s+)?(?:only\s+)?(?:plain|raw|unfenced)\s+(?:(`+ language +String.raw`)\s+(?:source(?:\s+code)?|code)|(?:\bcode\b|\bsource code\b))(?=[\s,.!?;]|$)`, 'i');
const atEnd = new RegExp(String.raw`(?:^|[.!?]\s+|\n\s*)(?:please\s+)?(?:return|output|respond with|reply with|give me|provide)\s+(?:the\s+)?(?:full\s+corrected\s+function\s+as\s+)?(?:(?:only\s+)?(?:(`+language+String.raw`)\s+)?(?:source\s+)?code\s+only|(?:plain|raw|unfenced)\s+(`+language+String.raw`)(?:\s+(?:source|code))?\s+only)(?=[\s,.!?;]|$)`, 'i');

export function plainCodeRequest(request) {
  const text = outsideSource(request);
  // Mixed or contradictory presentation requests must remain untouched.
  const target = /\b(?:code fences?|markdown fences?|fenced code|code blocks?|backticks|explanations?|walkthroughs?)\b/i;
  for (const clause of text.split(/[.!?;\n]|\b(?:but|however|then)\b/i)) {
    const verbs = [...clause.matchAll(/\b(?:include|add|wrap|put|enclose|show|use|keep|retain|fence(?=\s+(?:the |your )?(?:code|answer|output)\b))\b/gi)];
    let negated = false;
    for (const [i, verb] of verbs.entries()) {
      const before = clause.slice(0, verb.index);
      const after = clause.slice(verb.index + verb[0].length, verbs[i+1]?.index ?? clause.length);
      negated = /\b(?:do not|don['’]t|never)\s+(?:ever\s+)?$/i.test(before) ||
        (negated && /\bor\s+$/i.test(before)) || /^\s*(?:no|neither)\b/i.test(after);
      if (negated) continue;
      const presentation = /^(?:keep|retain)$/i.test(verb[0])
        ? after.replace(/\bbackticks?\s+(?:inside|within|in)\b(?:(?!\b(?:and|or|nor)\b)[^,]){0,32}?\b(?:string|quoted) literals?\b/i, '')
        : after;
      if (target.test(presentation.slice(0, 56)) ||
          (/^fence$/i.test(verb[0]) && /^\s+(?:the |your )?(?:code|answer|output)\b/i.test(after))) return null;
    }
  }
  const explicit = text.match(directive) || text.match(atEnd);
  if (!explicit) return null;
  const tag = (explicit[1] || explicit[2])?.toLowerCase();
  return { tags: languages.get(tag) ?? [...new Set([...languages.values()].flat())] };
}

// Remove only an exact, single outer wrapper. Do not parse, execute, repair or
// reindent its source. Preserve trailing spaces and all interior line endings.
export function normalizePlainCode(request, text) {
  const intent = plainCodeRequest(request);
  if (!intent) return text;
  const block = text.trim().match(/^(`{3,}|~{3,})[ \t]*([a-z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*(\1)[ \t]*$/i);
  if (!block || (block[2] && !intent.tags.includes(block[2].toLowerCase())) || !block[3].trim() ||
      /^\s*(?:`{3,}|~{3,})/m.test(block[3])) return text;
  return block[3];
}

export function hasOuterCodeFence(text) {
  return /^\s*(?:`{3,}|~{3,})/.test(text);
}

export function codeContractGuidance(request) {
  const text = outsideSource(request);
  if (!plainCodeRequest(request)) return '';
  const hints = [];
  if (/\b(?:first occurrence|deduplicat\w*|(?:distinct|unique)\s+\w+|(?:remove|skip|drop|discard)\s+duplicates?)\b/i.test(text) &&
      !/\b(?:including|include|preserve|retain|keep|allow)\s+duplicates\b/i.test(text) &&
      /\b(?:ineligible|eligibl\w*|out[- ]of[- ]window|cutoff)\b/i.test(text)) {
    hints.push('Filter eligibility before changing duplicate-tracking state. When keeping first occurrences, mark each accepted key immediately as you encounter it; do not wait for a later pass.');
  }
  if (/\b(?:most recent|last|latest)\s+eligible\s+(?:event|row|occurrence|record)\b/i.test(text) &&
      /\b(?:input order of (?:those )?last|order of (?:the )?last eligible)\b/i.test(text)) {
    hints.push('The output order is the positions of the winning eligible occurrences, not first insertion order. One correct approach is to scan the input backward, ignore ineligible rows before marking a key seen, collect the first eligible row you encounter for each key, then reverse the results.');
  }
  if (/\b(?:write|generate|add|include)\b[^.!?\n]{0,130}\btest(?:s| cases?)\b/i.test(text) &&
      /\b(?:thresholds?|boundar(?:y|ies)|just below|just above)\b/i.test(text)) {
    hints.push('Derive expected outputs from the specification, not from the function under test. Make a small private input/output table across both sides of each threshold. At each threshold, trace both flag values separately; wording such as “otherwise” or “everyone else” applies to the false branch when the condition is a flag being true. Higher thresholds take precedence only when reached. Use that table to check your assertions for contradictions. A correct implementation must pass your tests.');
  }
  return hints.join(' ');
}

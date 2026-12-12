import { createHash } from 'node:crypto';
import { textCapability } from './model-catalog.mjs';
import { fitHistory } from './conversation-context.mjs';
import { plainCodeRequest, hasOuterCodeFence, normalizePlainCode } from './code-reply.mjs';
export { conversationMessages, fitHistory } from './conversation-context.mjs';

// The bootstrap runs before a model is installed. It budgets the runner and
// recognizes capabilities; the local language model interprets the open-ended brief.
export function responseTokens(request) {
  if (/\b(?:in depth|detailed|comprehensive|long.form|step.by.step|full implementation)\b/i.test(request)) return 1536;
  if (/\b(?:one sentence|one line|one word|yes or no)\b/i.test(request)) return 256;
  return 768;
}

export function requestsWeightTuning(request) {
  return /^(?:(?:please|can you|could you|help me|i want (?:you )?to)\s+)*(?:fine[- ]?tune|train|tune)\s+(?:(?:a|an|my|the|this|local|on-device|language)\s+)*(?:model|adapter)\b/i.test(request.trim());
}


const work = {
  general: 'Text conversation', email: 'Email drafting and revision', trip: 'Itinerary planning',
  research: 'Research with public sources', image: 'Image generation and editing', csv: 'Calculations from an attached CSV',
};

export function makeTaskPlan(kind, request, setup) {
  const model = setup.model;
  const capability = kind === 'general' && textCapability(request) === 'code' ? 'Code assistance' : work[kind ?? 'csv'];
  const key = createHash('sha256').update(JSON.stringify([
    kind, request, model.id, model.runtime, model.digest ?? model.revision,
    ...(setup.namedBinding ? [setup.namedBinding] : []),
    ...(setup.setupJobId ? ['chat-setup',setup.setupJobId] : [setup.modelCached, setup.runtimeReady, setup.downloadGB]),
  ])).digest('hex');
  return {
    key, capability, modelId: model.id, runtime: model.runtime,
    reason: setup.selectionBasis || capability,
    hardware: setup.hardware || null,
    downloadGB: setup.downloadGB,
    ...(setup.modelCheck ? { modelCheck: setup.modelCheck } : {}),
    ...(setup.tuning ? { tuning: setup.tuning } : {}),
    ...(kind === 'general' ? { maxContextTokens: model.context || 8192, responseTokens: responseTokens(request) } : {}),
  };
}

const briefFormat = {
  type: 'object', required: ['objective', 'deliverable', 'constraints'], additionalProperties: false,
  properties: {
    objective: { type: 'string' }, deliverable: { type: 'string' },
    constraints: { type: 'array', items: { type: 'string' }, maxItems: 6 },
  },
};
const briefInstructions = [
  'Read the user request and describe the task for a local conversational assistant. Respond only with JSON.',
  'objective is the outcome the user wants. deliverable is the requested output. constraints is an array containing only requirements the user actually stated; use [] if none.',
  'Use short phrases. Do not carry out the task, invent requirements, specify computer resources, delegate actions or assume access to files or services.',
].join(' ');

export async function understandTask(job, model, binding, request, signal, generateText) {
  const result = await generateText(job, model, binding, { request }, signal, briefInstructions, briefFormat);
  signal.throwIfAborted();
  const spec = result.value;
  const phrase = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 600;
  if (!phrase(spec?.objective) || !phrase(spec.deliverable) || !Array.isArray(spec.constraints) ||
      spec.constraints.length > 6 || !spec.constraints.every(phrase)) return null;
  return { objective: spec.objective.trim(), deliverable: spec.deliverable.trim(), constraints: spec.constraints.map(s => s.trim()) };
}

// Use fewer KV-cache slots for short conversations. Reserve output room first
// and grow the window as history grows, up to the reviewed model's limit.
export function generationBudget(model, inputBytes, outputTokens) {
  const maximum = model.context || 8192;
  const needed = inputBytes + outputTokens + 128;
  const contextTokens = [2048, 4096].find(size => size <= maximum && size >= needed) || maximum;
  return { contextTokens, outputTokens };
}

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
function passages(text, unit) {
  const matches = unit === 'sentence' ? Array.from(sentences.segment(text), part => [part.index, part.segment])
    : Array.from(text.matchAll(unit === 'line' ? /[^\r\n]+/g : /[^\r\n]+(?:\r?\n(?![ \t]*\r?\n)[^\r\n]+)*/g), match => [match.index, match[0]]);
  return matches.flatMap(([start, raw]) => {
    const content = raw.trim();
    if (!content) return [];
    const index = start + raw.indexOf(content);
    return [{ text: content, start: index, end: index + content.length }];
  });
}

// Only an explicit request to preserve wording authorizes replacing part of a
// generated reply. Require matching structure so a partial draft cannot erase
// the user's requested changes.
export function keepRequestedWording(request, previous, answer) {
  if (!previous) return { text: answer, checks: [] };
  const pattern = /(?:^|[.!?;,]\s*|\band\s+)(?:please\s+)?(?:keep|leave|preserve|retain)\s+(?:my |your |the |our )?(first|opening|second|third|last|final|closing)\s+(sentence|paragraph|line)\s+(?:unchanged|verbatim|intact|word for word|as is|exactly as written)\b(?!\s+(?:except|unless))/gi;
  let text = answer;
  const checks = [];
  for (const [, ordinal, unit] of request.toLowerCase().matchAll(pattern)) {
    const source = passages(previous, unit), current = passages(text, unit);
    const position = list => /last|final|closing/.test(ordinal) ? list.length - 1 : ordinal === 'third' ? 2 : ordinal === 'second' ? 1 : 0;
    const original = source[position(source)], result = current[position(current)];
    if (!original) continue;
    let matched = result?.text === original.text;
    if (!matched && result && source.length >= 2 && source.length === current.length) {
      text = text.slice(0, result.start) + original.text + text.slice(result.end);
      matched = true;
    }
    checks.push({ label: ordinal + ' ' + unit + ' matches the previous answer', passed: Boolean(matched) });
  }
  return { text, checks };
}

const lineCountPattern = /\b(?:exactly|only|in|as|use|return|give me)\s+(?:exactly\s+|only\s+)?(one|two|three|four|five|six|seven|eight|nine|ten|[1-9]\d?)\s+lines?\b(?!\s+(?:of\s+(?:input|the\s+file)|starting\s+with))/i;
const labelledNumericPattern = /\b(?:format|pattern)\s*[:=]?\s*["`]?([a-z][a-z0-9 _-]{0,35}):\s*(?:total|amount|value|number)\b/i;
const countWords = ['one','two','three','four','five','six','seven','eight','nine','ten'];

// Match only straightforward requests for a short draft to one named person.
// Names, unlike general prose, are safe to check without asking a second model.
function draftRecipient(request) {
  const first = request.trim().normalize('NFC')
    .replace(/^(?:(?:please|can you|could you|would you)\s+)+/i, '');
  const subjectOmission = /\b(?:do not (?:include|add|use)|without)\s+(?:a |the )?subject line(?=\s*[.!?;]|$)/gi;
  if (first.length > 300 || /[\r\n]/.test(first) ||
    /\b(?:do not|don['’]t|never|without|omit|avoid|anonymous|anonymize|redact|no names?|unless|instead of)\b/i.test(first.replace(subjectOmission, ''))) return null;
  const draft = /^(?:write|draft|compose) (?:me )?(?:a |an |one |exactly one |the )/i.exec(first);
  if (!draft) return null;
  const namedNote = /^(?:[\w-]+ ){0,5}note\b/i.test(first.slice(draft[0].length));
  const words = String.raw`[\p{Lu}][\p{L}\p{M}]*(?:[-’'][\p{Lu}][\p{L}\p{M}]*)?(?: [\p{Lu}][\p{L}\p{M}]*(?:[-’'][\p{Lu}][\p{L}\p{M}]*)?){0,2}`;
  const opening = first.match(new RegExp(String.raw`(?:^|[.!?] +)(?:Please )?[Ss]tart with (` + words + String.raw`)[’']s name(?=[.!?]|$)`, 'u'))?.[1];
  const candidates = [
    ...first.matchAll(new RegExp(String.raw`(?:\baddressed to |\bthanking |\b(?:note|message|sentence|thank-you|reply) to )(` +
      words + String.raw`)(?= by name\b| (?:for|to|about|inviting|thanking|who)\b|[.!?,…]|$)`, 'gu')),
    ...first.matchAll(new RegExp(String.raw`\b(?:note|message) for (` + words + String.raw`)(?= (?:inviting|thanking)\b)`, 'gu')),
  ];
  const names = [...new Set(candidates.map(match => match[1]))];
  if (names.length !== 1 || (opening && opening !== names[0])) return null;
  return { name: names[0], opening: Boolean(opening), namedNote };
}

export function responseGuidance(request) {
  const lines = request.match(lineCountPattern), label = lines && request.match(labelledNumericPattern);
  const hint = /\b(?:give|offer|provide|ask|show|another|first|next|just|only)\b[^.?!]{0,55}\bhint\b|^\s*(?:a |one |another )?hint[,.!?:]?\s*$/i.test(request) &&
    !/\b(?:no hints|without hints|(?:do not|don't) (?:give|provide) (?:me )?(?:any )?hints?)\b/i.test(request);
  const address = draftRecipient(request);
  const recipient = address?.name ?? null;
  const oneSentence = Boolean(recipient && /\b(?:one[- ]sentence|one (?:(?:brief|short|warm|simple|concise) )?(?:thank-you |opening )?sentence)\b/i.test(request));
  const thanks = Boolean(recipient && /\b(?:thank-you|thanking)\b/i.test(request));
  const noSubject = Boolean(recipient && /\b(?:no subject line|without a subject line|do not (?:include|add|use) (?:a |the )?subject line)\b/i.test(request));
  const note = [
    ...(recipient ? ['The finished draft must directly address the recipient by their exact name: ' + JSON.stringify(recipient) + '. Include the name in the draft, not in a note about it. Preserve the reason and all concrete details from the request.' +
      (address.opening ? ' Begin the draft with the name and no greeting before it.' : '')] : []),
    ...(thanks ? ['Express thanks directly to the named recipient for the reason the user provided. Do not turn it into a request or reminder.'] : []),
    ...(oneSentence ? ['Write exactly one sentence, with no greeting or sign-off on a separate line and no second sentence.'] : []),
    ...(noSubject ? ['Do not include a subject line.'] : []),
    ...(label ? ['Each required line must contain the actual label from the input, a colon, and its numeric value. Never print the example label or combine multiple items on one line. No headings or explanation if the user asks for only those lines.'] : []),
    ...(hint ? ['A useful hint points to a concrete operation, distinction or clue and what to apply it to. Do not merely ask what the first or next step is. Give only the requested hint, without the final answer; if the learner just completed a step, advance from it. For an equation, give a concrete inverse operation or name the term to undo; for a comparison, point to a concrete property to compare.'] : []),
  ].join(' ');
  return { lines, label, hint, recipient, namedNote:address?.namedNote ?? false, recipientOpens: address?.opening ?? false, oneSentence, noSubject, note };
}

// Strip a repeated example-field prefix from otherwise structured numeric
// rows. Do not guess labels, reorder rows, or change any number.
export function normalizeLabelledRows(request,text) {
  const {lines,label}=responseGuidance(request);
  if(!label)return text;
  const expected=Number(lines[1])||countWords.indexOf(lines[1].toLowerCase())+1;
  const rows=text.trim().split(/\r?\n/).map(row=>row.trim());
  if(rows.length!==expected)return text;
  const prefix=label[1].trim().toLowerCase();
  const split=rows.map(row=>row.match(/^([^:]+):\s*([^:,|\r\n]+?)\s*[,|]\s*([+-]?(?:\d+(?:[.,]\d+)?|\.\d+))$/));
  if(split.some(part=>!part||part[1].trim().toLowerCase()!==prefix||!/[\p{L}]/u.test(part[2])))return text;
  const seen=new Set(split.map(([, ,key])=>key.trim().toLowerCase()));
  if(seen.size!==expected)return text;
  return split.map(([, ,key,value])=>key.trim()+': '+value).join('\n');
}

export function checkRecipient(recipient, recipientOpens, text) {
  const name = recipient.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return { label: (recipientOpens ? 'Start with ' : 'Include the exact recipient name ') + recipient,
    passed: new RegExp((recipientOpens ? '^' : '(^|[^\\p{L}\\p{M}\\p{N}_])') + name + '(?![\\p{L}\\p{M}\\p{N}_])', 'u').test(text.trim().normalize('NFC')) };
}

// Only verify properties we can measure. The local brief can describe any
// other requirement, but it is not evidence that a response met it.
export function checkResponseFormat(request, text) {
  const checks = [];
  const {lines, label, hint, recipient, recipientOpens, oneSentence, noSubject} = responseGuidance(request);
  if (plainCodeRequest(request)) checks.push({ label: 'No outer Markdown code fence', passed: !hasOuterCodeFence(text) });
  if (recipient) checks.push(checkRecipient(recipient, recipientOpens, text));
  if (oneSentence) checks.push({ label: 'Exactly one sentence', passed: passages(text, 'sentence').length === 1 && !/\S\s*\n\s*\n\s*\S/.test(text) });
  if (noSubject) checks.push({ label: 'No subject line', passed: !/^\s*(?:\*\*)?subject\s*:/im.test(text) });
  if (lines) {
    const n = Number(lines[1]) || countWords.indexOf(lines[1].toLowerCase()) + 1;
    const rows = text.trim().split(/\r?\n/).filter(row => row.trim());
    checks.push({ label: n + ' nonempty lines', passed: rows.length === n });
    if (label) checks.push({
      label: 'One actual input label and one numeric value per line, as Label: number',
      passed: rows.every(row => /^[^:\r\n]+:\s*[+-]?(?:\d+(?:[.,]\d+)?|\.\d+)\s*$/.test(row.trim())),
    });
  }
  if (hint) {
    const generic = /(?:^|[,;]\s*)(?:what (?:is|would be) the (?:very )?(?:first|next) (?:useful )?step\b|what (?:would|should|could) you do (?:first|next)\b|what do you think (?:the (?:first|next) step is|you should do (?:first|next))\b)/i.test(text.trim());
    checks.push({ label: 'A specific clue or operation, not a generic prompt asking for the next step', passed: !generic });
    if (/\bas a question|\bhint (?:in|with) (?:a|one) question\b/i.test(request))
      checks.push({ label: 'One question for the hint', passed: text.trim().endsWith('?') && (text.match(/\?/g) || []).length === 1 });
  }
  const count = request.match(/\b(?:in|as|use|with|exactly|provide|give me|return)\s+(one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\s+bullet(?:s| points?)\b/i);
  if (count) {
    const words = ['one','two','three','four','five','six','seven','eight','nine','ten'];
    const n = Number(count[1]) || words.indexOf(count[1].toLowerCase()) + 1;
    checks.push({ label: n + ' bullet points', passed: (text.match(/^\s*[-*•]\s+\S/gm) || []).length === n });
  }
  const limit = request.match(/\b(at most|no more than|under)\s+(\d{1,4})\s+words\b/i);
  if (limit) {
    const words = text.trim().split(/\s+/).length;
    checks.push({ label: limit[0], passed: limit[1].toLowerCase() === 'under' ? words < Number(limit[2]) : words <= Number(limit[2]) });
  }
  if (/\b(?:return|output|respond with|reply with)\s+(?:only\s+)?(?:valid\s+|raw\s+)?json\b/i.test(request)) {
    let passed = true;
    try { JSON.parse(text); } catch { passed = false; }
    checks.push({ label: 'Valid JSON', passed });
  }
  return checks;
}

const reviewFormat = {
  type: 'object', additionalProperties: false, required: ['evidence','verdict','text'],
  properties: { evidence: { type:'array', items:{type:'string'}, maxItems:12 },
    verdict: { type:'string', enum:['accept','replace'] }, text:{type:'string'} },
};
const reviewInstructions = [
  'Independently check the proposed answer to the current request using the supplied conversation. Return JSON with evidence, verdict, text.',
  'In evidence list the concrete intermediate results that establish the answer. For a transformation check which inputs qualify before applying it. For an allocation check that the assignments add up. Examples and comments in previous answers can be wrong.',
  'Use verdict accept if the proposed answer satisfies the current request. Otherwise use replace and put the complete corrected user-facing response in text, respecting the requested format. For accept use empty text.',
].join(' ');
const mlxReviewInstructions = reviewInstructions +
  ' The evidence field must be an array of nonempty strings, never objects. Each string should state one concrete check and its result in support of the verdict.';

export async function reviewExactAnswer(job, model, binding, request, context, answer, signal, generateText, earlierUserMessages = []) {
  // Audit explicit quantities and concrete examples across subjects. Creative
  // requests should not acquire a second generation by default.
  if (!/\d[\s\S]{0,160}\d/.test(request)) return { text: answer, elapsedMs: 0 };
  const system = model.runtime === 'mlx' ? mlxReviewInstructions : reviewInstructions;
  const brief = Array.isArray(context)
    ? fitHistory({ history:context, request, proposed:answer, ...(earlierUserMessages.length ? { earlierUserMessages } : {}) }, system, model.context || 8192, 768)
    : { ...context, request, proposed:answer };
  // A reviewer can only replace a draft when it can see the same evidence.
  if (model.runtime !== 'mlx' && Buffer.byteLength(reviewInstructions + JSON.stringify(brief)) > (model.context || 8192) - 768 - 128)
    return { text:answer, elapsedMs:0 };
  let result;
  try {
    result = await generateText(job, model, binding, brief, signal, system, reviewFormat, 768);
  } catch (error) {
    signal.throwIfAborted();
    if (error.code !== 'MODEL_CONTEXT_OVERFLOW' && !(error instanceof SyntaxError) && !/unreadable|ran out of room|did not finish|conversation is full/i.test(error.message)) throw error;
    return { text: answer, elapsedMs: 0 };
  }
  signal.throwIfAborted();
  const reviewed = result.value;
  const replace = reviewed?.verdict === 'replace' && Array.isArray(reviewed.evidence) &&
    reviewed.evidence.some(item => typeof item === 'string' && item.trim()) &&
    typeof reviewed.text === 'string' && reviewed.text.trim() && reviewed.text.length <= 12000;
  if (!replace) return { text: answer, elapsedMs: result.elapsedMs };
  const revised = normalizePlainCode(request, reviewed.text.trim());
  const before = checkResponseFormat(request, answer), after = checkResponseFormat(request, revised);
  const regressed = before.some((check,i) => check.passed && !after[i].passed);
  return { text: regressed ? answer : revised, elapsedMs: result.elapsedMs };
}

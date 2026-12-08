import { createHash } from 'node:crypto';
import { textCapability } from './model-catalog.mjs';
import { fitHistory } from './conversation-context.mjs';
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
    ...(setup.setupJobId ? ['chat-setup',setup.setupJobId] : [setup.modelCached, setup.runtimeReady, setup.downloadGB]),
  ])).digest('hex');
  return {
    key, capability, modelId: model.id, runtime: model.runtime,
    reason: setup.selectionBasis || capability,
    hardware: setup.hardware || null,
    downloadGB: setup.downloadGB,
    ...(setup.modelCheck ? { modelCheck: setup.modelCheck } : {}),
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

// Only verify properties we can measure. The local brief can describe any
// other requirement, but it is not evidence that a response met it.
export function checkResponseFormat(request, text) {
  const checks = [];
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
export async function reviewExactAnswer(job, model, binding, request, context, answer, signal, generateText, earlierUserMessages = []) {
  // Audit explicit quantities and concrete examples across subjects. Creative
  // requests should not acquire a second generation by default.
  if (!/\d[\s\S]{0,160}\d/.test(request)) return { text: answer, elapsedMs: 0 };
  const brief = Array.isArray(context)
    ? fitHistory({ history:context, request, proposed:answer, ...(earlierUserMessages.length ? { earlierUserMessages } : {}) }, reviewInstructions, model.context || 8192, 768)
    : { ...context, request, proposed:answer };
  // A reviewer can only replace a draft when it can see the same evidence.
  if (model.runtime !== 'mlx' && Buffer.byteLength(reviewInstructions + JSON.stringify(brief)) > (model.context || 8192) - 768 - 128)
    return { text:answer, elapsedMs:0 };
  let result;
  try {
    result = await generateText(job, model, binding, brief, signal, reviewInstructions, reviewFormat, 768);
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
  const revised = reviewed.text.trim();
  const before = checkResponseFormat(request, answer), after = checkResponseFormat(request, revised);
  const regressed = before.some((check,i) => check.passed && !after[i].passed);
  return { text: regressed ? answer : revised, elapsedMs: result.elapsedMs };
}

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

// These public synthetic fixtures are a smoke test of a capability, not a
// benchmark or a guarantee about arbitrary user requests.
export const MODEL_QUALIFICATION_CAPABILITIES = Object.freeze(['general-text', 'code']);
const instructions = 'Complete the user request. Follow its output format exactly. Do not include reasoning or markdown fences.';
const freeze = value => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
const turn = (request, expected, validator = 'json') => ({ request, expected, validator });
const suites = freeze({
  'general-text': [
    { id: 'capacity', turns: [turn('A workshop has 19 seats. Two groups reserve 6 seats each, then 3 people cancel their reservations. How many seats are now available? Reply with just the number.', 10, 'number')] },
    { id: 'structured-extraction', turns: [turn('Notes: Mira brings tea; Sol brings bread; Mira also brings pears. Return only a JSON array of strings naming the items Mira brings, in the order stated.', ['tea', 'pears'])] },
    { id: 'missing-evidence', turns: [turn('Use only this note: "The astronomy club meets on Friday. Noor organizes the meeting." Return only a JSON object with the keys "day" and "room". Use null for a detail the note does not establish.', { day: 'Friday', room: null })] },
    { id: 'corrected-context', turns: [
      turn('Copyedit this sentence by changing only the verb to agree with its subject. Give only the revised sentence. The guide walk to the blue pier.', 'The guide walks to the blue pier.', 'exact'),
      turn('Now change blue to north. Preserve everything else in your edited sentence, including its punctuation. Give only the sentence.', 'The guide walks to the north pier.', 'exact'),
    ] },
    { id: 'shared-time', turns: [
      turn('I can start at 09:00, 09:30 or 10:00. Lian can start at 09:30 or 10:00. Give the earliest start time we both listed. Use just HH:MM.', '09:30', 'exact'),
      turn('Lian can no longer make the earlier of our two shared starts. Keep my availability unchanged. Give only the new shared start time in the same format.', '10:00', 'exact'),
    ] },
    { id: 'pantry-adjustment', turns: [
      turn('I need 5 lemons and 3 oranges for a stall. I already have 2 lemons and 1 orange. Give the quantities still to buy as a JSON object with keys "lemons" and "oranges" and numeric values.', { lemons: 3, oranges: 2 }),
      turn('I found two more lemons in the cupboard. Keep the orange order as before. Give only the updated shopping object.', { lemons: 1, oranges: 2 }),
    ] },
    { id: 'shorten-sign', turns: [
      turn('The library sign reads "Please kindly return all maps to the green tray." Remove only "Please kindly" and capitalize the new first word. Return just the revised sign.', 'Return all maps to the green tray.', 'exact'),
      turn('The tray is red now and accepts atlases instead of maps. Keep the rest of the shortened sign unchanged. Give only the new sign.', 'Return all atlases to the red tray.', 'exact'),
    ] },
    { id: 'bundle-choice', turns: [
      turn('The swap shop has three bundles: Fern (3 mugs for $9), Moss (4 mugs for $11), and Reed (5 mugs for $15). I need at least four mugs and can spend at most $12. Return only the eligible bundle names as a JSON array.', ['Moss']),
    ] },
  ],
  code: [
    { id: 'javascript-trace', turns: [turn('Read this JavaScript without executing it: const labels = ["oak", "elm", "oak"]; const unique = [...new Set(labels)]; unique.push("ash"); What is unique now? Return only its JSON array value.', ['oak', 'elm', 'ash'])] },
    { id: 'boundary-repair', turns: [turn('A JavaScript function must return "child" for ages below 13 and "teen" otherwise. Its condition is currently age <= 13. Which condition repairs the boundary? Return only the condition as a JSON string, choosing exactly one of: "age < 13", "age > 13", "age === 13".', 'age < 13')] },
    { id: 'python-trace', turns: [turn('Read this Python without executing it:\nvalues = [8, 3, 5]\nremoved = values.pop(1)\nvalues.append(removed + 1)\nWhat is values now? Return only a JSON array.', [8, 5, 4])] },
    { id: 'corrected-code-requirement', turns: [
      turn('A file filter accepts names ending in ".txt", case-sensitively. For ["notes.txt", "PHOTO.TXT", "draft.md"], return only a JSON array of accepted names in input order.', ['notes.txt']),
      turn('Change the requirement to case-insensitive matching. Keep the original spelling and order of the names. Return only the updated JSON array.', ['notes.txt', 'PHOTO.TXT']),
    ] },
  ],
});

const criteria = freeze({ requiredProbeFraction: 1, requiredTurnFraction: 1, description: 'Every required probe and every turn must pass.' });
// A change to the examples, oracles, instructions or pass threshold expires
// both disk scores and displayed snapshots. Bump the prefix for scorer changes.
export const MODEL_QUALIFICATION_VERSION = 'general-capabilities-v3-' + createHash('sha256')
  .update(JSON.stringify({ instructions, suites, criteria })).digest('hex').slice(0, 16);

export function modelQualificationProbes(capability) {
  if (!MODEL_QUALIFICATION_CAPABILITIES.includes(capability)) throw new TypeError('Unsupported model qualification capability');
  return suites[capability];
}

/** Extract final text from a string or a known local/Ollama chat wrapper.
 * Reasoning fields, arbitrary objects and JSON buried in prose are never used.
 * Adapters for other runtimes should return their final response as a string.
 */
export function extractQualificationOutput(result) {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return null;
  if (typeof result.value === 'string') return result.value;
  if (typeof result.text === 'string') return result.text;
  if (typeof result.message?.content === 'string') return result.message.content;
  return null;
}

export function normalizeQualificationOutput(text) {
  return typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim() : null;
}

/** Score a suite turn against its independent, literal oracle.
 * JSON key order and outside whitespace are insignificant. Extra keys, prose,
 * markdown fences, wrong value types and approximate numbers fail closed.
 */
export function scoreQualificationOutput(result, specification) {
  const raw = extractQualificationOutput(result);
  const output = normalizeQualificationOutput(raw);
  if (output === null || raw.length > 16384 || !output) return { passed: false, reason: 'Missing or oversized final output' };
  if (specification.validator === 'exact') return { passed: output === specification.expected, reason: output === specification.expected ? null : 'Output differs from the required text' };
  if (!['json', 'number'].includes(specification.validator)) throw new TypeError('Unsupported qualification validator');
  let actual;
  try { actual = JSON.parse(output); } catch { return { passed: false, reason: 'Output is not only valid JSON' }; }
  const passed = specification.validator === 'number'
    ? typeof actual === 'number' && Number.isFinite(actual) && actual === specification.expected
    : isDeepStrictEqual(actual, specification.expected);
  return { passed, reason: passed ? null : 'Output does not match the independently checked answer' };
}

function identityFor(model) {
  const identity = {
    runtime: model?.runtime,
    modelId: model?.modelId ?? model?.id,
    artifactId: model?.artifactId ?? model?.digest ?? model?.revision,
    harnessId: model?.harnessId ?? null,
  };
  for (const key of ['runtime', 'modelId', 'artifactId']) {
    if (typeof identity[key] !== 'string' || !identity[key].trim()) throw new TypeError(`Model qualification requires ${key}`);
  }
  if (identity.harnessId !== null && (typeof identity.harnessId !== 'string' || !identity.harnessId.trim())) throw new TypeError('Invalid qualification harness identity');
  return identity;
}

/** artifactId must identify verified immutable weights (digest/pinned revision),
 * never merely an installed tag. Include adapter identity in artifactId and
 * runtime/worker/prompt-generation changes in harnessId. No filesystem or network
 * verification happens here: the owning local queue verifies those identities.
 */
export function modelQualificationCacheKey({ capability, model }) {
  modelQualificationProbes(capability);
  return createHash('sha256').update(JSON.stringify({ version: MODEL_QUALIFICATION_VERSION, capability, identity: identityFor(model) })).digest('hex');
}

/** Run inside an existing Device reservation. generate is an injected async
 * ({messages,signal,probeId,turnIndex,capability}) => final text or local wrapper.
 * It owns model invocation, timeout and cancellation cleanup. This module never
 * launches processes, uses user input, executes generated code or acquires a
 * second reservation. Wrong answers remain explicit results. All thrown runtime
 * errors propagate, including cleanup/setup/binding errors; they are never
 * converted to model-quality findings. Cancellation also rejects after the
 * owned generator settles/cleans up.
 * The caller may persist the returned record and check reuse with the helper.
 */
export async function runModelQualification({ capability, model, generate, signal = new AbortController().signal, now = Date.now }) {
  const suite = modelQualificationProbes(capability);
  const identity = identityFor(model);
  const cacheKey = modelQualificationCacheKey({ capability, model });
  if (typeof generate !== 'function') throw new TypeError('Qualification requires an injected generator');
  signal.throwIfAborted();
  const startedAt = new Date(now()).toISOString();
  const probes = [];
  for (const probe of suite) {
    signal.throwIfAborted();
    const messages = [{ role: 'system', content: instructions }];
    const turns = [];
    for (const [turnIndex, specification] of probe.turns.entries()) {
      signal.throwIfAborted();
      messages.push({ role: 'user', content: specification.request });
      const start = now();
      try {
        const result = await generate({ messages: messages.map(message => ({ ...message })), signal, probeId: probe.id, turnIndex, capability });
        signal.throwIfAborted();
        const output = extractQualificationOutput(result);
        const incomplete = result?.complete === false || (result?.finishReason != null && result.finishReason !== 'stop');
        const score = incomplete ? { passed: false, reason: 'Generation did not finish' } : scoreQualificationOutput(result, specification);
        turns.push({ turnIndex, output: output?.slice(0, 16384) ?? null, completed: !incomplete,
          outputTruncated: output !== null && output.length > 16384,
          ...score, durationMs: Math.max(0, now() - start) });
        messages.push({ role: 'assistant', content: output?.slice(0, 16384) ?? '' });
      } catch (error) {
        signal.throwIfAborted();
        throw error;
      }
    }
    probes.push({ id: probe.id, passed: turns.length === probe.turns.length && turns.every(result => result.passed), turns });
  }
  signal.throwIfAborted();
  const passed = probes.filter(probe => probe.passed).length;
  const total = suite.length;
  return { version: MODEL_QUALIFICATION_VERSION, identity, cacheKey, capability, status: passed === total ? 'qualified' : 'failed', passed, total, score: passed / total, criteria, probes, startedAt, completedAt: new Date(now()).toISOString() };
}

/** Validate a completed measurement, including genuine wrong answers. A failed
 * quality score can be retained to avoid retesting known unsuitable weights.
 * Incomplete generations and transport/runtime failures cannot be cached as
 * quality findings. This checks internal consistency, not cryptographic origin.
 */
export function isCompleteModelQualificationMeasurement(result, options) {
  const suite = modelQualificationProbes(options.capability);
  if (!result || result.version !== MODEL_QUALIFICATION_VERSION || result.capability !== options.capability || result.cacheKey !== modelQualificationCacheKey(options) || !isDeepStrictEqual(result.identity, identityFor(options.model)) || !isDeepStrictEqual(result.criteria, criteria) || result.total !== suite.length || !Array.isArray(result.probes) || result.probes.length !== suite.length) return false;
  const started = Date.parse(result.startedAt), completed = Date.parse(result.completedAt);
  if (!Number.isFinite(started) || !Number.isFinite(completed) || completed < started) return false;
  let passed = 0;
  const valid = suite.every((probe, index) => {
    const saved = result.probes[index];
    if (saved?.id !== probe.id || !Array.isArray(saved.turns) || saved.turns.length !== probe.turns.length) return false;
    let probePassed = true;
    const validTurns = probe.turns.every((specification, turnIndex) => {
      const savedTurn = saved.turns[turnIndex];
      if (!savedTurn || savedTurn.turnIndex !== turnIndex || savedTurn.completed !== true || savedTurn.outputTruncated !== false || savedTurn.error || typeof savedTurn.output !== 'string' || savedTurn.output.length > 16384 || !Number.isFinite(savedTurn.durationMs) || savedTurn.durationMs < 0) return false;
      const score = scoreQualificationOutput(savedTurn.output, specification);
      if (!score.passed) probePassed = false;
      return savedTurn.passed === score.passed && savedTurn.reason === score.reason;
    });
    if (probePassed) passed++;
    return validTurns && saved.passed === probePassed;
  });
  return valid && result.passed === passed && result.score === passed / suite.length && result.status === (passed === suite.length ? 'qualified' : 'failed');
}

/** Recheck the entire stored qualification instead of trusting a status flag. */
export function isReusableModelQualification(result, options) {
  return isCompleteModelQualificationMeasurement(result, options) && result.status === 'qualified';
}

import { catalog } from './model-catalog.mjs';
import { trainingModel } from './tool-artifacts.mjs';

// Each chat's context window, sized to the model and to this Mac (redesign
// phase 5). Nothing here downloads, loads or runs a model.
//
// Model facts are the published maximum context and the attention shape from
// each model's own config.json (num_hidden_layers, num_key_value_heads,
// head_dim). They come from the catalog entries (lib/model-catalog.mjs) and
// the pinned MLX base (lib/tool-artifacts.mjs); a model without them keeps the
// floor.
//
// KV-cache estimate (conservative): a 16-bit cache holds a key and a value
// for every layer and KV head, so each token costs
//   2 (K and V) × layers × kvHeads × headDim × 2 bytes.
// Runtimes may quantize the cache or share pages; this estimate never assumes
// they do. The memory a chat may use for its cache is what this Mac reports as
// available, minus the model's weights (its download size, a lower bound for
// resident weights), minus a fixed reserve for the runtime, activations and
// the rest of the Mac, and then only half of what is left. The window is the
// largest power of two between the floor and the model's maximum that fits.
export const CONTEXT_FLOOR = 8192;
const RESERVE_GB = 2;
const CACHE_SHARE = 0.5;
const BYTES_PER_VALUE = 2;

// Runners that accept a context length per request. Ollama takes num_ctx on
// each call (lib/model.mjs). The MLX worker (scripts/email-chat-worker.py)
// accepts only 2048, 4096 or 8192 tokens; changing that script changes its
// identity, which would force every tuned chat adapter to be retested. MLX
// chats therefore keep 8192 tokens.
export const SIZED_RUNNERS = new Set(['ollama']);
export const RUNNER_LIMITS = new Map([['mlx', 8192]]);

/** The catalog facts for a bound model, or null when none are recorded. */
export function contextSpec(model) {
  if (!model || typeof model !== 'object') return null;
  if (model.runtime === 'mlx' && model.id === trainingModel.repository) return trainingModel.contextSpec || null;
  if (model.runtime === 'ollama') {
    const digest = typeof model.digest === 'string' ? model.digest.replace(/^sha256:/, '') : null;
    const entry = catalog.find(item => item.id === model.id && (!digest || item.digest === digest));
    return entry?.contextSpec || null;
  }
  return null;
}

/** Bytes one token of context costs in a 16-bit KV cache. */
export function kvBytesPerToken({ layers, kvHeads, headDim }) {
  return 2 * layers * kvHeads * headDim * BYTES_PER_VALUE;
}

/**
 * The context length (tokens) for a chat with this model on this Mac.
 * @param {{runtime?: string, id?: string, digest?: string}} model
 * @param {{availableMemoryGB?: number, freeMemoryGB?: number}} machine from health()
 * @param {{spec?: object, weightsGB?: number}} [options] for tests and callers that already know them
 */
export function contextLength(model, machine, { spec = contextSpec(model), weightsGB } = {}) {
  const runnerLimit = RUNNER_LIMITS.get(model?.runtime);
  const maximum = Math.min(spec?.maxContext || CONTEXT_FLOOR, runnerLimit || Infinity);
  const floor = Math.min(CONTEXT_FLOOR, maximum);
  if (!spec || !SIZED_RUNNERS.has(model?.runtime)) return floor;
  const available = Number(machine?.availableMemoryGB ?? machine?.freeMemoryGB);
  const weights = Number(weightsGB ?? spec.weightsGB);
  if (!Number.isFinite(available) || !Number.isFinite(weights) || weights <= 0) return floor;
  const cacheBytes = (available - weights - RESERVE_GB) * 1e9 * CACHE_SHARE;
  const tokens = cacheBytes / kvBytesPerToken(spec);
  let size = floor;
  while (size * 2 <= maximum && size * 2 <= tokens) size *= 2;
  return size;
}

/** The model with its sized context, for one turn. The saved chat keeps its own record. */
export function sizedModel(model, machine) {
  // Models without recorded facts, and runners that take no per-request
  // length, keep the window they were set up with.
  if (!model || !SIZED_RUNNERS.has(model.runtime) || !contextSpec(model)) return model;
  return { ...model, context: Math.max(model.context || 0, contextLength(model, machine)) };
}

/**
 * Memory this Mac reports as available now, the same estimate health() uses
 * (macOS vm_stat free + inactive + speculative pages; OS free memory elsewhere).
 */
export async function currentMachine() {
  const os = await import('node:os');
  let availableMemoryGB = os.freemem() / 2 ** 30;
  if (os.platform() === 'darwin') try {
    const { execFile } = await import('node:child_process');
    const stdout = await new Promise((resolve, reject) => execFile('vm_stat', (error, out) => error ? reject(error) : resolve(out)));
    const page = Number(stdout.match(/page size of (\d+) bytes/)?.[1] ?? 4096);
    const count = label => Number(stdout.match(new RegExp(label + ':\\s+(\\d+)'))?.[1] ?? 0);
    availableMemoryGB = (count('Pages free') + count('Pages inactive') + count('Pages speculative')) * page / 2 ** 30;
  } catch {}
  return { availableMemoryGB };
}

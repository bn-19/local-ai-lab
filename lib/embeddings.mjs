import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { contextPassages } from './context-passages.mjs';
import { runtimePorts } from './runtime-ports.mjs';

// Meaning-based recall (redesign phase 5), behind one interface:
//   provider = { id, embed(texts: string[]) => Promise<number[][]> }
// The real provider is a small local embedding model in the project's Ollama
// runtime. It is used only when that exact reviewed model is installed; it is
// never downloaded here. Without it, every caller keeps keyword ranking.
// Embedding is inference: callers run inside a reserved device job (a turn).
//
// The model below is the chosen catalog entry. Its manifest digest is not yet
// pinned in this build (the registry could not be reached when it was added),
// so embeddingProvider() returns null and downloads are refused until the
// digest and manifest are reviewed and recorded like the chat models.
export const embeddingModel = Object.freeze({
  id: 'nomic-embed-text:v1.5', runtime: 'ollama', digest: null, license: 'Apache-2.0',
  source: 'https://ollama.com/library/nomic-embed-text', purpose: 'Finds earlier passages by meaning for recall.',
});

const VECTOR_DIR = '.local-lab/vectors';
const MAX_ENTRIES = 4000;          // vectors kept per chat (oldest dropped first)
const MAX_NEW_PER_CALL = 256;      // passages embedded per turn; the rest later
const MAX_PASSAGES_PER_SIDE = 12;  // per message, from its start
const BATCH = 32;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RELATED = 0.35;       // cosine below this counts as unrelated

/** The installed, reviewed embedding model as a provider, or null. */
export async function embeddingProvider({ installed } = {}) {
  if (!embeddingModel.digest) return null;
  let list = installed;
  if (!list) {
    try { list = await (await import('./model.mjs')).models(); } catch { return null; }
  }
  const found = list.find(item => item.id === embeddingModel.id && String(item.digest).replace(/^sha256:/, '') === embeddingModel.digest);
  return found ? ollamaEmbedder(embeddingModel.id) : null;
}

export function ollamaEmbedder(id, { url = `http://127.0.0.1:${runtimePorts().ollama}`, signal } = {}) {
  return {
    id,
    async embed(texts) {
      const response = await fetch(url + '/api/embed', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: id, input: texts, keep_alive: 0 }),
        signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(120000)]),
      });
      if (!response.ok) throw Error('Local embedding request failed: ' + response.status);
      const body = await response.json();
      if (!Array.isArray(body.embeddings) || body.embeddings.length !== texts.length) throw Error('Unexpected embedding response.');
      return body.embeddings;
    },
  };
}

export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length && i < b.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
const key = text => createHash('sha256').update(text).digest('hex').slice(0, 32);
const encode = vector => Buffer.from(new Float32Array(vector).buffer).toString('base64');
// Copy out of Buffer's shared pool before reading floats.
const decode = text => Array.from(new Float32Array(Uint8Array.from(Buffer.from(text, 'base64')).buffer));

function storeFile(chatId, root) {
  if (!uuid.test(String(chatId))) throw Error('Invalid chat id.');
  return path.join(root, chatId + '.json');
}
async function readStore(file, model) {
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (saved?.version === 1 && saved.model === model && saved.entries && typeof saved.entries === 'object') return saved;
  } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  return { version: 1, model, entries: {} };
}

/**
 * Vectors for these texts, from the chat's local store, embedding at most
 * MAX_NEW_PER_CALL missing ones. Returns a Map text → vector (missing when
 * not embedded yet).
 */
export async function vectorsFor(provider, chatId, texts, { root = VECTOR_DIR } = {}) {
  const file = storeFile(chatId, root);
  const store = await readStore(file, provider.id);
  const unique = [...new Set(texts.filter(text => typeof text === 'string' && text.trim()))];
  const missing = unique.filter(text => !store.entries[key(text)]).slice(0, MAX_NEW_PER_CALL);
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    const vectors = await provider.embed(batch);
    batch.forEach((text, index) => { if (Array.isArray(vectors[index])) store.entries[key(text)] = encode(vectors[index]); });
  }
  if (missing.length) {
    const keys = Object.keys(store.entries);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete store.entries[old];
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file + '.part', JSON.stringify(store), { mode: 0o600 });
    await rename(file + '.part', file);
  }
  const found = new Map();
  for (const text of unique) if (store.entries[key(text)]) found.set(text, decode(store.entries[key(text)]));
  return found;
}

/** Remove a chat's vectors (the chat was deleted). */
export async function deleteChatVectors(chatId, { root = VECTOR_DIR } = {}) {
  if (!uuid.test(String(chatId))) return;
  await rm(storeFile(chatId, root), { force: true });
}

const sides = text => contextPassages(String(text ?? '')).slice(0, MAX_PASSAGES_PER_SIDE).map(part => part.text);

/**
 * Meaning-based ranks for the older exchanges of one chat, for fitHistory's
 * options.semantic. An exchange whose passages are not all embedded yet is
 * left out, so keyword ranking covers it.
 */
export async function semanticRanks(provider, chatId, older, request, options) {
  if (!provider || !older.length) return null;
  const perTurn = older.map(exchange => ({ user: sides(exchange.request), assistant: sides(exchange.response) }));
  const [query] = await provider.embed([request]);
  const vectors = await vectorsFor(provider, chatId, perTurn.flatMap(item => [...item.user, ...item.assistant]), options);
  return perTurn.map(item => {
    const best = list => list.reduce((top, text) => {
      const vector = vectors.get(text);
      if (!vector) return { ...top, complete: false };
      const score = cosine(query, vector);
      return score > top.score ? { text, score, complete: top.complete } : top;
    }, { text: '', score: -1, complete: true });
    const user = best(item.user), assistant = best(item.assistant);
    if (!user.complete || !assistant.complete) return null;
    const score = Math.max(user.score, assistant.score);
    return { score: score >= RELATED ? score : 0, user: user.text, assistant: assistant.text };
  });
}

/**
 * Meaning-based scores for cross-chat recall candidates (already filtered by
 * lib/history-recall.mjs: never private chats or private turns). Returns a
 * Map `${chatId}:${turnId}` → {score, excerpt, start}.
 */
export async function crossChatScores(provider, candidates, request, options) {
  const scores = new Map();
  if (!provider || !candidates.length) return scores;
  const [query] = await provider.embed([request]);
  const byChat = new Map();
  for (const item of candidates) byChat.set(item.chatId, [...(byChat.get(item.chatId) || []), item]);
  for (const [chatId, items] of byChat) {
    const vectors = await vectorsFor(provider, chatId, items.flatMap(item => item.snippets.map(part => part.text)), options);
    for (const item of items) {
      let top = null;
      for (const part of item.snippets) {
        const vector = vectors.get(part.text);
        if (!vector) continue;
        const score = cosine(query, vector);
        if (!top || score > top.score) top = { score, excerpt: part.text, start: part.offset };
      }
      if (top && top.score >= RELATED) scores.set(item.chatId + ':' + item.turnId, top);
    }
  }
  return scores;
}

// HTTP routes for model records (redesign phase 3), separate from server.mjs
// so they can be tested with a request stream and a store double. Bodies are
// validated in lib/model-records.mjs; jsonBody answers bad JSON and bodies
// over 32 KiB with 400.
import { jsonBody } from './json-body.mjs';

// What a cross-origin preflight may ask for on /api/*. PATCH renames a model.
export const PREFLIGHT_HEADERS = {
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Filename, X-Local-Lab-Session',
  'Access-Control-Max-Age': '600',
};

const item = /^\/api\/models\/([a-f0-9-]{36})(?:\/(save|delete))?$/;
// Background improvement (redesign phase 6).
const improvementPath = /^\/api\/models\/([a-f0-9-]{36})\/(?:improvement(?:\/(run|offer))?|versions\/(\d{1,4})\/use)$/;
/**
 * @param {{method: string, pathname: string, searchParams: URLSearchParams, req: import('node:stream').Readable, store: () => Promise<object>}} input
 * @returns {Promise<{status: number, body: object} | null>} null when the path is not a model route.
 */
export async function modelRoute({ method, pathname, searchParams, req, store, improvement = null }) {
  const improving = improvementPath.exec(pathname);
  if (improving) {
    if (!improvement) return { status: 404, body: { error: 'Endpoint not found' } };
    const [, modelId, run, version] = improving;
    if (version !== undefined) {
      if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } };
      return { status: 200, body: await improvement.use(modelId, Number(version)) };
    }
    if (run) {
      if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } };
      // The offer: { answer: 'turn-on' | 'not-now' }, validated in lib/model-improvement.mjs.
      if (run === 'offer') return { status: 200, body: await improvement.offer(modelId, await jsonBody(req)) };
      return { status: 202, body: await improvement.run(modelId) };
    }
    if (method === 'GET') return { status: 200, body: await improvement.get(modelId) };
    if (method === 'PATCH') return { status: 200, body: await improvement.change(modelId, await jsonBody(req)) };
    return { status: 405, body: { error: 'Method not allowed' } };
  }
  if (pathname === '/api/models') {
    if (method === 'GET') return { status: 200, body: await (await store()).list() };
    if (method === 'POST') return { status: 201, body: await (await store()).create(await jsonBody(req)) };
    return { status: 405, body: { error: 'Method not allowed' } };
  }
  const match = item.exec(pathname);
  if (!match) return null;
  const [, modelId, action] = match;
  const models = await store();
  if (!action && method === 'GET') return { status: 200, body: await models.get(modelId) };
  if (!action && method === 'PATCH') return { status: 200, body: await models.update(modelId, await jsonBody(req)) };
  if (action === 'save' && method === 'POST') return { status: 200, body: await models.save(modelId) };
  if (action === 'delete' && method === 'POST')
    return { status: 200, body: await models.remove(modelId, await jsonBody(req), { dryRun: searchParams?.get('dryRun') === '1' }) };
  return { status: 405, body: { error: 'Method not allowed' } };
}

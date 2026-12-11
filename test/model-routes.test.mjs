// The /api/models* HTTP routes and the shared JSON body reader, driven with
// request streams and a store double (server.mjs delegates to modelRoute).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { modelRoute, PREFLIGHT_HEADERS } from '../lib/model-routes.mjs';
import { jsonBody, JSON_BODY_LIMIT } from '../lib/json-body.mjs';

const request = (body = '') => Readable.from(body ? [Buffer.from(body)] : []);
const id = '9a1c2b3d-4e5f-5a6b-8c7d-0e1f2a3b4c5d';
function double() {
  const calls = [];
  const store = {
    list: async () => (calls.push(['list']), { models: [] }),
    create: async body => (calls.push(['create', body]), { id, ...body }),
    get: async modelId => (calls.push(['get', modelId]), { id: modelId }),
    update: async (modelId, body) => (calls.push(['update', modelId, body]), { id: modelId, ...body }),
    save: async modelId => (calls.push(['save', modelId]), { id: modelId, status: 'saved' }),
    remove: async (modelId, body, options) => (calls.push(['remove', modelId, body, options]), { id: modelId, ...options }),
  };
  return { calls, store: async () => store };
}
const route = (d, method, pathname, body, query = '') =>
  modelRoute({ method, pathname, searchParams: new URLSearchParams(query), req: request(body), store: d.store });

test('jsonBody reads an object, treats an empty body as {} and refuses bad JSON or a body over 32 KiB', async () => {
  assert.deepEqual(await jsonBody(request('{"a":1}')), { a: 1 });
  assert.deepEqual(await jsonBody(request('')), {});
  await assert.rejects(jsonBody(request('{"a":')), error => error.status === 400 && /not valid JSON/.test(error.message));
  await assert.rejects(jsonBody(request('"' + 'x'.repeat(JSON_BODY_LIMIT) + '"')), error => error.status === 400 && /too large/.test(error.message));
  // Split across chunks, the limit still applies to the whole body.
  const chunks = Readable.from(Array.from({ length: 5 }, () => Buffer.from('x'.repeat(8000))));
  await assert.rejects(jsonBody(chunks), error => error.status === 400);
});

test('model routes map methods to the store, answer 405 otherwise and pass a dry run through', async () => {
  const d = double();
  assert.equal(await route(d, 'GET', '/api/models/recommend'), null, 'other model paths pass through');
  assert.equal(await route(d, 'GET', `/api/models/${id}/rename`), null);
  assert.deepEqual(await route(d, 'GET', '/api/models'), { status: 200, body: { models: [] } });
  assert.equal((await route(d, 'POST', '/api/models', '{"chatId":"c"}')).status, 201);
  assert.deepEqual((await route(d, 'DELETE', '/api/models')).status, 405);
  assert.deepEqual(await route(d, 'GET', `/api/models/${id}`), { status: 200, body: { id } });
  assert.deepEqual((await route(d, 'PATCH', `/api/models/${id}`, '{"name":"New"}')).body, { id, name: 'New' });
  assert.equal((await route(d, 'POST', `/api/models/${id}/save`)).body.status, 'saved');
  for (const [method, pathname] of [['DELETE', `/api/models/${id}`], ['GET', `/api/models/${id}/save`], ['GET', `/api/models/${id}/delete`], ['PUT', `/api/models/${id}`]])
    assert.equal((await route(d, method, pathname)).status, 405, method + ' ' + pathname);
  const dry = await route(d, 'POST', `/api/models/${id}/delete`, '{"deleteChats":false}', 'dryRun=1');
  assert.deepEqual(dry.body, { id, dryRun: true });
  assert.deepEqual(d.calls.at(-1), ['remove', id, { deleteChats: false }, { dryRun: true }]);
  const real = await route(d, 'POST', `/api/models/${id}/delete`, '');
  assert.deepEqual(d.calls.at(-1), ['remove', id, {}, { dryRun: false }]);
  assert.equal(real.status, 200);
  await assert.rejects(route(d, 'PATCH', `/api/models/${id}`, '{"name":'), error => error.status === 400);
  assert.equal(d.calls.filter(call => call[0] === 'update').length, 1, 'a bad body never reaches the store');
});

test('the API preflight allows PATCH for renaming a model', () => {
  assert.match(PREFLIGHT_HEADERS['Access-Control-Allow-Methods'], /\bPATCH\b/);
  assert.match(PREFLIGHT_HEADERS['Access-Control-Allow-Headers'], /Content-Type/);
});

test('improvement routes: status, pause, improve now (202), use a version; never matched without the feature', async () => {
  const d = double(), calls = [];
  const improvement = {
    get: async modelId => (calls.push(['get', modelId]), { modelId }),
    change: async (modelId, body) => (calls.push(['change', modelId, body]), { modelId, ...body }),
    run: async modelId => (calls.push(['run', modelId]), { jobId: 'j' }),
    use: async (modelId, number) => (calls.push(['use', modelId, number]), { modelId, current: { number } }),
    offer: async (modelId, body) => (calls.push(['offer', modelId, body]), { modelId, offer: 'on' }),
  };
  const call = (method, pathname, body) => modelRoute({ method, pathname, searchParams: new URLSearchParams(), req: request(body), store: d.store, improvement });
  assert.equal((await call('GET', `/api/models/${id}/improvement`)).status, 200);
  assert.deepEqual((await call('PATCH', `/api/models/${id}/improvement`, '{"paused":true}')).body, { modelId: id, paused: true });
  const run = await call('POST', `/api/models/${id}/improvement/run`);
  assert.equal(run.status, 202); assert.equal(run.body.jobId, 'j');
  assert.equal((await call('POST', `/api/models/${id}/versions/2/use`)).body.current.number, 2);
  assert.equal((await call('GET', `/api/models/${id}/versions/2/use`)).status, 405);
  assert.equal((await call('DELETE', `/api/models/${id}/improvement`)).status, 405);
  const offer = await call('POST', `/api/models/${id}/improvement/offer`, '{"answer":"turn-on"}');
  assert.equal(offer.status, 200); assert.deepEqual(calls.at(-1), ['offer', id, { answer: 'turn-on' }]);
  assert.equal((await call('GET', `/api/models/${id}/improvement/offer`)).status, 405, 'answering the offer is a POST only');
  assert.deepEqual(calls.map(item => item[0]), ['get', 'change', 'run', 'use', 'offer']);
  const without = await modelRoute({ method: 'GET', pathname: `/api/models/${id}/improvement`, searchParams: new URLSearchParams(), req: request(), store: d.store });
  assert.equal(without.status, 404);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';
import { LocalAPI, LOOPBACK, observeLocalActivity } from '../src/api.js';
const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
test('hosted adapter sends nothing before explicit pairing, then only direct authenticated loopback',async()=>{
 const calls=[];const api=new LocalAPI({origin:'https://example.vercel.app',fetcher:async(url,options)=>{calls.push({url,options});return response({machine:{},runtimes:{}});}});
 await assert.rejects(()=>api.get('/api/state'),/Connect/);assert.equal(calls.length,0);
 await api.pair(' scoped-token ');assert.equal(calls[0].url,LOOPBACK+'/api/health');assert.equal(calls[0].options.headers.Authorization,'Bearer scoped-token');assert.equal(calls[0].options.targetAddressSpace,'loopback');assert.equal(calls[0].options.credentials,'omit');assert.equal(calls[0].options.redirect,'error');
 api.disconnect();assert.equal(api.token,'');await assert.rejects(()=>api.get('/api/state'),/Connect/);
});
test('failed pairing clears credentials and reports server errors',async()=>{
 const api=new LocalAPI({origin:'https://example.vercel.app',fetcher:async()=>response({error:'Origin not allowed'},403)});
 await assert.rejects(()=>api.pair('token'),/Origin not allowed/);assert.equal(api.token,'');assert.equal(api.connected,false);
});
test('upload keeps raw CSV on fixed local endpoint and encodes filename',async()=>{
 let call;const api=new LocalAPI({origin:LOOPBACK,fetcher:async(url,options)=>{call={url,options};return response({id:'data-1'});}});
 api.token='local-test-token';const file=new File(['a,b\n1,2\n'],'a b.csv');await api.upload(file);assert.equal(call.url,LOOPBACK+'/api/datasets');assert.equal(call.options.body,file);assert.equal(call.options.headers['X-Filename'],'a%20b.csv');
 await assert.rejects(()=>api.get('//evil.example/api/state'),/Unsupported/);
});

test('fetch uses the browser global receiver required by native Window.fetch',async()=>{
 const api=new LocalAPI({origin:'https://example.vercel.app',fetcher:async function(){assert.equal(this,globalThis);return response({machine:{},runtimes:{}});}});
 await api.pair('test-token');assert.equal(api.connected,true);api.disconnect();
});

test('document upload uses the local file endpoint and keeps content out of JSON',async()=>{
 const calls=[];const api=new LocalAPI({origin:'http://127.0.0.1:4173',fetcher:async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify({id:'doc',kind:'document'}),{headers:{'Content-Type':'application/json'}});}});
 api.token='test';const file=new Blob(['private text']);Object.defineProperty(file,'name',{value:'notes.md'});
 await api.upload(file);
 assert.ok(calls[0].url.endsWith('/api/files'));assert.equal(calls[0].options.body,file);assert.equal(calls[0].options.headers['Content-Type'],'application/octet-stream');
 api.disconnect();
});

test('isolated native 4174 uses its own exact same origin; hosted pages keep production loopback',async()=>{let target;const api=new LocalAPI({origin:'http://127.0.0.1:4174',fetcher:async url=>{target=url;return response({machine:{},runtimes:{}});}});await api.pair('test');assert.equal(target,'http://127.0.0.1:4174/api/health');api.disconnect();const other=new LocalAPI({origin:'http://127.0.0.1:4999',fetcher:async url=>{target=url;return response({machine:{},runtimes:{}});}});await other.pair('test');assert.equal(target,LOOPBACK+'/api/health');other.disconnect();});

test('trend upload selects text-preserving local import without changing existing uploads',async()=>{let call;const api=new LocalAPI({origin:LOOPBACK,fetcher:async(url,options)=>{call={url,options};return response({id:'trend'});}});api.token='fixture';await api.upload(new File(['Date,Amount\n2026-01-01,1\n'],'fictional.csv'),{trend:true});assert.equal(call.url,LOOPBACK+'/api/trends/datasets');});

test('a queued conversation wakes the idle poll and returns to idle after its result', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let jobs=[], reads=0;
  const seen=[];
  const api=new LocalAPI({origin:LOOPBACK,fetcher:async url=>{
    if (url.endsWith('/health')) return response({machine:{},runtimes:{}});
    reads++;
    return response({jobs});
  }});
  const release=observeLocalActivity(event=>{
    if (event.type==='state') seen.push(event.state.jobs[0]?.status);
  });
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  try {
    await api.pair('fixture'); await flush();
    jobs=[{kind:'conversation-turn',status:'queued'}];
    await api.get('/api/state');
    jobs=[{kind:'conversation-turn',status:'ready'}];
    t.mock.timers.tick(500); await flush();
    assert.deepEqual(seen,[undefined,'queued','ready']);
    t.mock.timers.tick(3900); await flush();
    assert.equal(reads,3);
  } finally {release();api.disconnect();}
});

test('companion setup opts in to the hosted origin documented in the README', async () => {
  const [readme, html] = await Promise.all([
    readFile(new URL('../../README.md', import.meta.url), 'utf8'),
    readFile(new URL('../index.html', import.meta.url), 'utf8'),
  ]);
  const hosted = readme.match(/\[hosted workspace\]\((https:\/\/[^)]+)\)/)?.[1];
  assert.ok(hosted, 'The README links to the public hosted workspace');
  const { document } = parseHTML(html);
  const setup = document.querySelector('#pair-options .instructions');
  const commands = [...setup.querySelectorAll('code')].map(node => node.textContent);
  assert.ok(commands.includes('LOCAL_LAB_ORIGIN=' + new URL(hosted).origin + ' npm run dev'));
  assert.ok(commands.includes('npm run dev'));
  assert.equal(setup.querySelector('a').getAttribute('href'), LOOPBACK + '/app/');
  const guided = document.querySelector('#pair-options .boundary');
  assert.match(guided.textContent, /workspace that opens inside the app/);
  assert.equal(guided.querySelector('code, input'), null, 'the app path does not ask for a token or command');
  const manual = document.querySelector('#manual-pair');
  assert.match(manual.textContent, /Finder/);
  assert.equal(manual.querySelector('#pair-token').getAttribute('type'), 'password');
});

test('poll errors say whether the companion answered: network failures vs HTTP errors', async t => {
  let mode = 'http';
  const api = new LocalAPI({ origin: LOOPBACK, fetcher: async url => {
    if (url.endsWith('/api/health')) return response({ machine: {}, runtimes: {} });
    if (mode === 'http') return response({ error: 'Busy' }, 500);
    throw new TypeError('Failed to fetch');
  } });
  const events = [];
  const stop = observeLocalActivity(event => { if (event.type === 'error') events.push(event); });
  t.after(() => { stop(); api.disconnect(); });
  await api.pair('fixture');
  await api.refreshActivity().catch(() => {});
  mode = 'down';
  await api.refreshActivity().catch(() => {});
  api.stopActivity();
  const http = events.find(event => event.status === 500);
  assert.equal(http.network, false); assert.equal(http.error, 'Busy');
  const down = events.at(-1);
  assert.equal(down.network, true); assert.match(down.error, /Cannot reach the local companion/);
});

import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import test from 'node:test';import assert from 'node:assert/strict';
import {cp,mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';import os from 'node:os';import path from 'node:path';
import {verifiedDownload,verifiedWeights} from '../lib/verified-download.mjs';
import {prepareRuntimeAndWeights} from '../lib/tool-setup.mjs';
import {trainingRuntimeSpec,managedRuntimeStatus,trainingPython,validatePythonLayout,isolatedPythonEnv,bootstrapTrainingRuntime,downloadTrainingWheels} from '../lib/managed-python.mjs';
const pinFor=bytes=>({url:'https://files.pythonhosted.org/packages/test/fixture.whl',sha256:createHash('sha256').update(bytes).digest('hex'),sizeBytes:bytes.length});

test('cold managed setup pins complete wheel-only closure and never probes legacy/global Python',async()=>{
 const before=process.cwd(),root=await mkdtemp(path.join(os.tmpdir(),'local-lab-python-test-'));
 try{
  process.chdir(root);const spec=await trainingRuntimeSpec();
  assert.equal(spec.python.version,'3.12.16');assert.equal(spec.wheels.packages.length,46);assert.equal(spec.downloadBytes,156084339);
  assert.ok(spec.wheels.packages.every(p=>p.filename.endsWith('.whl')&&!p.filename.includes('macosx_26')));
  await mkdir('.venv/bin',{recursive:true});await writeFile('.venv/bin/python','#!/bin/sh\ntouch legacy-used\n',{mode:0o700});
  await assert.rejects(trainingPython(),/Download the local learning setup/);assert.equal((await managedRuntimeStatus()).ready,false);
  await assert.rejects(readFile('legacy-used'),{code:'ENOENT'});
  // Never adopt or overwrite an unmarked directory merely because its name matches a pin.
  await mkdir(spec.root,{recursive:true});await writeFile(path.join(spec.root,'user-file'),'preserve');
  assert.match((await managedRuntimeStatus()).error,/ownership record is missing/);
  // Setup itself is gated to Apple Silicon macOS; elsewhere it must refuse before touching the directory.
  const appleSilicon=process.platform==='darwin'&&process.arch==='arm64';
  await assert.rejects(bootstrapTrainingRuntime(new AbortController().signal,async()=>{}),appleSilicon?/ownership record is missing/:/supports Apple Silicon macOS/);
  assert.equal(await readFile(path.join(spec.root,'user-file'),'utf8'),'preserve');
 }finally{process.chdir(before);await rm(root,{recursive:true,force:true});}
});

test('download cancellation removes only partial bytes; retry, verified reuse and corruption are explicit',async()=>{
 const before=process.cwd(),root=await mkdtemp(path.join(os.tmpdir(),'local-lab-download-test-'));
 try{
  process.chdir(root);const bytes=Buffer.from('verified-fixture'),pin=pinFor(bytes),controller=new AbortController();let calls=0;
  await assert.rejects(verifiedDownload(pin,'.local-lab/downloads/fixture.whl',{signal:controller.signal,fetcher:async()=>new Response(new ReadableStream({start(stream){stream.enqueue(bytes.subarray(0,4));controller.abort(Error('cancel fixture'));stream.error(controller.signal.reason);}}))}),/cancel fixture/);
  assert.deepEqual(await readdir('.local-lab/downloads'),[]);
  const result=await verifiedDownload(pin,'.local-lab/downloads/fixture.whl',{fetcher:async()=>{calls++;return new Response(bytes);}});assert.equal(result.downloadedBytes,bytes.length);
  const cached=await verifiedDownload(pin,'.local-lab/downloads/fixture.whl',{fetcher:async()=>assert.fail('cached bytes must not redownload')});assert.equal(cached.cacheReused,true);assert.equal(calls,1);
  await writeFile('.local-lab/downloads/fixture.whl','corrupt');
  await assert.rejects(verifiedDownload(pin,'.local-lab/downloads/fixture.whl',{fetcher:async()=>assert.fail('corrupt cache must fail before execution')}),/failed verification/);
  await writeFile('outside','preserve');await symlink(path.join(root,'outside'),'.local-lab/downloads/link.whl');
  await assert.rejects(verifiedDownload(pin,'.local-lab/downloads/link.whl'),/regular setup artifact/);assert.equal(await readFile('outside','utf8'),'preserve');
 }finally{process.chdir(before);await rm(root,{recursive:true,force:true});}
});

test('Python extraction only accepts reviewed in-tree links and isolated environment removes user Python overrides',()=>{
 validatePythonLayout('python/bin/python3.12\npython/bin/python3\n','-rw-r--r-- 0 root root 1 date python/bin/python3.12\nlrwxrwxrwx 0 root root 0 date python/bin/python3 -> python3.12\n');
 assert.throws(()=>validatePythonLayout('python/bin/python3.12\npython/../../outside\n',''),/Unsafe/);
 assert.throws(()=>validatePythonLayout('python/bin/python3.12\npython/bin/python3\n','-rw date python/bin/python3.12\nlrwx date python/bin/python3 -> /usr/bin/python3\n'),/Unsafe Python archive link/);
 const env=isolatedPythonEnv({PYTHONPATH:'/untrusted',PYTHONHOME:'/global',VIRTUAL_ENV:'/old',__PYVENV_LAUNCHER__:'/global'});
 for(const key of ['PYTHONPATH','PYTHONHOME','VIRTUAL_ENV','__PYVENV_LAUNCHER__'])assert.equal(env[key],undefined);
 assert.equal(env.PIP_CONFIG_FILE,'/dev/null');
});

test('wheel setup bounds parallel downloads and drains siblings on failure', async () => {
  const original = process.cwd(), root = await mkdtemp(path.join(os.tmpdir(), 'local-lab-wheels-'));
  try {
    process.chdir(root);
    const data = Buffer.from('reviewed content');
    const pins = Array.from({length: 6}, (_, index) => {
      const filename = index + '.whl';
      return {...pinFor(data), filename, url: 'https://files.pythonhosted.org/test/' + filename};
    });
    const signal = new AbortController().signal;
    let active = 0, peak = 0;
    const nextFile = Promise.withResolvers();
    const sizes = await downloadTrainingWheels(pins, '.local-lab/success', {
      signal, progress: async () => {},
      fetcher: async url => {
        peak = Math.max(peak, ++active);
        // A slow wheel must not leave the other three download slots idle.
        if (url.endsWith('/0.whl')) await nextFile.promise;
        if (url.endsWith('/4.whl')) nextFile.resolve();
        await new Promise(resolve => setTimeout(resolve, 10));
        active--;
        return new Response(data);
      },
    });
    assert.equal(peak, 4);
    assert.equal(sizes.downloadedBytes, data.length * pins.length);
    assert.equal(sizes.cacheFiles, 0);
    let started = 0, drained = 0, release;
    const ready = new Promise(resolve => { release = resolve; });
    await assert.rejects(downloadTrainingWheels(pins, '.local-lab/failure', {
      signal, progress: async () => {},
      fetcher: async (url, options) => {
        if (++started === 4) release();
        await ready;
        if (url.endsWith('/0.whl')) return new Response(null, {status: 503});
        await new Promise(resolve => options.signal.addEventListener('abort', resolve, {once:true}));
        await new Promise(resolve => setImmediate(resolve));
        drained++;
        throw options.signal.reason;
      },
    }), /HTTP 503/);
    assert.equal(started, 4);
    assert.equal(drained, 3);
    assert.deepEqual(await readdir('.local-lab/failure'), []);
  } finally {
    process.chdir(original);
    await rm(root, {recursive:true, force:true});
  }
});

test('model setup overlaps verified weights and runtime with ordered progress', async () => {
  const weightStarted=Promise.withResolvers(), runtimeStarted=Promise.withResolvers();
  const stages=[];
  let writing=false;
  const installed=await prepareRuntimeAndWeights(new AbortController().signal,async stage=>{
    assert.equal(writing,false);
    writing=true;
    await new Promise(resolve=>setImmediate(resolve));
    stages.push(stage);
    writing=false;
  },async (signal,report)=>{
    await report('Installing local Python');
    runtimeStarted.resolve();
    await weightStarted.promise;
    assert.equal(signal.aborted,false);
    return 'managed runtime';
  },async (signal,report)=>{
    await runtimeStarted.promise;
    await report(50_000_000);
    weightStarted.resolve();
    await report(100_000_000);
  });
  assert.equal(installed,'managed runtime');
  assert.ok(stages.some(s=>s.includes('50 of about 2263 MB received') && s.includes('Installing local Python')));
  assert.ok(stages.some(s=>s.includes('100 of about 2263 MB received')));
});

test('failed model download drains runtime cleanup before the Device can be released', async () => {
  let cleaned=false;
  const cleanupError=Object.assign(Error('Could not confirm process exit'),{code:'LOCAL_PROCESS_CLEANUP_UNCONFIRMED'});
  await assert.rejects(prepareRuntimeAndWeights(new AbortController().signal,async()=>{},async signal=>{
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    await new Promise(resolve=>setImmediate(resolve));
    cleaned=true;
    throw cleanupError;
  },async()=>{throw Error('Model source unavailable');}),error=>error===cleanupError);
  assert.equal(cleaned,true);
});

test('cancelled model setup joins both operations', async () => {
  const controller=new AbortController();
  const cancelled=[];
  const operation=async signal=>{
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    await new Promise(resolve=>setImmediate(resolve));
    cancelled.push(true);
    signal.throwIfAborted();
  };
  const running=prepareRuntimeAndWeights(controller.signal,async()=>{},operation,operation);
  controller.abort(Error('Cancelled by user'));
  await assert.rejects(running,/Cancelled by user/);
  assert.equal(cancelled.length,2);
});

test('weight transfer reports verified bytes, keeps partials out of the model, and reuses the verified file', async () => {
  const original=process.cwd(),root=await mkdtemp(path.join(os.tmpdir(),'local-lab-weight-'));
  try {
    process.chdir(root);
    const bytes=Buffer.from('pinned weights'), directory='.local-lab/models/reviewed';
    const pin={...pinFor(bytes),url:'https://huggingface.co/example/model/resolve/'+'a'.repeat(40)+'/weights.safetensors'};
    const location=path.join(directory,'weights.safetensors'), partialDirectory=path.join(directory,'.cache','local-lab');
    const seen=[];
    const options={partialDirectory,onProgress:n=>seen.push(n),fetcher:async()=>new Response(bytes)};
    await assert.rejects(verifiedWeights({...pin,sha256:'b'.repeat(64)},location,options),/checksum/);
    assert.deepEqual(await readdir(directory),['.cache']);
    assert.deepEqual(await readdir(partialDirectory),[]);
    assert.deepEqual(seen,[]);
    assert.equal((await verifiedWeights(pin,location,options)).downloadedBytes,bytes.length);
    assert.deepEqual(seen,[bytes.length]);
    assert.equal((await verifiedWeights(pin,location,{...options,fetcher:assert.fail})).cacheReused,true);
    assert.deepEqual(seen,[bytes.length]);
  } finally {
    process.chdir(original);
    await rm(root,{recursive:true,force:true});
  }
});

test('installer handoff resumes verified weights and handles ignored ranges or corrupt prefixes', async () => {
  const original=process.cwd(),root=await mkdtemp(path.join(os.tmpdir(),'local-lab-resume-'));
  try {
    process.chdir(root);
    const bytes=Buffer.from('a pinned chat model'),pin={...pinFor(bytes),url:'https://huggingface.co/test/chat/resolve/'+'a'.repeat(40)+'/model.safetensors'};
    for(const scenario of ['resume','full response','corrupt','bad range']){
      const dir='.local-lab/'+scenario,file=dir+'/model.safetensors',partialDirectory=dir+'/.cache';
      const options={partialDirectory,resume:true};
      // An interrupted installer leaves only a private prefix. Nothing is exposed as ready.
      await assert.rejects(verifiedWeights(pin,file,{...options,fetcher:async()=>new Response(bytes.subarray(0,5))}),/size mismatch/);
      await assert.rejects(readFile(file),{code:'ENOENT'});
      const partial=path.join(partialDirectory,(await readdir(partialDirectory))[0]);
      assert.deepEqual(await readFile(partial),bytes.subarray(0,5));
      if(scenario==='corrupt')await writeFile(partial,'wrong');
      const next=verifiedWeights(pin,file,{...options,fetcher:async(url,{headers})=>{
        assert.equal(headers.Range,'bytes=5-');
        if(scenario==='full response')return new Response(bytes);
        return new Response(bytes.subarray(5),{status:206,headers:{'content-range':`bytes ${scenario==='bad range'?4:5}-${bytes.length-1}/${bytes.length}`}});
      }});
      if(scenario==='corrupt'||scenario==='bad range'){
        await assert.rejects(next,/checksum|unexpected byte range/);await assert.rejects(readFile(file),{code:'ENOENT'});
      }else{
        assert.equal((await next).downloadedBytes,bytes.length-(scenario==='resume'?5:0));assert.deepEqual(await readFile(file),bytes);
      }
      assert.deepEqual(await readdir(partialDirectory),[]);
    }
  }finally{process.chdir(original);await rm(root,{recursive:true,force:true});}
});

test('setup rejects a mismatched extracted executable before its first invocation', {
  skip: process.platform !== 'darwin' || process.arch !== 'arm64',
}, async () => {
  const before = process.cwd();
  const root = await mkdtemp(path.join(os.tmpdir(), 'local-lab-executable-pin-'));
  try {
    process.chdir(root);
    // Load the production installer against fixture manifests without changing its pins or API.
    await cp(new URL('../lib/', import.meta.url), 'lib', {recursive: true});
    await mkdir('installer');
    await mkdir('python/bin', {recursive: true});
    await writeFile('python/bin/python3.12', '#!/bin/sh\ntouch python-ran\n', {mode: 0o700});
    execFileSync('/usr/bin/tar', ['-czf', 'fixture.tar.gz', 'python/bin/python3.12']);
    const archive = await readFile('fixture.tar.gz');
    const reviewed = await trainingRuntimeSpec();
    const python = {...reviewed.python, ...pinFor(archive), filename: 'fixture.tar.gz',
      executableSHA256: createHash('sha256').update('expected interpreter').digest('hex')};
    const wheelBytes = Buffer.from('fixture wheel bytes');
    const packages = reviewed.wheels.packages.slice(0, 3).map(item => ({
      ...item, ...pinFor(wheelBytes), url: item.url,
    }));
    await writeFile('installer/python-runtime.json', JSON.stringify(python));
    await writeFile('installer/training-wheels.lock.json', JSON.stringify({...reviewed.wheels, packages}));

    const installer = await import(pathToFileURL(path.join(root, 'lib/managed-python.mjs')));
    const spec = await installer.trainingRuntimeSpec();
    const cache = path.join('.local-lab/downloads/training', spec.id);
    await mkdir(path.join(cache, 'wheels'), {recursive: true});
    await writeFile(path.join(cache, python.filename), archive);
    for (const item of packages) await writeFile(path.join(cache, 'wheels', item.filename), wheelBytes);

    await assert.rejects(installer.bootstrapTrainingRuntime(new AbortController().signal, async () => {}),
      /Extracted Python executable checksum mismatch/);
    await assert.rejects(readFile('python-ran'), {code: 'ENOENT'});
    await assert.rejects(readFile(path.join(spec.root, 'receipt.json')), {code: 'ENOENT'});
    assert.equal((await installer.managedRuntimeStatus()).ready, false);
  } finally {
    process.chdir(before);
    await rm(root, {recursive: true, force: true});
  }
});

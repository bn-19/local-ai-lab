import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm,rename,stat,utimes} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {baseWeightIdentity,fingerprint,fileIdentity,ownedPath,verifyTrainingBase,trainingModel} from '../lib/tool-artifacts.mjs';

test('artifact verification binds bytes and rejects symlink escape and counterfeit base metadata',async()=>{
  const before=process.cwd(),root=await mkdtemp(path.join(os.tmpdir(),'local-lab-artifacts-'));
  try{
    process.chdir(root);await mkdir('.local-lab/models/qwen3-4b-mlx',{recursive:true});
    await writeFile('.local-lab/example','abc');
    assert.equal((await fileIdentity('.local-lab/example')).sha256,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const pinned = await fileIdentity('.local-lab/example', {gitBlob:false});
    assert.equal(pinned.sha256, (await fileIdentity('.local-lab/example')).sha256);
    assert.equal((await fileIdentity('.local-lab/example')).blob, 'f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f');
    assert.equal(Object.hasOwn(pinned, 'blob'), false);
    await writeFile('.local-lab/example','abd');
    assert.notEqual((await fileIdentity('.local-lab/example')).sha256,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    await symlink(path.join(root,'.local-lab/example'),'.local-lab/link');
    await assert.rejects(fileIdentity('.local-lab/link'),/symlinks/);
    await assert.rejects(ownedPath('../outside'),/local app storage/);
    const file='.local-lab/example', original=await stat(file), first=await baseWeightIdentity(file);
    assert.deepEqual(await baseWeightIdentity(file),first);
    await writeFile(file,'xyz');await utimes(file,original.atime,original.mtime);
    const edited=await baseWeightIdentity(file);assert.notEqual(edited.sha256,first.sha256);
    await writeFile('.local-lab/replacement','abc');await rename('.local-lab/replacement',file);
    assert.notEqual((await baseWeightIdentity(file)).sha256,edited.sha256);
    await assert.rejects(baseWeightIdentity('.local-lab/link'),/symlinks/);
    await writeFile(path.join(trainingModel.path,'added_tokens.json'),'fake');
    await assert.rejects(verifyTrainingBase(),/integrity check failed/);
    assert.notEqual(fingerprint({adapter:'a'}),fingerprint({adapter:'b'}));
  }finally{process.chdir(before);await rm(root,{recursive:true,force:true});}
});

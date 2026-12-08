import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {trainingRuntimeSpec} from '../../lib/managed-python.mjs';
import {trainingModel} from '../../lib/tool-artifacts.mjs';
import {transferChatPack} from '../chat-pack.mjs';

test('a wrong revision, counterfeit file or linked model cannot become an approved setup',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'local-lab-pack-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const pack=path.join(root,'pack'), target=path.join(root,'stage'), marker=path.join(target,'installer/prepare-chat');
  await mkdir(pack);await mkdir(path.dirname(marker),{recursive:true});
  const manifest={version:1,model:trainingModel.repository,revision:'other',runtime:(await trainingRuntimeSpec()).id};
  const receipt=path.join(pack,'chat-pack.json');
  await writeFile(receipt,JSON.stringify(manifest));
  await assert.rejects(transferChatPack('install',pack,target),/different/);
  await writeFile(receipt,JSON.stringify({...manifest,revision:trainingModel.revision}));
  const relative=path.join('models','qwen3-4b-mlx','added_tokens.json'), input=path.join(pack,relative);
  await mkdir(path.dirname(input),{recursive:true});
  const outside=path.join(root,'other-file');await writeFile(outside,Buffer.alloc(trainingModel.files['added_tokens.json'].size));
  await symlink(outside,input);
  await assert.rejects(transferChatPack('install',pack,target),/Invalid chat pack file/);
  await rm(input);await writeFile(input,await readFile(outside));
  await assert.rejects(transferChatPack('install',pack,target),/integrity/);
  await assert.rejects(readFile(marker),{code:'ENOENT'});
});

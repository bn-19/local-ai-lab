import {constants} from 'node:fs';
import {copyFile,lstat,mkdir,readFile,realpath,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {trainingRuntimeSpec} from '../lib/managed-python.mjs';
import {trainingModel} from '../lib/tool-artifacts.mjs';
import {hashFile} from '../lib/verified-download.mjs';

async function directory(root) {
  if (!(await lstat(root)).isDirectory()) throw Error('Choose the extracted Local Lab Chat Pack folder.');
  return realpath(root);
}

// Both ends use the pins shipped in the app. No paths or executable files are
// selected by the pack manifest, and no account data enters a distribution.
async function copyPublicFiles(source, destination, spec) {
  const model = path.relative('.local-lab', trainingModel.path);
  const downloads = path.join('downloads','training',spec.id);
  const files = [
    ...Object.entries(trainingModel.files).map(([name,pin]) => ({relative:path.join(model,name),...pin})),
    {relative:path.join(downloads,spec.python.filename),...spec.python},
    ...spec.wheels.packages.map(pin => ({relative:path.join(downloads,'wheels',pin.filename),...pin})),
  ];
  for (const pin of files) {
    const input = path.join(source,pin.relative), output = path.join(destination,pin.relative);
    const size = pin.size ?? pin.sizeBytes;
    const stat = await lstat(input);
    if (!stat.isFile() || stat.size !== size || await realpath(input) !== input)
      throw Error('Invalid chat pack file: ' + path.basename(input));
    await mkdir(path.dirname(output),{recursive:true,mode:0o700});
    if (await realpath(path.dirname(output)) !== path.dirname(output)) throw Error('Invalid chat pack destination');
    await copyFile(input,output,constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    const digest = pin.sha256 ? (await hashFile(output)).sha256 :
      createHash('sha1').update('blob '+size+'\0').update(await readFile(output)).digest('hex');
    if (digest !== (pin.sha256 ?? pin.blob)) throw Error('Chat pack integrity check failed: ' + path.basename(input));
  }
}

export async function transferChatPack(mode, source, destination) {
  if (!['export','install'].includes(mode) || !path.isAbsolute(source) || !path.isAbsolute(destination))
    throw Error('Expected a chat pack operation and absolute directories.');
  const from = await directory(source), spec = await trainingRuntimeSpec();
  const manifest = {version:1,model:trainingModel.repository,revision:trainingModel.revision,runtime:spec.id};
  if (mode === 'export') await mkdir(destination,{mode:0o700});
  else {
    const file=path.join(from,'chat-pack.json'), info=await lstat(file);
    if (!info.isFile() || info.size>4096) throw Error('Choose a compatible Local Lab Chat Pack.');
    const supplied=JSON.parse(await readFile(file,'utf8'));
    if (!supplied || Object.entries(manifest).some(([key,value]) => supplied[key] !== value))
      throw Error('This chat pack belongs to a different Local Lab model or runtime.');
  }
  const to = await directory(destination);
  await copyPublicFiles(from,to,spec);
  if (mode === 'install') {
    await writeFile(path.join(to,'installer','prepare-chat'),manifest.revision,{mode:0o600,flag:'wx'});
  } else {
    await copyFile(new URL('Qwen-LICENSE.txt',import.meta.url),path.join(to,'Qwen-LICENSE.txt'));
    const credits=[
      'Local Lab Chat Pack', '',
      'Qwen3-4B by the Qwen team, 4-bit MLX conversion by MLX Community. Apache License 2.0.',
      'https://huggingface.co/'+manifest.model+'/tree/'+manifest.revision,
      'The original Python distribution and wheel archives include their respective license notices.',
      spec.python.url,...spec.wheels.packages.map(pin => pin.name+' '+pin.version+' '+pin.url),
    ];
    await writeFile(path.join(to,'SOURCES.txt'),credits.join('\n')+'\n',{mode:0o600});
    await writeFile(path.join(to,'chat-pack.json'),JSON.stringify(manifest)+'\n',{mode:0o600});
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  await transferChatPack(...process.argv.slice(2));

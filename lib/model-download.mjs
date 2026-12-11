import {createHash, randomUUID} from 'node:crypto';
import {createReadStream, createWriteStream, readFileSync} from 'node:fs';
import {mkdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {isVerifiedEntry} from './model-tiers.mjs';

export const freshApproval = 'Review setup again to approve a new download.';
export function requireApproval(received, saved) {
  if (!saved || !received || !Number.isSafeInteger(saved.byteLimit) || saved.byteLimit < 0 ||
      !['recommendationId','model','digest','byteLimit'].every(key => received[key] === saved[key]))
    throw Error(freshApproval);
  return saved;
}

export function reviewedManifest(candidate) {
  // Fail closed: an unverified or placeholder entry (lib/model-tiers.mjs) never reaches the registry.
  if (!isVerifiedEntry(candidate)) throw Error('This model has not been verified for download yet.');
  const name = candidate.id.replace(':', '-');
  let bytes;
  try { bytes = readFileSync(new URL('./manifests/' + name + '.json', import.meta.url)); }
  catch { throw Error('This model has no reviewed manifest yet. ' + freshApproval); }
  if (createHash('sha256').update(bytes).digest('hex') !== candidate.digest) throw Error(freshApproval);
  return bytes;
}

function descriptors(manifest) {
  const {config, layers} = JSON.parse(manifest);
  return [config, ...layers];
}

export function modelBytes(manifest) {
  return descriptors(manifest).reduce((total, blob) => total + blob.size, 0);
}

async function cached(file, blob, signal) {
  try {
    if ((await stat(file)).size !== blob.size) return false;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file, {signal})) hash.update(chunk);
    return 'sha256:' + hash.digest('hex') === blob.digest;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// Only the reserved Device worker updates an approval's debit. Charge before
// the GET so a crash or cancellation cannot restore an in-flight allowance.
export async function installBlobs({approval, manifest, debited, debit, signal, progress,
  root = path.resolve('.local-lab/models'), fetchBlob = fetch}) {
  if (createHash('sha256').update(manifest).digest('hex') !== approval.digest ||
      !Number.isSafeInteger(debited) || debited < 0) throw Error(freshApproval);
  const [name, tag] = approval.model.split(':');
  const missing = [];
  const directory = path.join(root, 'blobs');
  await mkdir(directory, {recursive:true});
  for (const blob of descriptors(manifest)) {
    const file = path.join(directory, blob.digest.replace(':','-'));
    if (!await cached(file, blob, signal)) missing.push({...blob, file});
  }
  const total = missing.reduce((sum, blob) => sum + blob.size, 0);
  if (total > approval.byteLimit - debited) throw Error(freshApproval);
  let completed = 0;
  for (const blob of missing) {
    signal.throwIfAborted();
    debited += blob.size;
    await debit(debited);
    const response = await fetchBlob('https://registry.ollama.ai/v2/library/' + name + '/blobs/' + blob.digest,
      {signal, headers:{'Accept-Encoding':'identity'}});
    if (response.status !== 200 || response.headers.get('content-length') !== String(blob.size) ||
        ![null,'identity'].includes(response.headers.get('content-encoding'))) {
      await response.body?.cancel();
      throw Error('Registry could not confirm the reviewed blob size. ' + freshApproval);
    }
    const hash = createHash('sha256');
    const temp = blob.file + '.' + randomUUID() + '.tmp';
    let size = 0, lastUpdate = 0;
    try {
      await pipeline(response.body, async function* (chunks) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > blob.size) throw Error('Registry exceeded the reviewed blob size');
          hash.update(chunk);
          if (Date.now() - lastUpdate >= 1000) {
            await progress({stage:'Downloading',progress:{completed:completed+size,total}});
            lastUpdate = Date.now();
          }
          yield chunk;
        }
      }, createWriteStream(temp, {flags:'wx',mode:0o600}), {signal});
      if (size !== blob.size || 'sha256:' + hash.digest('hex') !== blob.digest)
        throw Error('Registry blob failed size or digest verification');
      await rename(temp, blob.file);
      completed += size;
      await progress({stage:'Verified download',progress:{completed,total}});
    } finally { await rm(temp,{force:true}); }
  }
  signal.throwIfAborted();
  const target = path.join(root,'manifests','registry.ollama.ai','library',name,tag);
  await mkdir(path.dirname(target), {recursive:true});
  const temp = target + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, manifest, {flag:'wx'});
    signal.throwIfAborted();
    await rename(temp, target);
  } finally { await rm(temp,{force:true}); }
}

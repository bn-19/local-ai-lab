import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { privateDirectory } from './verified-download.mjs';

// V1: magic/version, salt, nonce, ciphertext, GCM tag. The encrypted body is
// ordered file bytes, a UTF-8 JSON manifest, then its uint32 BE length.
const magic = Buffer.from('LocalLab\0');
const headerBytes = magic.length + 1 + 16 + 12;
const tagBytes = 16;
export const archiveLimit = 1024 ** 3;
const manifestLimit = 8 * 1024 ** 2;
const derive = promisify(scrypt);

async function archiveKey(passphrase, salt) {
  if (typeof passphrase !== 'string' || passphrase.length < 12 || Buffer.byteLength(passphrase) > 1024)
    throw Error('Use an archive passphrase of at least 12 characters and at most 1,024 UTF-8 bytes.');
  return derive(passphrase, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 ** 2 });
}
function checkArchiveSize(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > archiveLimit)
    throw Error('This workspace exceeds the 1 GiB archive limit.');
}
async function scratchFile() {
  const dir = await privateDirectory('.local-lab/workspace-transfer'), file = path.join(dir, randomUUID());
  const handle = await open(file, 'wx+', 0o600);
  // No archive or plaintext is reachable by name, even if the companion is killed mid-transfer.
  try { await unlink(file); return handle; }
  catch (error) { await handle.close(); throw error; }
}
async function readAt(handle, size, position) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const part = await handle.read(bytes, offset, size - offset, position + offset);
    if (!part.bytesRead) throw Error('Truncated workspace archive.');
    offset += part.bytesRead;
  }
  return bytes;
}

export async function* fileChunks(handle, length, start = 0) {
  let offset = 0;
  while (offset < length) {
    const chunk = await readAt(handle, Math.min(length - offset, 1024 ** 2), start + offset);
    offset += chunk.length;
    yield chunk;
  }
}

// Preflight includes all file sizes and exact framing overhead before opening
// any source body. Hashes have the same encoded length as their placeholders.
export async function sealWorkspace(data, files, passphrase) {
  const index = [...files].map(([key, entry]) => ({ key, size: entry.size, sha256: '0'.repeat(64) }));
  const manifestSize = Buffer.byteLength(JSON.stringify({ ...data, files: index }));
  if (manifestSize > manifestLimit || index.length > 20000) throw Error('Workspace exceeds the 8 MiB manifest or 20,000-file limit.');
  const size = headerBytes + tagBytes + 4 + manifestSize + index.reduce((n, f) => n + f.size, 0);
  checkArchiveSize(size);
  const salt = randomBytes(16), nonce = randomBytes(12);
  const header = Buffer.concat([magic, Buffer.from([1]), salt, nonce]);
  const key = await archiveKey(passphrase, salt);
  let handle;
  try {
    handle = await scratchFile();
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(header);
    await handle.writeFile(header);
    for (const entry of index) {
      const source = files.get(entry.key), hash = createHash('sha256');
      let count = 0;
      for await (const chunk of source.read()) {
        count += chunk.length;
        if (count > entry.size) throw Error('A workspace file grew during export. Retry.');
        hash.update(chunk);
        await handle.writeFile(cipher.update(chunk));
      }
      entry.sha256 = hash.digest('hex');
      if (count !== entry.size || (source.hash && source.hash !== entry.sha256))
        throw Error('File differs from its saved workspace record: ' + entry.key);
    }
    const manifest = Buffer.from(JSON.stringify({ ...data, files: index }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(manifest.length);
    await handle.writeFile(Buffer.concat([cipher.update(manifest), cipher.update(length), cipher.final(), cipher.getAuthTag()]));
    return { handle, size };
  } catch (error) {
    await handle?.close();
    throw error;
  } finally {
    key.fill(0);
  }
}

export async function openWorkspace(archive, passphrase) {
  const size = (await archive.stat()).size;
  checkArchiveSize(size);
  if (size < headerBytes + tagBytes + 4) throw Error('Choose a Local Lab workspace archive.');
  const header = await readAt(archive, headerBytes, 0);
  if (!header.subarray(0, magic.length).equals(magic)) throw Error('Choose a Local Lab workspace archive.');
  if (header[magic.length] !== 1) throw Error('Unsupported Local Lab archive version.');
  const tag = await readAt(archive, tagBytes, size - tagBytes);
  const key = await archiveKey(passphrase, header.subarray(magic.length + 1, -12));
  let plain;
  try {
    plain = await scratchFile();
    const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(-12)), hash = createHash('sha256');
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    for await (const chunk of fileChunks(archive, size - headerBytes - tagBytes, headerBytes)) {
      const output = decipher.update(chunk);
      hash.update(output);
      await plain.writeFile(output);
    }
    // No plaintext is parsed or published before authentication succeeds.
    try { decipher.final(); }
    catch { throw Error('The passphrase is incorrect or the archive was damaged.'); }
    const lengthAt = size - headerBytes - tagBytes - 4;
    const manifestSize = (await readAt(plain, 4, lengthAt)).readUInt32BE();
    const manifestAt = lengthAt - manifestSize;
    if (manifestSize > manifestLimit || manifestAt < 0) throw Error('Invalid workspace manifest length.');
    const manifest = JSON.parse((await readAt(plain, manifestSize, manifestAt)).toString('utf8'));
    if (!Array.isArray(manifest?.files) || manifest.files.length > 20000) throw Error('Invalid workspace file index.');
    const files = new Map();
    let offset = 0;
    for (const entry of manifest.files) {
      if (!Number.isSafeInteger(entry?.size) || entry.size < 0 || offset + entry.size > manifestAt ||
          !/^[0-9a-f]{64}$/.test(entry.sha256) || typeof entry.key !== 'string' || files.has(entry.key))
        throw Error('Invalid workspace file entry.');
      files.set(entry.key, { size: entry.size, hash: entry.sha256, offset });
      offset += entry.size;
    }
    if (offset !== manifestAt) throw Error('Unexpected workspace archive contents.');
    return { manifest, files, plain, receipt: hash.digest('hex') };
  } catch (error) {
    await plain?.close();
    throw error;
  } finally { key.fill(0); }
}

// A JSON string on the first line keeps the passphrase out of URLs, headers and filenames.
export async function readRestoreRequest(req) {
  const archive = await scratchFile();
  try {
    let prefix = Buffer.alloc(0), passphrase, length = 0;
    for await (let chunk of req) {
      if (passphrase === undefined) {
        const end = chunk.indexOf(10), part = end < 0 ? chunk : chunk.subarray(0, end);
        if (prefix.length + part.length > 8192) throw Error('Invalid archive passphrase.');
        prefix = Buffer.concat([prefix, part]);
        if (end < 0) continue;
        passphrase = JSON.parse(prefix.toString('utf8'));
        prefix.fill(0);
        if (typeof passphrase !== 'string') throw Error('Enter your archive passphrase.');
        chunk = chunk.subarray(end + 1);
      }
      length += chunk.length;
      checkArchiveSize(length);
      await archive.writeFile(chunk);
    }
    if (passphrase === undefined) throw Error('Missing archive passphrase.');
    return { archive, passphrase };
  } catch (error) { await archive.close(); throw error; }
}

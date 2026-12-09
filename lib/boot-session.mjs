import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function bootChanged(previous, current) {
  return uuid.test(previous ?? '') && uuid.test(current ?? '') && previous !== current;
}

export async function bootSession() {
  try {
    const id = process.platform === 'darwin'
      ? (await exec('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], {timeout:2000})).stdout
      : process.platform === 'linux' ? await readFile('/proc/sys/kernel/random/boot_id','utf8') : '';
    const session = id.trim().toLowerCase();
    return uuid.test(session) ? session : null;
  } catch {
    return null;
  }
}

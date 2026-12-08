// Loaded only by the isolated acceptance companion. Suspend at real filesystem
// boundaries so the driver can kill the process reproducibly on either side of actor commit.
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const mode = process.env.PORTABILITY_CUT;
const stop = async () => {
  process.send('restore-cut');
  await new Promise(() => {});
};
if (mode === 'uncommitted') {
  const link = fs.link;
  fs.link = async (source, target) => {
    await link(source, target);
    if (String(source).includes('/workspace-restore/') && String(target).endsWith('.safetensors')) await stop();
  };
} else if (mode === 'committed') {
  const rm = fs.rm;
  fs.rm = async (file, options) => {
    if (String(file).includes('/workspace-restore/')) await stop();
    return rm(file, options);
  };
}
syncBuiltinESMExports();
// Every request except this fixture's own actor RPC is offline, including the normal Mac Ollama port.
const network = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const address = new URL(typeof url === 'string' || url instanceof URL ? url : url.url);
  if (address.origin !== new URL(process.env.TERSE_ACTOR_URL).origin) {
    if (address.pathname.includes('pull') || !['/api/tags','/api/version'].includes(address.pathname))
      process.send('unexpected-network:' + address.pathname);
    throw Error('Offline portability fixture');
  }
  return network(url, options);
};

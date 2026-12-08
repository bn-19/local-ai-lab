import { publicFiles } from './assets.mjs';
import { mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
const root = new URL('../', import.meta.url);
await rm(new URL('dist/', root), { recursive: true, force: true });
await mkdir(new URL('dist/src/', root), { recursive: true });
for (const file of publicFiles) await copyFile(new URL(file, root), new URL(`dist/${file}`, root));
let revision = process.env.VERCEL_GIT_COMMIT_SHA || 'uncommitted';
try { if (revision === 'uncommitted') revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch {}
const { version } = JSON.parse(await readFile(new URL('../package.json', root), 'utf8'));
await writeFile(new URL('dist/build.json', root), JSON.stringify({ app: 'Local Lab', version, revision, builtAt: new Date().toISOString() }));
console.log(`Built ${publicFiles.length} public files; revision ${revision}`);

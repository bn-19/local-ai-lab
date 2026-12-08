import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('writing guides persist explicit corrections while fresh drafts and revisions exclude old facts',()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks',fileURLToPath(new URL('./fixtures/writing-style.mjs',import.meta.url))],{encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stdout+result.stderr);
});

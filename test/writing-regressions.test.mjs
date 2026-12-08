import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
test('both composers use current notes and changed preferences survive persisted state',()=>{
 const run=spawnSync(process.execPath,['--experimental-test-module-mocks',fileURLToPath(new URL('./fixtures/writing-regressions.mjs',import.meta.url))],{encoding:'utf8',timeout:15000});assert.equal(run.status,0,run.stdout+run.stderr);
});

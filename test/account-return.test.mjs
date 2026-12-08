import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const moduleURL = pathToFileURL(path.resolve('lib/personal-accounts.mjs')).href;
test('protected return survives restart, recovery is single-use, and deletion revokes linked sessions', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'local-return-test-'));
  const run = (code) => {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import * as a from ${JSON.stringify(moduleURL)}; import assert from 'node:assert/strict'; ${code}`,
      ],
      { cwd, encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    const first = run(
      `const first=await a.registerAccount({name:'River',password:'initial-pass',adoptExisting:true}); const second=await a.registerAccount({name:'Hill',password:'separate-pass'}); await a.verifyAccountPassword(first.account.id,'initial-pass'); await assert.rejects(a.verifyAccountPassword(first.account.id,'wrong')); await assert.rejects(a.createRecovery(first.token,'wrong')); console.log(JSON.stringify({first,second,returnKey:a.rememberAccount(first.token).credential,recovery:(await a.createRecovery(first.token,'initial-pass')).recoveryCode}));`,
    );
    const next = run(
      `assert.equal(a.accountStatus(${JSON.stringify(first.first.token)}).account,null);const resumed=a.resumeAccount(${JSON.stringify(first.returnKey)});assert.equal(resumed.account.name,'River');const recovered=await a.recoverAccount({name:'River',recoveryCode:${JSON.stringify(first.recovery)},password:'replacement-pass'});assert.throws(()=>a.resumeAccount(${JSON.stringify(first.returnKey)}));await assert.rejects(a.recoverAccount({name:'River',recoveryCode:${JSON.stringify(first.recovery)},password:'another-pass'}));await assert.rejects(a.signIn({name:'River',password:'initial-pass'}));assert.equal(a.accountStatus(resumed.token).account,null);const fresh=a.issueLinkedAccountSession(recovered.account.id);assert.equal(fresh.account.id,recovered.account.id);a.removeAccountIdentity(fresh.token);assert.throws(()=>a.issueLinkedAccountSession(recovered.account.id));assert.equal((await a.signIn({name:'Hill',password:'separate-pass'})).account.name,'Hill');console.log(JSON.stringify({ok:true}));`,
    );
    assert.equal(next.ok, true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

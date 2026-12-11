import path from 'node:path';
import { readdir, rm } from 'node:fs/promises';
import {
  accountStatus,
  verifyAccountPassword,
  withAccount,
  removeAccountIdentity,
} from './personal-accounts.mjs';
import { state, project, save, device, projectSnapshots } from './actors.mjs';
import { keepStorageReferences, storageContext } from './account-workspace.mjs';
import { releaseStorage, storageInventory } from './personal-storage.mjs';
import { ownedPath } from './tool-artifacts.mjs';
import { forgetDataset } from './data.mjs';
export async function deleteAccount(token, input) {
  const account = accountStatus(token).account;
  if (!account) throw Object.assign(Error('Sign in to delete your account.'), { status: 401 });
  if (input.confirmName !== account.name) throw Error('Type the account name to confirm deletion.');
  await verifyAccountPassword(account.id, input.password);
  return withAccount(account.id, async () => {
    const records = await state(),
      queue = JSON.parse(await device.read());
    const active = [...queue.queue, queue.active, queue.activeReport].filter(Boolean);
    if (
      active.some((job) => (job.accountId ?? 'analytics') === account.id) ||
      Object.entries(records).some(
        ([key, value]) => key.startsWith('job:') && ['queued', 'running'].includes(value.status),
      )
    )
      throw Error('Finish or cancel this account’s jobs before deleting it.');
    const others = (await projectSnapshots()).filter((item) => item.ownerId !== account.id);
    const files = [];
    for (const [key, value] of Object.entries(records)) {
      if (!value?.id || !/^[a-f0-9-]{36}$/i.test(value.id)) continue;
      if (others.some((other) => other.records[key])) continue;
      if (key.startsWith('dataset:'))
        files.push(['dataset', value.id, path.join('.local-lab/data', value.id + '.csv')]);
      if (key.startsWith('document:'))
        for (const suffix of ['', '.txt'])
          files.push(['file', value.id, path.join('.local-lab/documents', value.id + suffix)]);
      if (key.startsWith('task:') && value.recipeKind === 'image')
        files.push(['file', value.id, path.join('.local-lab/image-generation/pictures', value.id)]);
      // Meaning-based recall vectors of this account's chats (lib/embeddings.mjs).
      if (key.startsWith('task:') && value.kind === 'conversation')
        files.push(['file', value.id, path.join('.local-lab/vectors', value.id + '.json')]);
    }
    // Journal attribution before actor erasure so a restart can resume every removal.
    let deletion = records.accountDeletion;
    if (!deletion) {
      let reportNames = [];
      try {
        reportNames = await readdir('.local-lab/reports');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      for (const [key, job] of Object.entries(records)) {
        if (
          !key.startsWith('job:') ||
          !/^[a-f0-9-]{36}$/i.test(job?.id ?? '') ||
          (job.accountId ?? 'analytics') !== account.id
        )
          continue;
        if (others.some((other) => other.records[key])) continue;
        for (const name of reportNames)
          if (
            name === job.id ||
            (name.startsWith(job.id + '-') && /^[a-zA-Z0-9]+$/.test(name.slice(job.id.length + 1)))
          )
            files.push(['file', job.id, path.join('.local-lab/reports', name)]);
      }
      await keepStorageReferences(records, Object.keys(records));
      const inventory = await storageInventory(await storageContext());
      const artifacts = inventory.artifacts
        .sort((a, b) => Number(a.kind !== 'adapter') - Number(b.kind !== 'adapter'))
        .map((item) => item.artifactId);
      const privateTraining = [];
      for (const item of inventory.artifacts.filter((item) => item.kind === 'adapter')) {
        const run = item.path;
        if (!run || !path.resolve(run).startsWith(path.resolve('.local-lab/finetune') + path.sep)) continue;
        const id = path.basename(run),
          job = records['job:' + id];
        if (!records['trainingRun:' + id] && (!job || (job.accountId ?? 'analytics') !== account.id))
          continue;
        if (others.some((other) => other.records['job:' + id] || other.records['trainingRun:' + id]))
          continue;
        for (const name of [
          'data',
          'final.json',
          'config.json',
          'manifest.json',
          'baseline.json',
          'adapted.json',
          'result.json',
          'token-budget.json',
          'training.log',
          'run.log',
        ])
          privateTraining.push(path.join(run, name));
      }
      deletion = { files, artifacts, privateTraining };
      await save('accountDeletion', deletion);
    }
    const checked = [];
    for (const [kind, id, file] of deletion.files)
      try {
        checked.push([kind, id, await ownedPath(file)]);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    for (const [kind, id, file] of checked) {
      if (kind === 'dataset') await forgetDataset(id);
      await rm(file, { recursive: true, force: true });
    }
    await device.forgetAccount(account.id);
    await project.eraseAccount();
    for (const artifactId of deletion.artifacts) {
      const result = await releaseStorage({
        ...(await storageContext()),
        artifactId,
        persistReference: save,
      });
      if (!result.released)
        throw Error('Storage is still protected by active work. Retry account deletion when it finishes.');
    }
    for (const file of deletion.privateTraining ?? []) {
      try {
        await rm(await ownedPath(file), { recursive: true, force: true });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    await save('accountDeletion', null);
    await project.eraseAccount();
    removeAccountIdentity(token);
    return { deleted: true };
  });
}

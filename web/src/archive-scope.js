export const archiveExclusions = Object.freeze({
  'named-models': 'Named-model names, purposes, memberships, and saved versions. Affected chats open separately with their history kept within the chat. A model may need setup review.',
  'model-memory': 'Model-only notes and, where named-model data is present, per-model memory settings. Restored chats with those settings keep their history within the chat. About You notes and account memory settings are included when compatible.',
  'adapters': 'Tuned adapter files, tuning history, and reusable tools that require those adapters. Affected chat history and attachments are included. Those chats need model setup review before model-dependent replies.',
});

export function checkedArchiveScope(value) {
  if (!Array.isArray(value) || value.length > Object.keys(archiveExclusions).length ||
      value.some((key, index) => typeof key !== 'string' || !Object.hasOwn(archiveExclusions, key) || value.indexOf(key) !== index))
    throw Error('Unsupported workspace archive scope.');
  return [...value].sort();
}

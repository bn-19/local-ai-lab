export const archiveExclusions = Object.freeze({
  'named-models': 'Named-model names, purposes, memberships, and saved versions. Affected chats open separately with their history kept within the chat. A model may need setup review.',
  'model-memory': 'Model-only notes and settings whose exact chat scope cannot transfer. Ordinary settings with a verified, unaffected scope are included. Affected chats keep their history within the chat. If you turned off About You across models, this applies to all restored chats that support memory.',
  'adapters': 'Tuned adapter files, tuning history, and reusable tools that require those adapters. Affected chat history and attachments are included. Those chats need model setup review before model-dependent replies.',
});

export function checkedArchiveScope(value) {
  if (!Array.isArray(value) || value.length > Object.keys(archiveExclusions).length ||
      value.some((key, index) => typeof key !== 'string' || !Object.hasOwn(archiveExclusions, key) || value.indexOf(key) !== index))
    throw Error('Unsupported workspace archive scope.');
  return [...value].sort();
}

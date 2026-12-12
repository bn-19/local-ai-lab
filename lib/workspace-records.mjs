import path from 'node:path';
import { createHash } from 'node:crypto';
import { trainingModel, fingerprint } from './tool-artifacts.mjs';
import { validTrainingRunId } from './personal-storage.mjs';
import { catalog } from './model-catalog.mjs';
import { chatModelId, chatModelIds, memoryKey, supportsMemory } from './chat-memory-scope.mjs';
import { namedChatBase } from '../web/src/named-chat.js';
import { model as imageModel, weights as imageWeights } from './image-recipe.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;
const families = new Set(['task','job','dataset','document','tool','toolPreview','toolRun','trendResult',
  'trendTool','evaluation','loop','trainingRun','fineTune','recommendation','report']);
const weight = 'adapters.safetensors', config = 'adapter_config.json';
const identity = id => id;
export const adapterRef = run => 'adapter:' + createHash('sha256').update(run).digest('hex').slice(0,32);
export const sharedModels = new Map([
  ...catalog.map(model => ['ollama:' + model.digest, {
    runtime: 'ollama', id: model.id, digest: model.digest, source: model.source, downloadGB: model.downloadGB,
  }]),
  ['mlx:qwen3-4b-mlx', { runtime: 'mlx', id: trainingModel.repository, revision: trainingModel.revision,
    source: 'https://huggingface.co/' + trainingModel.repository + '/tree/' + trainingModel.revision,
    downloadGB: trainingModel.downloadGB }],
  ['image:sd15-fp16', { runtime: imageModel.runtime, id: imageModel.id, revision: imageModel.revision,
    digest: imageWeights.sha256, source: imageWeights.url, downloadGB: imageWeights.sizeBytes / 1e9 }],
]);

function recordType(key) {
  if (key === 'recipe') return 'recipe';
  if (key === 'memory') return 'memory';
  if (key === 'memoryArchive') return 'memoryArchive';
  const [type, id, ...rest] = key.split(':');
  if (rest.length || id === undefined) return null;
  if (['fineTune','trainingRun'].includes(type) && validTrainingRunId(id)) return type;
  if (families.has(type) && uuid.test(id)) return type;
  if (type === 'modelMemory' && digest.test(id)) return type;
  if (type === 'selectedAdapter' && /^[a-z0-9_-]{1,64}$/i.test(id)) return type;
  return null;
}
const unsupportedNamedArchive = () => Error('This archive contains named-model state or model-only notes this build cannot restore.');

function containsAdapter(value) {
  return Boolean(value && typeof value === 'object' &&
    (value.binding?.adapter || value.adapterPath || Object.values(value).some(containsAdapter)));
}

function withoutAdapter(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(withoutAdapter);
  return Object.fromEntries(Object.entries(value).filter(([key, item]) =>
    key !== 'adapterPath' && key !== 'baselineAdapter' && key !== 'adapterSHA256' &&
    !(key === 'binding' && item?.adapter) &&
    !(['prepared', 'toolResult'].includes(key) && containsAdapter(item)),
  ).map(([key, item]) => [key, withoutAdapter(item)]));
}

/** Plan an export without touching model files or changing the source workspace. */
export function workspaceExportRecords(state, owner) {
  const records = exportableRecords(state, owner);
  const namedChats = new Set();
  let named = false;
  for (const [key, record] of Object.entries(state)) {
    if (key.startsWith('model:') && record.status !== 'deleted') {
      named = true;
      for (const id of record.chatIds || []) namedChats.add(id);
      for (const id of record.deletion?.chatIds || []) namedChats.add(id);
    }
    if (key.startsWith('improvement:') && state['model:' + key.slice(12)]?.status !== 'deleted') named = true;
    if (key.startsWith('task:') && record.kind === 'conversation' && (record.modelId || record.formerModel))
      namedChats.add(record.id);
  }
  named ||= namedChats.size > 0;
  const notes = Array.isArray(records.memory?.items) && records.memory.items.some(item => item?.scope === 'model');
  const adapters = named && (Object.entries(records).some(([key, record]) =>
    /^(?:trainingRun|fineTune|selectedAdapter):/.test(key) || containsAdapter(record) ||
    (key.startsWith('job:') && ['model-improve', 'finetune'].includes(record.kind))) ||
    Object.entries(state).some(([key, record]) => key.startsWith('storageRef:adapter:') && record.ownerId === owner && record.active) ||
    Object.entries(state).some(([key, record]) => key.startsWith('improvement:') && containsAdapter(record)));
  // A weight shared with a named model does not identify its memory scope.
  // Only carry settings with a verified ordinary chat in the same namespace.
  const partial = named || notes;
  const memberships = partial ? chatModelIds(state) : null;
  const memorySettings = records.memory?.settings;
  const ordinaryScopes = new Map(), restrictedChats = new Set();
  if (partial) {
    const modelOnlyNotes = new Set((records.memory?.items || []).filter(item => item?.scope === 'model').map(item => item.modelId));
    const aboutYouOptOuts = new Set(memorySettings?.modelsWithoutAboutYou || []);
    for (const [key, task] of Object.entries(records)) {
      if (!key.startsWith('task:') || task.kind !== 'conversation' || !supportsMemory(task)) continue;
      const modelId = chatModelId(task, memberships);
      const detached = namedChats.has(task.id) || (adapters && containsAdapter(task));
      if (detached) continue;
      if (memorySettings?.useAcrossModels === false || modelOnlyNotes.has(modelId) ||
          aboutYouOptOuts.has(modelId) || !namedChatBase(task.model)) {
        restrictedChats.add(task.id);
      } else if (!modelId) {
        ordinaryScopes.set(task.id, memoryKey(task, null));
      }
    }
  }
  const retainedMemory = new Set(ordinaryScopes.values());
  const perModelSettings = named && Object.keys(records)
    .some(key => key.startsWith('modelMemory:') && !retainedMemory.has(key));
  const exclusions = [
    ...(named ? ['named-models'] : []),
    ...(notes || perModelSettings || restrictedChats.size ? ['model-memory'] : []),
    ...(adapters ? ['adapters'] : []),
  ].sort();
  for (const [key, record] of Object.entries(records)) {
    const job = key.startsWith('job:');
    const discardedAdapter = adapters && containsAdapter(record);
    const tuningRecord = /^(?:trainingRun|fineTune|selectedAdapter):/.test(key) ||
      (job && (record.kind === 'finetune' || record.payload?.mode === 'tune'));
    if ((named && key.startsWith('modelMemory:') && !retainedMemory.has(key)) || (adapters && tuningRecord) ||
        (discardedAdapter && key.startsWith('tool:')) || (named && job && record.kind === 'model-improve')) {
      delete records[key];
      continue;
    }
    if (key === 'memory' && notes) records[key] = { ...record, items: record.items.filter(item => item?.scope !== 'model') };
    if (discardedAdapter) records[key] = withoutAdapter(record);
    const detached = namedChats.has(record.id);
    if (key.startsWith('task:') && record.kind === 'conversation') {
      // Edits travel as conversation text. The source account's learning
      // decision must stay on this device, even for backups restored here.
      const chat = records[key];
      if (Array.isArray(chat.turns)) records[key] = { ...chat, turns: chat.turns.map(turn => {
        if (!turn.feedback?.edited || !Object.hasOwn(turn.feedback.edited, 'consent')) return turn;
        const { consent: _local, ...edited } = turn.feedback.edited;
        return { ...turn, feedback: { ...turn.feedback, edited } };
      }) };
      if (detached || discardedAdapter || restrictedChats.has(record.id)) {
        const { modelId, formerModel, prepared, ...chat } = records[key];
        // A removed scope must not become earlier-chat input for another model.
        records[key] = { ...chat, ...(!detached && !discardedAdapter && prepared ? { prepared } : {}),
          useModelMemory: false, turns: chat.turns.map(turn => ({ ...turn, privateTurn: true, memoryScope: null })) };
      } else if (ordinaryScopes.has(record.id)) {
        const scope = ordinaryScopes.get(record.id);
        const earlierChatsAllowed = record.personalChat || state[scope]?.includeEarlierChats === true;
        const turns = records[key].turns.map(turn => {
          if (turn.privateTurn || (earlierChatsAllowed && (!turn.memoryScope || turn.memoryScope === scope))) return turn;
          return { ...turn, privateTurn: true };
        });
        records[key] = { ...records[key], turns };
      }
    }
    if (named && job && record.payload?.namedBinding) {
      const { namedBinding, ...payload } = records[key].payload;
      records[key] = { ...records[key], payload };
    }
  }
  return { records, exclusions };
}

export function exportableRecords(state, owner) {
  if(Object.keys(state).some(k=>k.startsWith("profile:")))throw Error("Workspace export with personal profiles is not supported in this private milestone. Profiles remain on this Mac.");
  return Object.fromEntries(Object.entries(state).filter(([key, value]) => {
    // Machine-specific qualification results belong to the local runtime.
    if (key.startsWith('job:') && ((value.accountId ?? 'analytics') !== owner || value.kind === 'model-check')) return false;
    const type = key.split(':')[0];
    if (recordType(key)) return true;
    if (families.has(type) || ['modelMemory','selectedAdapter'].includes(type))
      throw Error('This workspace contains an unsupported ' + type + ' record ID.');
    return false;
  }));
}

function assertObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid workspace record.');
}
function assertId(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw Error('Invalid workspace record ID.');
  return value;
}
function adapterRun(value, file, importing) {
  const relative = importing ? value : typeof value === 'string' ? path.relative(process.cwd(), path.resolve(value)) : '';
  const parts = typeof relative === 'string' ? relative.split('/') : [];
  if (parts.length !== (file ? 5 : 4) || parts[0] !== '.local-lab' || parts[1] !== 'finetune' ||
      parts[3] !== 'adapter' || (file && parts[4] !== weight)) throw Error('Unrecognized tuned adapter location.');
  if (!validTrainingRunId(parts[2])) throw Error('Invalid tuned adapter run ID.');
  return parts[2];
}
export function filePath(key, map = identity) {
  const [kind, id, turn, ...extra] = key.split(':');
  const adapter = kind === 'weight' || kind === 'config';
  if (adapter && !validTrainingRunId(id)) throw Error('Invalid tuned adapter run ID.');
  const mapped = adapter ? map(id) : assertId(map(assertId(id)));
  if (adapter && !validTrainingRunId(mapped)) throw Error('Invalid destination adapter ID.');
  if (extra.length || (kind === 'picture') !== Boolean(turn)) throw Error('Invalid archive file reference.');
  switch (kind) {
    case 'csv': return path.join('.local-lab/data', mapped + '.csv');
    case 'original': return path.join('.local-lab/documents', mapped);
    case 'text': return path.join('.local-lab/documents', mapped + '.txt');
    case 'picture': return path.join('.local-lab/image-generation/pictures', mapped, assertId(map(assertId(turn))) + '.png');
    case 'weight': case 'config':
      return path.join('.local-lab/finetune', mapped, 'adapter', kind === 'weight' ? weight : config);
    default: throw Error('Unsupported archive file type.');
  }
}

const localFields = new Set(['accountId','ownerId','executor','attempt','receivedMessageId','completionReceivedId',
  'relayMessageId','cookie','cookies','headers','authorization','session','sessionId','baselineAdapter','manifest','receipt','loadedModelPath','loadedAdapterPath','scheduleConsent']);
const credential = /password|passphrase|credential|secret|verifier|authorizationHeader|^(?:salt|token|.*(?:api_?key|access_?token|refresh_?token|session_?token|workspace_?key))$/i;
const terminal = new Set(['ready','failed','cancelled','interrupted','complete','completed']);

// About you and model memory (lib/memory.mjs). Items are checked like new
// ones. Model-only notes require the corresponding named-model identity.
// The Undo list of forgotten notes never leaves this Mac.
function memoryRecord(value, map, importing) {
  const items = value.items ?? [];
  if (!Array.isArray(items) || items.length > 200) throw Error('Invalid saved memory.');
  if (importing && items.some(item => item?.scope === 'model')) throw unsupportedNamedArchive();
  const restored = items.map(item => {
    assertObject(item);
    const text = typeof item.text === 'string' ? item.text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim() : '';
    if (!text || text.length > 300 || !['global', 'model'].includes(item.scope) ||
        !Number.isFinite(item.createdAt) || !Number.isFinite(item.updatedAt ?? item.createdAt)) throw Error('Invalid saved memory.');
    let source = 'user';
    if (item.source !== 'user') {
      assertObject(item.source);
      source = { chatId: map(assertId(item.source.chatId)), turnId: map(assertId(item.source.turnId)) };
    }
    const scope = item.scope === 'global' ? { scope: 'global' } : { scope: 'model', modelId: assertId(item.modelId) };
    return { id: map(assertId(item.id)), text, source, createdAt: item.createdAt, updatedAt: item.updatedAt ?? item.createdAt, ...scope };
  });
  return { items: restored };
}

// Older chats kept in memory (lib/memory-archive.mjs): summaries and kept
// exchanges travel with the workspace. Chat and reply ids are remapped; the
// model a chat used and the edit permission stay on the source device, so a
// kept edit teaches here only after it is allowed here again.
function archiveRecord(value, map, importing, input) {
  const chats = value.chats ?? [], examples = value.examples ?? [];
  if (!Array.isArray(chats) || !Array.isArray(examples) || chats.length > 2000 || examples.length > 2000) throw Error('Invalid older chats.');
  const text = (item, size) => typeof item === 'string' ? item.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, size) : '';
  const known = new Set();
  const shadowed = new Set(chats.filter(chat => input['task:' + chat?.chatId]).map(chat => chat.chatId));
  const restoredChats = chats.filter(chat => !shadowed.has(chat?.chatId)).map(chat => {
    assertObject(chat);
    known.add(assertId(chat.chatId));
    const verified = chat.schemaVersion === 3;
    return { chatId: map(chat.chatId), schemaVersion: 3, ...(importing || chat.imported ? { imported: true } : {}), title: verified ? text(chat.title, 120) || 'Chat' : 'Older chat', recipeKind: text(chat.recipeKind, 20) || 'general', modelId: null,
      model: { id: text(chat.model?.id, 200) || null, runtime: text(chat.model?.runtime, 20) || null },
      firstAt: Number.isFinite(chat.firstAt) ? chat.firstAt : 0, lastAt: Number.isFinite(chat.lastAt) ? chat.lastAt : 0,
      turnCount: Number.isInteger(chat.turnCount) ? chat.turnCount : 0, archivedAt: Number.isFinite(chat.archivedAt) ? chat.archivedAt : 0,
      asked: (verified && Array.isArray(chat.asked) ? chat.asked : []).slice(0, 12).map(item => text(item, 160)).filter(Boolean),
      summaries: (verified && Array.isArray(chat.summaries) ? chat.summaries : []).slice(0, 6).map(item => text(item, 600)).filter(Boolean) };
  });
  const verifiedChats = new Set(chats.filter(chat => chat?.schemaVersion === 3).map(chat => chat.chatId));
  const restoredExamples = examples.filter(example => !shadowed.has(example?.chatId)).flatMap(example => {
    assertObject(example);
    if (!known.has(assertId(example.chatId)) || typeof example.id !== 'string' || !/^[0-9a-f]{32}$/.test(example.id) ||
        !['edited', 'good', 'corrected', 'pinned'].includes(example.source) || typeof example.request !== 'string' || typeof example.response !== 'string' ||
        !example.request.trim() || !example.response.trim() || example.request.length > 2000 || example.response.length > 3000) throw Error('Invalid older chats.');
    if (!verifiedChats.has(example.chatId)) return [];
    const chatId = map(example.chatId);
    const id = importing ? createHash('sha256').update(chatId + ':' + example.id).digest('hex').slice(0, 32) : example.id;
    return { id, request: example.request, response: example.response, source: example.source, chatId,
      ...(example.editDerived === true || example.source === 'edited' ? { editDerived: true } : {}),
      turnId: uuid.test(String(example.turnId)) ? map(example.turnId) : null, at: Number.isFinite(example.at) ? example.at : 0 };
  });
  return { chats: restoredChats, examples: restoredExamples, lastPassAt: 0 };
}

// IDs in user text and hashes describing the actual weights stay byte-for-byte unchanged.
export function workspaceRecords(input, { map = identity, importing = false, owner, withoutAdapters = false } = {}) {
  assertObject(input);
  const output = {}, assets = new Map(), bindings = new Map(), runs = new Set(), modelKeys = new Set();
  const entries = Object.entries(input);
  if (entries.length > 20000) throw Error('Too many workspace records.');
  function need(key, required = true, hash, size) {
    filePath(key);
    const prior = assets.get(key);
    if ((prior?.hash && hash && prior.hash !== hash) || (prior?.size != null && size != null && prior.size !== size))
      throw Error('Conflicting file identities in workspace records.');
    assets.set(key, { required: required || Boolean(prior?.required), hash: hash ?? prior?.hash, size: size ?? prior?.size });
  }
  function adapter(run, required, files = {}) {
    if (withoutAdapters) throw Error('This partial archive contains excluded adapter state.');
    runs.add(run);
    modelKeys.add('mlx:qwen3-4b-mlx');
    for (const [kind, name] of [['weight', weight], ['config', config]]) {
      const expected = files[name];
      need(kind + ':' + run, required, expected?.sha256, expected?.size);
    }
  }
  function readBinding(binding, depth) {
    const { fingerprint: recorded, ...original } = binding;
    if (fingerprint(original) !== recorded) throw Error('Saved model binding failed its integrity check.');
    const { base, harness } = binding;
    assertObject(base);
    const { fingerprint: recordedBase, ...baseValue } = base;
    if (Object.keys(baseValue).some(key => !['repository','revision','path','files'].includes(key)) ||
        fingerprint(baseValue) !== recordedBase || base.repository !== trainingModel.repository ||
        base.revision !== trainingModel.revision || base.path !== trainingModel.path)
      throw Error('The saved adapter requires a different MLX base or revision.');
    if (Object.keys(base.files ?? {}).length !== Object.keys(trainingModel.files).length ||
        !Object.entries(trainingModel.files).every(([name, pin]) => {
          const file = base.files[name];
          return file?.size === pin.size && Object.keys(file).every(key => ['size','sha256'].includes(key)) &&
            digest.test(file.sha256) && (!pin.sha256 || file.sha256 === pin.sha256);
        })) throw Error('The saved MLX base has an incompatible file identity.');
    assertObject(harness);
    let boundAdapter = null;
    if (binding.adapter !== null) {
      const files = binding.adapter?.files;
      if (Object.keys(files ?? {}).length !== 2 || ![weight,config].every(name =>
        digest.test(files[name]?.sha256) && Number.isSafeInteger(files[name].size) && files[name].size > 0 &&
        Object.keys(files[name]).every(key => ['size','sha256','blob'].includes(key)) &&
        (files[name].blob === undefined || /^[0-9a-f]{40}$/.test(files[name].blob))))
        throw Error('Invalid tuned adapter file identities.');
      const run = adapterRun(binding.adapter.path, false, importing);
      adapter(run, true, files);
      boundAdapter = { path: path.dirname(filePath('weight:' + run, map)), files };
    }
    modelKeys.add('mlx:qwen3-4b-mlx');
    const rebound = { base, adapter: boundAdapter, harness: visit(harness, '', depth + 1) };
    const next = fingerprint(rebound);
    bindings.set(recorded, next);
    return { ...rebound, fingerprint: next };
  }
  function visit(value, field, depth) {
    if (depth > 96) throw Error('Workspace records are nested too deeply.');
    if (value === null) return value;
    if (Array.isArray(value)) return value.map(item => visit(item, field, depth + 1));
    if (typeof value === 'object') {
      if (field === 'binding') return readBinding(value, depth);
      if (field === 'model') {
        if ((value.id === trainingModel.repository || value.repository === trainingModel.repository) &&
            (!value.revision || value.revision === trainingModel.revision)) modelKeys.add('mlx:qwen3-4b-mlx');
        if (value.runtime === 'stable-diffusion.cpp') modelKeys.add('image:sd15-fp16');
        const digestKey = typeof value.digest === 'string' && 'ollama:' + value.digest.replace(/^sha256:/, '');
        if (sharedModels.has(digestKey)) modelKeys.add(digestKey);
      }
      const result = {};
      for (const [key, item] of Object.entries(value)) {
        if (['__proto__','constructor','prototype'].includes(key)) throw Error('Invalid workspace field.');
        if (!localFields.has(key) && !credential.test(key)) result[key] = visit(item, key, depth + 1);
      }
      return result;
    }
    if (field === 'adapterPath') {
      const run = adapterRun(value, true, importing);
      adapter(run, true);
      return filePath('weight:' + run, map);
    }
    if (field === 'jobId' && validTrainingRunId(value) && (input['trainingRun:' + value] || input['fineTune:' + value])) return map(value);
    if (typeof value === 'string' && /^(?:id|.*Id|parent|parentImage|sourceTurn|turnIds)$/.test(field) && uuid.test(value))
      return map(value);
    return value;
  }
  for (const [key, value] of entries) {
    const type = recordType(key), id = key.split(':')[1];
    if (!type) throw Error('Unsupported workspace record type.');
    assertObject(value);
    if (['task','job','document','dataset','tool','trainingRun','trendTool'].includes(type) && value.id !== id)
      throw Error('Workspace record ID mismatch.');
    if (type === 'task') {
      if(value.personalProfile)throw Error('Personal profile chats cannot be transferred in this private milestone.');
      if (value.datasetId && !input['dataset:' + assertId(value.datasetId)]) throw Error('A task’s attached CSV is missing.');
      if (value.documentId && !input['document:' + assertId(value.documentId)]) throw Error('A task’s attached document is missing.');
      if (value.sourceSHA256 && value.datasetId) need('csv:' + value.datasetId, true, value.sourceSHA256);
      if (value.kind === 'conversation') {
        if (value.modelId || value.formerModel) throw unsupportedNamedArchive();
        if (!Array.isArray(value.turns) || !value.model?.id) throw Error('Invalid conversation record.');
        if (['useModelMemory','personalChat','attachmentHistory'].some(key => key in value && typeof value[key] !== 'boolean'))
          throw Error('Invalid conversation privacy settings.');
        if (value.prepared?.binding?.adapter && (value.model.runtime !== 'mlx' ||
            value.model.id !== trainingModel.repository || value.model.revision !== trainingModel.revision))
          throw Error('The tuned chat and its saved base model identity differ.');
        for (const turn of value.turns) {
          assertId(turn.id);
          if ('sharedMemory' in turn && typeof turn.sharedMemory !== 'boolean') throw Error('Invalid saved turn memory provenance.');
          if ('privateTurn' in turn && typeof turn.privateTurn !== 'boolean') throw Error('Invalid saved turn privacy setting.');
          if (turn.attachment && !input['document:' + assertId(turn.attachment.id)])
            throw Error('A chat’s attached document is missing.');
          if (value.recipeKind === 'image' && turn.answer?.kind === 'image') {
            if (!digest.test(turn.answer.sha256)) throw Error('A saved picture needs its file digest.');
            need('picture:' + id + ':' + turn.id, true, turn.answer.sha256);
          }
        }
      }
    }
    if (type === 'job' && !terminal.has(value.status)) throw Error('Finish or cancel running jobs before saving this workspace.');
    if (type === 'dataset') need('csv:' + id, true, undefined, value.bytes);
    if (type === 'document') {
      need('original:' + id, true, undefined, value.bytes);
      need('text:' + id);
    }
    // Older training jobs predate trainingRun records. Baseline-only runs may have no files.
    if (withoutAdapters && ['trainingRun','fineTune','selectedAdapter'].includes(type))
      throw Error('This partial archive contains excluded adapter state.');
    if (!withoutAdapters && (type === 'trainingRun' || (type === 'job' && (['finetune','tool-build'].includes(value.kind) ||
        (value.kind === 'conversation-turn' && (value.payload?.mode === 'tune' ||
          input['task:' + value.taskId]?.datasetId)))))) adapter(id, false);
    if (type === 'fineTune' && value.adapterPath) {
      if (adapterRun(value.adapterPath, true, importing) !== id) throw Error('Tuning run and adapter identity differ.');
      adapter(id, true, { [weight]: { sha256: value.adapterSHA256, size: value.adapterBytes } });
    }
    if (type === 'modelMemory' && (typeof value.enabled !== 'boolean' || typeof value.notes !== 'string' ||
        (value.includeEarlierChats !== undefined && typeof value.includeEarlierChats !== 'boolean'))) throw Error('Invalid model memory settings.');
    if (type === 'memory') {
      output.memory = memoryRecord(value, map, importing);
      continue;
    }
    if (type === 'memoryArchive') {
      output.memoryArchive = archiveRecord(value, map, importing, input);
      continue;
    }
    const record = visit(value, '', 0);
    if (type === 'job') {
      if (owner) record.accountId = owner;
      if (record.payload) record.payload.allowSetup = false;
      if (value.payload?.modelId) {
        const model = catalog.find(model => model.id === value.payload.modelId);
        if (model) modelKeys.add('ollama:' + model.digest);
      }
    }
    if (importing && type === 'task' && value.kind === 'conversation') {
      // A restored reply did not run here, even when the original is still present.
      for (const turn of record.turns) delete turn.usage;
      if (record.model.runtime === 'none') delete record.reviewRestoredModel;
      else record.reviewRestoredModel = true;
    }
    if (['fineTune','trainingRun'].includes(type) && record.id === id) record.id = map(id);
    output[families.has(type) ? type + ':' + map(id) : key] = record;
  }
  function updateFingerprints(value) {
    if (!value || typeof value !== 'object') return;
    if (bindings.has(value.bindingFingerprint)) value.bindingFingerprint = bindings.get(value.bindingFingerprint);
    for (const child of Object.values(value)) updateFingerprints(child);
  }
  updateFingerprints(output);
  return { records: output, assets, runs, modelKeys };
}

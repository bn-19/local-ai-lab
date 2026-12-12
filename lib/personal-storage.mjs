import { processGroupExists } from './process-groups.mjs';
import { createHash } from "node:crypto";
import {
  lstat,
  readdir,
  readFile,
  readlink,
  realpath,
  rmdir,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { catalog } from "./model-catalog.mjs";

const REF_PREFIX = "storageRef:";
const digest = (value) =>
  createHash("sha256").update(String(value)).digest("hex");
const cleanDigest = (value) =>
  typeof value === "string"
    ? value.replace(/^sha256[:-]/, "").toLowerCase()
    : "";
const isDigest = (value) => /^[a-f0-9]{64}$/.test(value);
const activeStatus = (value) => ["queued", "running"].includes(value?.status);

function contained(root, target) {
  return target === root || target.startsWith(root + path.sep);
}
function adapterDescriptor(value, root) {
  if (typeof value !== "string" || !value) return null;
  const base = path.join(root, "finetune"),
    target = path.resolve(value),
    relative = path.relative(base, target);
  if (relative.startsWith("..") || path.isAbsolute(relative) || !relative)
    return null;
  const run = relative.split(path.sep)[0];
  if (!run || run === "model.json") return null;
  return {
    artifactId: "adapter:" + digest(run).slice(0, 32),
    kind: "adapter",
    name: "Tuned adapter",
    path: path.join(base, run),
    relativePath: path.join("finetune", run),
  };
}
export function validTrainingRunId(id) {
  return typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) &&
    !id.includes("..") && id !== "model.json";
}
function trainingRunDescriptor(id, root) {
  if (!validTrainingRunId(id)) return null;
  return adapterDescriptor(path.join(root, "finetune", id, "adapter"), root);
}
function trainingJob(value) {
  return (
    value?.kind === "finetune" || value?.kind === "profile-adapt" || value?.kind === "model-improve" ||
    value?.kind === "tool-build" ||
    (value?.kind === "conversation-turn" && value.payload?.mode === "tune")
  );
}
// The smaller MLX tuning base (Qwen3 1.7B) is a separate shared base, used by
// chats on Macs whose memory can't fit tuning the 4B (lib/tuning-tiers.mjs).
const SMALL_MLX = "mlx:qwen3-1.7b-mlx";
const MLX_BASES = new Set(["mlx:qwen3-4b-mlx", SMALL_MLX]);
function baseDescriptor(kind) {
  if (kind === "mlx-small")
    return {
      artifactId: SMALL_MLX,
      kind: "base-model",
      name: "Small MLX text base model",
      relativePath: path.join("models", "qwen3-1.7b-mlx"),
    };
  if (kind === "mlx")
    return {
      artifactId: "mlx:qwen3-4b-mlx",
      kind: "base-model",
      name: "MLX text base model",
      relativePath: path.join("models", "qwen3-4b-mlx"),
    };
  if (kind === "image")
    return {
      artifactId: "image:sd15-fp16",
      kind: "base-model",
      name: "Image base model",
      relativePath: path.join("image-generation", "sd15-fp16.safetensors"),
    };
  return {
    artifactId: "runtime:sd15-3b0426f",
    kind: "runtime",
    name: "Image generation runtime",
    relativePath: path.join("image-generation", "runtime-3b0426f"),
  };
}
function addModel(found, model) {
  if (!model || typeof model !== "object") return;
  if (model.runtime === "ollama" && isDigest(cleanDigest(model.digest))) {
    const d = cleanDigest(model.digest);
    found.set("ollama:" + d, {
      artifactId: "ollama:" + d,
      kind: "base-model",
      name: "Ollama text base model",
      digest: d,
      modelId: typeof model.id === "string" ? model.id : null,
    });
  }
  if (
    model.repository === "Qwen/Qwen3-1.7B-MLX-4bit" ||
    (model.runtime === "mlx" && model.id === "Qwen/Qwen3-1.7B-MLX-4bit")
  ) {
    const item = baseDescriptor("mlx-small");
    found.set(item.artifactId, item);
  } else if (
    model.runtime === "mlx" ||
    model.repository === "mlx-community/Qwen3-4B-4bit"
  ) {
    const item = baseDescriptor("mlx");
    found.set(item.artifactId, item);
  }
  if (
    model.runtime === "stable-diffusion.cpp" ||
    model.id === "Stable Diffusion 1.5"
  ) {
    for (const type of ["image", "image-runtime"]) {
      const item = baseDescriptor(type);
      found.set(item.artifactId, item);
    }
  }
}
function addBinding(found, binding, root) {
  if (!binding || typeof binding !== "object") return;
  addModel(found, binding.base);
  const item = adapterDescriptor(binding.adapter?.path, root);
  if (item) found.set(item.artifactId, item);
}
function recordReferences(key, value, root, records = {}) {
  const found = new Map();
  if (!value || typeof value !== "object") return found;
  if (key.startsWith("profile:")) {
    addBinding(found,value.binding,root);
    for(const version of value.versions||[])addBinding(found,version.binding,root);
  } else if (key.startsWith("improvement:")) {
    // Kept versions of a model's background improvement (redesign phase 6).
    for (const version of Array.isArray(value.versions) ? value.versions : []) addBinding(found, version?.binding, root);
  } else if (key.startsWith("task:")) {
    addModel(found, value.model);
    addBinding(found, value.binding, root);
    addBinding(found, value.prepared?.binding, root);
    addBinding(found, value.toolResult?.binding, root);
  } else if (key.startsWith("tool:")) {
    addModel(found, value.model);
    addBinding(found, value.binding, root);
  } else if (key.startsWith("fineTune:")) {
    addModel(found, value.model);
    const item = adapterDescriptor(value.adapterPath, root);
    if (item) found.set(item.artifactId, item);
  } else if (
    key.startsWith("selectedAdapter:") &&
    typeof value.jobId === "string"
  )
    return recordReferences(
      "fineTune:" + value.jobId,
      records["fineTune:" + value.jobId],
      root,
      records,
    );
  else if (
    key.startsWith("trainingRun:") &&
    value.kind === "adapter-run" &&
    value.id === key.slice("trainingRun:".length)
  ) {
    const item = trainingRunDescriptor(value.id, root);
    if (item) found.set(item.artifactId, item);
  } else if (key.startsWith("job:")) {
    if (value.kind === "chat-setup") addModel(found, {runtime:"mlx"});
    if (typeof value.payload?.modelId === "string") {
      const selected = catalog.find(
        (model) => model.id === value.payload.modelId,
      );
      if (selected)
        addModel(found, {
          runtime: "ollama",
          id: selected.id,
          digest: selected.digest,
        });
    }
    if (trainingJob(value)) {
      const item = trainingRunDescriptor(value.id, root);
      if (item) found.set(item.artifactId, item);
    }
  }
  return found;
}
function jobReferences(job, records, root) {
  const found = new Map(),
    selected =
      typeof job?.payload?.modelId === "string"
        ? catalog.find((model) => model.id === job.payload.modelId)
        : null;
  if (selected)
    addModel(found, {
      runtime: "ollama",
      id: selected.id,
      digest: selected.digest,
    });
  if (job?.kind === "model-check") {
    for (const model of catalog)
      addModel(found, {
        runtime: "ollama",
        id: model.id,
        digest: model.digest,
      });
    const mlx = baseDescriptor("mlx");
    found.set(mlx.artifactId, mlx);
  }
  const saved = records["job:" + job?.id],
    taskId = job?.taskId ?? saved?.taskId;
  for (const [id, item] of recordReferences(
    "job:" + job?.id,
    job,
    root,
    records,
  ))
    found.set(id, item);
  for (const [key, value] of [
    ["task:" + taskId, records["task:" + taskId]],
    [
      "tool:" + job?.payload?.reuseToolId,
      records["tool:" + job?.payload?.reuseToolId],
    ],
    ["tool:" + job?.payload?.toolId, records["tool:" + job?.payload?.toolId]],
  ])
    for (const [id, item] of recordReferences(key, value, root, records))
      found.set(id, item);
  const modelKind = [
    "text",
    "document",
    "plan",
    "conversation-turn",
    "draft-examples",
    "tool-build",
    "trend-plan",
    "finetune",
    "vision",
    "agentloop",
    "evalcase",
    "optimize",
    "image",
    "model-check",
  ].includes(job?.kind);
  return {
    found,
    unknownModel:
      Boolean(job?.payload?.modelId && !selected) ||
      Boolean(job?.payload?.reuseToolId && !found.size) ||
      (modelKind && !found.size),
  };
}

function validOwner(ownerId) {
  if (typeof ownerId !== "string" || !ownerId.trim() || ownerId.length > 160)
    throw Error("A valid storage owner is required");
  return ownerId;
}
function projectRecords(project) {
  return project?.records &&
    typeof project.records === "object" &&
    !Array.isArray(project.records)
    ? project.records
    : {};
}
function explicitReferences(project) {
  const refs = new Map();
  for (const [key, value] of Object.entries(projectRecords(project)))
    if (
      key.startsWith(REF_PREFIX) &&
      value?.artifactId === key.slice(REF_PREFIX.length) &&
      value.ownerId === project.ownerId &&
      typeof value.active === "boolean"
    )
      refs.set(value.artifactId, value);
  return refs;
}
function derivedReferences(project, root, onlyKeys) {
  const records = projectRecords(project),
    found = new Map();
  for (const [key, value] of Object.entries(records)) {
    if (key.startsWith(REF_PREFIX) || (onlyKeys && !onlyKeys.has(key)))
      continue;
    if (
      key.startsWith("job:") &&
      (value?.accountId ?? "analytics") !== project.ownerId
    )
      continue;
    for (const [id, item] of recordReferences(key, value, root, records)) {
      const current = found.get(id) ?? { ...item, sources: [] };
      current.sources.push(key);
      found.set(id, current);
    }
  }
  return found;
}

export function storageReferenceUpdates({
  ownerId,
  records,
  sourceKeys,
  reactivate = false,
  root = path.resolve(".local-lab"),
  now = Date.now(),
}) {
  validOwner(ownerId);
  if (!records || typeof records !== "object" || Array.isArray(records))
    throw Error("Storage records are required");
  const selected = sourceKeys === undefined ? null : new Set(sourceKeys);
  if (
    selected &&
    [...selected].some(
      (key) => typeof key !== "string" || !Object.hasOwn(records, key),
    )
  )
    throw Error("Storage reference source is unavailable");
  const project = { ownerId, records },
    existing = explicitReferences(project),
    derived = derivedReferences(project, path.resolve(root), selected),
    updates = {};
  for (const [artifactId, item] of derived) {
    const prior = existing.get(artifactId);
    const sources = [
      ...new Set([...(prior?.sources ?? []), ...item.sources]),
    ].sort();
    if (
      (prior?.active &&
        JSON.stringify(sources) ===
          JSON.stringify([...(prior.sources ?? [])].sort())) ||
      (prior?.active === false && !reactivate)
    )
      continue;
    updates[REF_PREFIX + artifactId] = {
      version: 1,
      artifactId,
      ownerId,
      active: true,
      sources,
      updatedAt: now,
    };
  }
  return updates;
}

/**
 * The storage artifacts one record refers to (adapters, base models, training
 * runs), as {artifactId, kind, name} descriptors. Paths outside the account
 * storage root are never returned. Used by model records (redesign phase 3).
 */
export function recordArtifacts(key, value, records = {}, root = path.resolve(".local-lab")) {
  return [...recordReferences(key, value, path.resolve(root), records).values()].map(
    ({ artifactId, kind, name }) => ({ artifactId, kind, name }),
  );
}

export function hasReleasedWeights(records, task) {
  if (
    !records ||
    typeof records !== "object" ||
    Array.isArray(records) ||
    !task ||
    typeof task !== "object"
  )
    return false;
  const found = recordReferences(
    "task:" + (task.id ?? ""),
    task,
    path.resolve(".local-lab"),
    records,
  );
  return [...found.keys()].some(
    (artifactId) => records[REF_PREFIX + artifactId]?.active === false,
  );
}

async function regularFiles(root) {
  const files = new Map();
  async function visit(target) {
    let info;
    try {
      info = await lstat(target);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    if (info.isSymbolicLink()) return;
    if (info.isFile()) {
      files.set(target, info.size);
      return;
    }
    if (!info.isDirectory()) return;
    for (const name of await readdir(target))
      await visit(path.join(target, name));
  }
  await visit(root);
  return files;
}
async function unsafeEntries(root) {
  const found = [];
  async function visit(target) {
    let info;
    try {
      info = await lstat(target);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
      found.push({ path: target, info });
      return;
    }
    if (info.isFile()) return;
    for (const name of await readdir(target))
      await visit(path.join(target, name));
  }
  await visit(root);
  return found;
}
async function readSmallJSON(file) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 5 * 1024 * 1024)
      return null;
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (
      ["ENOENT", "EISDIR"].includes(error.code) ||
      error instanceof SyntaxError
    )
      return null;
    throw error;
  }
}
const nestedManifestType =
  "application/vnd.docker.distribution.manifest.v2+json";
async function scanManifests(root) {
  const manifestRoots = [
      path.join(root, "models", "manifests"),
      path.join(root, "models", "manifests-v2"),
    ],
    blobRoot = path.join(root, "models", "blobs"),
    metadataRoot = path.join(root, "models", "metadata"),
    artifacts = new Map(),
    metadata = new Map();
  let unknownReferences = false;
  let blobRootReal;
  try {
    blobRootReal = await realpath(blobRoot);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    blobRootReal = blobRoot;
  }
  const safeAliases = new Set();
  for (const entry of await unsafeEntries(path.join(root, "models"))) {
    const underV2 = contained(manifestRoots[1], entry.path);
    if (!entry.info.isSymbolicLink() || !underV2) {
      unknownReferences = true;
      continue;
    }
    let target;
    try {
      target = await realpath(entry.path);
    } catch {
      unknownReferences = true;
      continue;
    }
    const match = path.basename(target).match(/^sha256[:-]([a-f0-9]{64})$/);
    if (!match || !contained(blobRootReal, target)) {
      unknownReferences = true;
      continue;
    }
    let raw;
    try {
      const info = await lstat(target);
      if (!info.isFile() || info.size > 5 * 1024 * 1024) throw Error();
      raw = await readFile(target);
    } catch {
      unknownReferences = true;
      continue;
    }
    if (createHash("sha256").update(raw).digest("hex") !== match[1]) {
      unknownReferences = true;
      continue;
    }
    safeAliases.add(entry.path);
  }
  for (const [file, size] of await regularFiles(metadataRoot)) {
    const match = path.basename(file).match(/^sha256-([a-f0-9]{64})\.json$/),
      value = await readSmallJSON(file),
      keys =
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.keys(value)
          : [];
    if (
      !match ||
      !value ||
      keys.some((key) => !["ollama_version", "kv", "omitted"].includes(key))
    ) {
      unknownReferences = true;
      continue;
    }
    metadata.set(match[1], {
      path: file,
      size,
      role: "metadata",
      blobDigest: match[1],
    });
  }
  async function storedBlob(value) {
    for (const name of ["sha256-" + value, "sha256:" + value]) {
      const candidate = path.join(blobRoot, name);
      try {
        const info = await lstat(candidate);
        if (info.isFile() && !info.isSymbolicLink())
          return {
            path: candidate,
            size: info.size,
            digest: value,
            role: "blob",
          };
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    return null;
  }
  function entries(value) {
    if (!value || typeof value !== "object" || !Array.isArray(value.layers))
      return null;
    const all = [value.config, ...value.layers];
    if (!all.some((entry) => isDigest(cleanDigest(entry?.digest)))) return null;
    if (
      all.some(
        (entry) =>
          entry &&
          (!isDigest(cleanDigest(entry.digest)) ||
            typeof entry.mediaType !== "string"),
      )
    )
      unknownReferences = true;
    return all.filter((entry) => isDigest(cleanDigest(entry?.digest)));
  }
  async function expand(value, files, seen = new Set(), depth = 0) {
    const listed = entries(value);
    if (!listed || depth > 8) {
      unknownReferences = true;
      return false;
    }
    for (const entry of listed) {
      const valueDigest = cleanDigest(entry.digest),
        blob = await storedBlob(valueDigest);
      if (!blob) continue;
      files.set(blob.path, blob);
      if (metadata.has(valueDigest))
        files.set(metadata.get(valueDigest).path, metadata.get(valueDigest));
      if (entry.size !== undefined && entry.size !== blob.size)
        unknownReferences = true;
      if (entry.mediaType !== nestedManifestType) continue;
      if (seen.has(valueDigest) || blob.size > 5 * 1024 * 1024) {
        unknownReferences = true;
        return false;
      }
      seen.add(valueDigest);
      const raw = await readFile(blob.path);
      if (createHash("sha256").update(raw).digest("hex") !== valueDigest) {
        unknownReferences = true;
        return false;
      }
      let nested;
      try {
        nested = JSON.parse(raw);
      } catch {
        unknownReferences = true;
        return false;
      }
      if (!(await expand(nested, files, seen, depth + 1))) return false;
    }
    return true;
  }
  const manifestFiles = new Map();
  for (const directory of manifestRoots)
    for (const entry of await regularFiles(directory))
      manifestFiles.set(...entry);
  for (const alias of safeAliases)
    manifestFiles.set(alias, (await lstat(alias)).size);
  for (const [file, size] of manifestFiles) {
    const raw = await readFile(file);
    let manifest;
    if (safeAliases.has(file))
      try {
        manifest = JSON.parse(raw);
      } catch {}
    else manifest = await readSmallJSON(file);
    if (!manifest) {
      unknownReferences = true;
      continue;
    }
    const listed = entries(manifest);
    if (!listed) {
      unknownReferences = true;
      continue;
    }
    const nestedLayers = manifest.layers.filter(
        (entry) =>
          entry?.mediaType === nestedManifestType &&
          isDigest(cleanDigest(entry.digest)),
      ),
      last = manifest.layers.at(-1),
      nestedIdentity =
        nestedLayers.length === 1 && last === nestedLayers[0]
          ? cleanDigest(last.digest)
          : null;
    if (nestedLayers.length && !nestedIdentity) {
      unknownReferences = true;
      continue;
    }
    const files = new Map(),
      manifestFile = { path: file, size, role: "manifest" };
    files.set(file, manifestFile);
    if (!(await expand(manifest, files))) continue;
    if (
      nestedIdentity &&
      !files.has((await storedBlob(nestedIdentity))?.path)
    ) {
      unknownReferences = true;
      continue;
    }
    const identity =
        nestedIdentity ?? createHash("sha256").update(raw).digest("hex"),
      id = "ollama:" + identity,
      prior = artifacts.get(id),
      blobFiles = [...files.values()].filter((item) => item.path !== file);
    if (prior) {
      const files = new Map(prior.files.map((item) => [item.path, item]));
      for (const item of [manifestFile, ...blobFiles])
        files.set(item.path, item);
      prior.files = [...files.values()];
      prior.manifestPaths.push(file);
    } else
      artifacts.set(id, {
        artifactId: id,
        kind: "base-model",
        name: "Ollama text base model",
        digest: identity,
        path: file,
        relativePath: path.relative(root, file),
        manifestPaths: [file],
        files: [manifestFile, ...blobFiles],
      });
  }
  const knownPrefixes = [
    blobRoot,
    metadataRoot,
    ...manifestRoots,
    path.join(root, "models", "qwen3-4b-mlx"),
    path.join(root, "models", "qwen3-1.7b-mlx"),
  ];
  for (const file of (await regularFiles(path.join(root, "models"))).keys())
    if (!knownPrefixes.some((prefix) => contained(prefix, file))) {
      unknownReferences = true;
      break;
    }
  artifacts.unknownReferences = unknownReferences;
  return artifacts;
}
async function fileArtifact(root, item) {
  const target = path.join(root, item.relativePath),
    files = await regularFiles(target);
  const listed = [...files].map(([file, size]) => ({ path: file, size }));
  if (item.kind !== "adapter") return { ...item, path: target, files: listed };
  const adapterRoot = path.join(target, "adapter"),
    weightBytes = listed
      .filter(
        (file) =>
          contained(adapterRoot, file.path) &&
          /adapter.*\.safetensors$/i.test(path.basename(file.path)),
      )
      .reduce((sum, file) => sum + file.size, 0),
    adapterBytes = listed
      .filter((file) => contained(adapterRoot, file.path))
      .reduce((sum, file) => sum + file.size, 0);
  return {
    ...item,
    path: target,
    files: listed,
    weightBytes,
    adapterBytes,
    runBytes: uniqueBytes(listed) - adapterBytes,
  };
}
async function scanArtifacts(root, references) {
  const artifacts = await scanManifests(root);
  for (const kind of ["mlx", "mlx-small", "image", "image-runtime"]) {
    const item = baseDescriptor(kind);
    artifacts.set(item.artifactId, await fileArtifact(root, item));
  }
  const runs = path.join(root, "finetune");
  try {
    for (const entry of await readdir(runs, { withFileTypes: true }))
      if (entry.isDirectory()) {
        const item = adapterDescriptor(
          path.join(runs, entry.name, "adapter"),
          root,
        );
        if (item)
          artifacts.set(item.artifactId, await fileArtifact(root, item));
      }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  for (const item of references.values())
    if (!artifacts.has(item.artifactId))
      artifacts.set(
        item.artifactId,
        item.relativePath
          ? await fileArtifact(root, item)
          : { ...item, files: [] },
      );
  return artifacts;
}
function effectiveReferences(projects, root) {
  const owners = new Map(),
    descriptors = new Map(),
    sources = new Map();
  for (const project of projects) {
    validOwner(project.ownerId);
    const explicit = explicitReferences(project),
      derived = derivedReferences(project, root);
    for (const [id, item] of derived) descriptors.set(id, item);
    for (const [id, item] of explicit)
      if (item.active) {
        if (!owners.has(id)) owners.set(id, new Set());
        owners.get(id).add(project.ownerId);
        sources.set(project.ownerId + "\0" + id, new Set(item.sources ?? []));
      }
    for (const [id, item] of derived)
      if (!explicit.has(id)) {
        if (!owners.has(id)) owners.set(id, new Set());
        owners.get(id).add(project.ownerId);
        sources.set(project.ownerId + "\0" + id, new Set(item.sources));
      }
  }
  // An adapter keeps the 4B and, once anything uses it, the small base:
  // the adapter record doesn't say which base it was trained on.
  const mlx = "mlx:qwen3-4b-mlx", small = descriptors.has(SMALL_MLX);
  for (const [id, artifactOwners] of [...owners])
    if (id.startsWith("adapter:")) {
      for (const base of small ? [mlx, SMALL_MLX] : [mlx]) {
        if (!owners.has(base)) owners.set(base, new Set());
        for (const owner of artifactOwners) owners.get(base).add(owner);
      }
      if (!descriptors.has(mlx)) {
        const item = baseDescriptor("mlx");
        descriptors.set(mlx, item);
      }
    }
  return { owners, descriptors, sources };
}
function liveDependencies(projects, root, device) {
  const toolOwners = new Map(),
    activeOwners = new Map(),
    jobs = [],
    unknown = [],
    seen = new Set();
  const add = (map, id, owner) => {
    if (!map.has(id)) map.set(id, new Set());
    map.get(id).add(owner);
  };
  for (const project of projects) {
    const records = projectRecords(project);
    for (const [key, value] of Object.entries(records))
      if (key.startsWith("tool:") || key.startsWith("selectedAdapter:")) {
        for (const id of recordReferences(key, value, root, records).keys())
          add(toolOwners, id, project.ownerId);
      }
  }
  for (const project of projects)
    for (const [key, job] of Object.entries(projectRecords(project)))
      if (key.startsWith("job:") && activeStatus(job))
        jobs.push({ job, sourceOwner: project.ownerId });
  for (const job of [
    ...(device?.queue ?? []),
    device?.active,
    device?.activeReport,
  ].filter(activeStatus))
    jobs.push({ job, sourceOwner: null });
  for (const entry of jobs) {
    const job = entry.job,
      accountId = job.accountId ?? "analytics",
      signature = accountId + "\0" + (job.id ?? "unknown");
    if (seen.has(signature)) continue;
    seen.add(signature);
    const project = projects.find((item) => item.ownerId === accountId);
    if (!project || (entry.sourceOwner && entry.sourceOwner !== accountId)) {
      unknown.push(job.id ?? "unknown");
      continue;
    }
    const result = jobReferences(job, projectRecords(project), root);
    if (result.unknownModel) unknown.push(job.id ?? "unknown");
    for (const id of result.found.keys()) add(activeOwners, id, accountId);
  }
  return { toolOwners, activeOwners, unknown };
}
async function activeMarkers(root, projects, device, activeOwners) {
  let unknown = false;
  for (const name of ["finetune-active.json", "training-runtime-active.json"]) {
    const file = path.join(root, name);
    try {
      await lstat(file);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    const marker = await readSmallJSON(file);
    if (!marker?.jobId) {
      unknown = true;
      continue;
    }
    if (Number.isInteger(marker.pid) && marker.pid >= 2 && !processGroupExists(marker.pid)) continue;
    const live = [
        ...(device?.queue ?? []),
        device?.active,
        device?.activeReport,
      ]
        .filter(Boolean)
        .find((job) => job.id === marker.jobId),
      saved = [...projects]
        .flatMap((project) => Object.values(projectRecords(project)))
        .find((value) => value?.id === marker.jobId),
      job = live ?? saved,
      accountId = job?.accountId ?? "analytics";
    const project = projects.find((item) => item.ownerId === accountId);
    if (!project) {
      unknown = true;
      continue;
    }
    const result = jobReferences(
      job ?? projectRecords(project)["job:" + marker.jobId],
      projectRecords(project),
      root,
    );
    if (result.unknownModel || !job) {
      unknown = true;
      continue;
    }
    for (const id of result.found.keys()) {
      if (!activeOwners.has(id)) activeOwners.set(id, new Set());
      activeOwners.get(id).add(accountId);
    }
  }
  return unknown;
}
function uniqueBytes(files) {
  const all = new Map();
  for (const file of files) all.set(file.path, file.size);
  return [...all.values()].reduce((sum, size) => sum + size, 0);
}
function publicArtifact(
  artifact,
  ownerId,
  owners,
  toolOwners,
  activeOwners,
  allArtifacts,
) {
  const direct = owners.get(artifact.artifactId) ?? new Set(),
    tools = toolOwners.get(artifact.artifactId) ?? new Set(),
    active = activeOwners.get(artifact.artifactId) ?? new Set();
  const otherOwners = new Set([...direct, ...tools, ...active]);
  otherOwners.delete(ownerId);
  const dependents =
    MLX_BASES.has(artifact.artifactId)
      ? [...allArtifacts.values()].filter(
          (item) =>
            item.kind === "adapter" &&
            ((owners.get(item.artifactId)?.size ?? 0) ||
              (toolOwners.get(item.artifactId)?.size ?? 0) ||
              (activeOwners.get(item.artifactId)?.size ?? 0)),
        )
      : [];
  const ownerDepends = dependents.some(
    (item) =>
      owners.get(item.artifactId)?.has(ownerId) ||
      toolOwners.get(item.artifactId)?.has(ownerId) ||
      activeOwners.get(item.artifactId)?.has(ownerId),
  );
  const othersDepend = dependents.some((item) =>
    [
      ...(owners.get(item.artifactId) ?? []),
      ...(toolOwners.get(item.artifactId) ?? []),
      ...(activeOwners.get(item.artifactId) ?? []),
    ].some((owner) => owner !== ownerId),
  );
  const bytes = uniqueBytes(artifact.files ?? []),
    retained = [];
  if (otherOwners.size || othersDepend) retained.push("shared");
  if (tools.has(ownerId)) retained.push("dependent-tool");
  if (active.size) retained.push("active-job");
  if (ownerDepends) retained.push("dependent-adapter");
  return {
    artifactId: artifact.artifactId,
    kind: artifact.kind,
    name: artifact.name,
    bytes,
    onDisk: bytes > 0,
    path: artifact.path ?? null,
    shared: otherOwners.size > 0 || othersDepend,
    otherOwnerCount: otherOwners.size,
    protectedBy: retained,
    canRelease: direct.has(ownerId),
    digest: artifact.digest ?? null,
    modelId: artifact.modelId ?? null,
    ...(artifact.kind === "adapter"
      ? {
          weightBytes: artifact.weightBytes ?? 0,
          adapterBytes: artifact.adapterBytes ?? 0,
          runBytes: artifact.runBytes ?? 0,
        }
      : {}),
  };
}

async function stateFor({ ownerId, projects, device, root }) {
  validOwner(ownerId);
  if (!Array.isArray(projects)) throw Error("Project snapshots are required");
  const resolved = path.resolve(root ?? ".local-lab"),
    refs = effectiveReferences(projects, resolved),
    artifacts = await scanArtifacts(resolved, refs.descriptors),
    live = liveDependencies(projects, resolved, device ?? {});
  const markerUnknown = await activeMarkers(
      resolved,
      projects,
      device ?? {},
      live.activeOwners,
    ),
    allFiles = new Map();
  for (const directory of ["models", "finetune", baseDescriptor("image").relativePath, baseDescriptor("image-runtime").relativePath]) {
    const target = path.join(resolved, directory);
    for (const [file, size] of await regularFiles(target))
      allFiles.set(file, size);
    for (const entry of await unsafeEntries(target))
      allFiles.set(entry.path, entry.info.size);
  }
  return {
    ownerId,
    projects,
    device: device ?? {},
    root: resolved,
    refs,
    artifacts,
    live,
    markerUnknown,
    allFiles,
  };
}

export async function storageInventory(input) {
  const state = await stateFor(input),
    { ownerId, refs, artifacts, live } = state,
    visible = [],
    ownerFiles = new Map(),
    sharedFiles = new Map();
  for (const artifact of artifacts.values())
    if (refs.owners.get(artifact.artifactId)?.has(ownerId)) {
      const item = publicArtifact(
        artifact,
        ownerId,
        refs.owners,
        live.toolOwners,
        live.activeOwners,
        artifacts,
      );
      if (live.unknown.length || state.markerUnknown) item.protectedBy.push("unattributed-active-work");
      visible.push(item);
      for (const file of artifact.files ?? [])
        ownerFiles.set(file.path, file.size);
      if (item.shared)
        for (const file of artifact.files ?? [])
          sharedFiles.set(file.path, file.size);
    }
  visible.sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      a.name.localeCompare(b.name) ||
      a.artifactId.localeCompare(b.artifactId),
  );
  const referencedFiles = new Set(
      [...artifacts.values()]
        .filter((item) => (refs.owners.get(item.artifactId)?.size ?? 0) > 0)
        .flatMap((item) => (item.files ?? []).map((file) => file.path)),
    ),
    protectedBytes = [...state.allFiles]
      .filter(([file]) => !referencedFiles.has(file))
      .reduce((sum, [, size]) => sum + size, 0);
  const useCount = new Map();
  for (const artifact of artifacts.values())
    for (const file of artifact.files ?? [])
      useCount.set(file.path, (useCount.get(file.path) ?? 0) + 1);
  const reclaimableFiles = new Map();
  for (const item of visible) {
    const artifact = artifacts.get(item.artifactId);
    let files = [];
    if (!item.protectedBy.length) files = artifact.files ?? [];
    if (item.artifactId.startsWith("ollama:"))
      files = files.filter(
        (file) =>
          file.role === "manifest" ||
          (!artifacts.unknownReferences && useCount.get(file.path) === 1),
      );
    item.reclaimableBytes = uniqueBytes(files);
    for (const file of files) reclaimableFiles.set(file.path, file.size);
  }
  const reclaimableBytes = [...reclaimableFiles.values()].reduce(
    (a, b) => a + b,
    0,
  );
  return {
    ownerId,
    artifacts: visible,
    ownerBytes: [...ownerFiles.values()].reduce((a, b) => a + b, 0),
    reclaimableBytes,
    sharedBytes: [...sharedFiles.values()].reduce((a, b) => a + b, 0),
    protectedBytes,
    deviceBytes: [...state.allFiles.values()].reduce((a, b) => a + b, 0),
    retention: {
      automaticDeletion: false,
      policy:
        "Models and adapters stay on this Mac until an owner deliberately releases them.",
      note: "Counts use file sizes in bytes. Shared files count once in totals. Filesystem free space can differ. Conversation history is kept separately.",
    },
  };
}

async function safeTarget(root, target) {
  const rootReal = await realpath(root),
    resolved = path.resolve(target);
  if (!contained(root, resolved) || resolved === root)
    throw Error("Unsafe storage path");
  const relative = path.relative(root, resolved).split(path.sep);
  let current = root;
  for (const part of relative) {
    current = path.join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink())
      throw Error("Storage symlinks cannot be removed");
  }
  const actual = await realpath(resolved);
  if (!contained(rootReal, actual))
    throw Error("Storage path escaped its root");
  return resolved;
}
async function removalPlan(root, target) {
  let resolved;
  try {
    resolved = await safeTarget(root, target);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const plan = [];
  async function visit(current) {
    const info = await lstat(current);
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()))
      throw Error("Unsupported storage artifact");
    if (info.isDirectory()) {
      for (const name of await readdir(current))
        await visit(path.join(current, name));
      plan.push({ path: current, directory: true, size: 0 });
    } else plan.push({ path: current, directory: false, size: info.size });
  }
  await visit(resolved);
  return plan;
}
async function removeTree(root, target) {
  const plan = await removalPlan(root, target);
  let bytes = 0;
  for (const item of plan) {
    if (item.directory) await rmdir(item.path);
    else {
      await unlink(item.path);
      bytes += item.size;
    }
  }
  return bytes;
}
async function checkedManifestTarget(root, target) {
  let info;
  try {
    info = await lstat(target);
  } catch (error) {
    if (error.code === "ENOENT") return { missing: true, size: 0 };
    throw error;
  }
  if (!info.isSymbolicLink()) {
    await removalPlan(root, target);
    return { missing: false, size: info.size, symlink: false };
  }
  const v2 = path.join(root, "models", "manifests-v2"),
    blobRoot = path.join(root, "models", "blobs");
  if (!contained(v2, target))
    throw Error("Unknown model alias cannot be removed");
  const link = await readlink(target),
    resolved = path.resolve(path.dirname(target), link);
  if (
    !contained(blobRoot, resolved) ||
    !/^sha256[:-][a-f0-9]{64}$/.test(path.basename(resolved))
  )
    throw Error("Unknown model alias cannot be removed");
  return { missing: false, size: info.size, symlink: true };
}
async function removeManifestTarget(root, target) {
  const checked = await checkedManifestTarget(root, target);
  if (checked.missing) return 0;
  if (checked.symlink) {
    await unlink(target);
    return checked.size;
  }
  return removeTree(root, target);
}
function ollamaDeletionIntent(root, artifact) {
  return {
    version: 1,
    kind: "ollama",
    manifestPaths: (artifact.manifestPaths ?? [artifact.path]).map((file) =>
      path.relative(root, file),
    ),
    blobDigests: [
      ...new Set(
        artifact.files
          .filter((file) => file.role === "blob")
          .map((file) => file.digest),
      ),
    ].sort(),
  };
}
function checkedOllamaIntent(root, value) {
  if (
    value?.version !== 1 ||
    value.kind !== "ollama" ||
    !Array.isArray(value.manifestPaths) ||
    !Array.isArray(value.blobDigests)
  )
    return null;
  const manifests = [];
  for (const relative of value.manifestPaths) {
    if (
      typeof relative !== "string" ||
      path.isAbsolute(relative) ||
      relative.split(path.sep).includes("..")
    )
      return null;
    const target = path.resolve(root, relative),
      allowed = [
        path.join(root, "models", "manifests"),
        path.join(root, "models", "manifests-v2"),
      ].some((prefix) => target !== prefix && contained(prefix, target));
    if (!allowed) return null;
    manifests.push(target);
  }
  if (value.blobDigests.some((item) => !isDigest(item))) return null;
  return {
    manifests: [...new Set(manifests)],
    blobDigests: [...new Set(value.blobDigests)],
  };
}
async function removeOllamaIntent(state, intent) {
  const checked = checkedOllamaIntent(state.root, intent);
  if (!checked) throw Error("Saved model deletion intent is invalid");
  let bytes = 0,
    remaining = new Set();
  for (const manifest of checked.manifests)
    bytes += await removeManifestTarget(state.root, manifest);
  const manifests = await scanManifests(state.root);
  if (manifests.unknownReferences) return bytes;
  for (const item of manifests.values())
    for (const file of item.files)
      if (file.role === "blob") remaining.add(file.digest);
  for (const value of checked.blobDigests)
    if (!remaining.has(value)) {
      for (const name of ["sha256-" + value, "sha256:" + value])
        bytes += await removeTree(
          state.root,
          path.join(state.root, "models", "blobs", name),
        );
      bytes += await removeTree(
        state.root,
        path.join(
          state.root,
          "models",
          "metadata",
          "sha256-" + value + ".json",
        ),
      );
    }
  return bytes;
}

export async function releaseStorage(input) {
  const state = await stateFor(input),
    { ownerId, refs, artifacts, live } = state,
    artifact = artifacts.get(input.artifactId);
  const ownerProject = input.projects.find(
      (project) => project.ownerId === ownerId,
    ),
    prior = ownerProject
      ? explicitReferences(ownerProject).get(input.artifactId)
      : null,
    activeReference = refs.owners.get(input.artifactId)?.has(ownerId);
  if (!artifact && prior?.active === false) {
    const otherOwners = [...(refs.owners.get(input.artifactId) ?? [])].filter(
        (owner) => owner !== ownerId,
      ),
      active = live.activeOwners.get(input.artifactId),
      tools = live.toolOwners.get(input.artifactId),
      retained = [];
    if (
      otherOwners.length ||
      [...(active ?? []), ...(tools ?? [])].some((owner) => owner !== ownerId)
    )
      retained.push("shared");
    if (active?.has(ownerId)) retained.push("active-job");
    if (tools?.has(ownerId)) retained.push("dependent-tool");
    if (live.unknown.length || state.markerUnknown)
      retained.push("unattributed-active-work");
    if (retained.length)
      return {
        artifactId: input.artifactId,
        released: false,
        deleted: false,
        reclaimedBytes: 0,
        retainedBy: [...new Set(retained)],
        reference: { key: REF_PREFIX + input.artifactId, value: prior },
      };
    const reclaimedBytes = prior.deletionIntent
      ? await removeOllamaIntent(state, prior.deletionIntent)
      : 0;
    return {
      artifactId: input.artifactId,
      released: true,
      deleted: reclaimedBytes > 0,
      reclaimedBytes,
      retainedBy: [],
      reference: { key: REF_PREFIX + input.artifactId, value: prior },
    };
  }
  if (!artifact || (!activeReference && prior?.active !== false))
    throw Error("Storage artifact is unavailable for this account");
  const key = REF_PREFIX + input.artifactId;
  let value = {
    version: 1,
    artifactId: input.artifactId,
    ownerId,
    active: false,
    sources: [
      ...(prior?.sources ??
        refs.sources.get(ownerId + "\0" + input.artifactId) ??
        []),
    ].sort(),
    updatedAt: input.now ?? Date.now(),
  };
  const view = publicArtifact(
      artifact,
      ownerId,
      refs.owners,
      live.toolOwners,
      live.activeOwners,
      artifacts,
    ),
    retained = [...view.protectedBy];
  if (state.live.unknown.length || state.markerUnknown)
    retained.push("unattributed-active-work");
  const blocking = retained.filter((reason) =>
    [
      "dependent-tool",
      "active-job",
      "dependent-adapter",
      "unattributed-active-work",
    ].includes(reason),
  );
  if (blocking.length)
    return {
      artifactId: input.artifactId,
      released: false,
      deleted: false,
      reclaimedBytes: 0,
      retainedBy: [...new Set(retained)],
      reference: null,
    };
  if (
    !activeReference &&
    !view.onDisk &&
    prior?.deletionIntent &&
    !retained.length
  ) {
    const reclaimedBytes = await removeOllamaIntent(
      state,
      prior.deletionIntent,
    );
    return {
      artifactId: input.artifactId,
      released: true,
      deleted: reclaimedBytes > 0,
      reclaimedBytes,
      retainedBy: [],
      reference: { key, value: prior },
    };
  }
  if (activeReference && typeof input.persistReference !== "function")
    throw Error(
      "A durable storage reference update is required before release",
    );
  if (
    !retained.length &&
    view.onDisk &&
    artifact.artifactId.startsWith("ollama:")
  )
    value = {
      ...value,
      deletionIntent:
        prior?.deletionIntent ?? ollamaDeletionIntent(state.root, artifact),
    };
  if (!retained.length && view.onDisk) {
    if (artifact.artifactId.startsWith("ollama:")) {
      const checked = checkedOllamaIntent(state.root, value.deletionIntent);
      if (!checked) throw Error("Model deletion intent could not be created");
      for (const target of checked.manifests)
        await checkedManifestTarget(state.root, target);
    } else await removalPlan(state.root, artifact.path);
  }
  if (activeReference) await input.persistReference(key, value);
  const otherDirect = [...(refs.owners.get(input.artifactId) ?? [])].some(
    (owner) => owner !== ownerId,
  );
  if (otherDirect && !retained.includes("shared")) retained.push("shared");
  if (retained.length || !view.onDisk)
    return {
      artifactId: input.artifactId,
      released: true,
      deleted: false,
      reclaimedBytes: 0,
      retainedBy: [...new Set(retained)],
      reference: { key, value },
    };
  const reclaimedBytes =
    artifact.kind === "base-model" && artifact.artifactId.startsWith("ollama:")
      ? await removeOllamaIntent(state, value.deletionIntent)
      : await removeTree(state.root, artifact.path);
  return {
    artifactId: input.artifactId,
    released: true,
    deleted: true,
    reclaimedBytes,
    retainedBy: [],
    reference: { key, value },
  };
}

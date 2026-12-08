import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  hasReleasedWeights,
  releaseStorage,
  storageInventory,
  storageReferenceUpdates,
} from "../lib/personal-storage.mjs";

const emptyDevice = () => ({
  queue: [],
  active: null,
  activeReport: null,
  history: [],
});
async function fixture(t) {
  const parent = await mkdtemp(path.join(os.tmpdir(), "personal-storage-")),
    root = path.join(parent, ".local-lab");
  await mkdir(root, { recursive: true });
  t.after(() => rm(parent, { recursive: true, force: true }));
  return root;
}
async function put(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return Buffer.byteLength(text);
}
const exists = async (file) => {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
};
async function ollama(root, tag, blobText = "shared-weights") {
  const blobDigest = createHash("sha256").update(blobText).digest("hex"),
    blob = path.join(root, "models", "blobs", "sha256-" + blobDigest);
  await put(blob, blobText);
  const metadataText = JSON.stringify({
      ollama_version: "0.40.13",
      kv: {},
      omitted: [],
    }),
    metadata = path.join(
      root,
      "models",
      "metadata",
      "sha256-" + blobDigest + ".json",
    );
  await put(metadata, metadataText);
  const body = JSON.stringify({
      schemaVersion: 2,
      config: {
        mediaType: "application/vnd.docker.container.image.v1+json",
        digest: "sha256:" + blobDigest,
      },
      layers: [],
    }),
    manifest = path.join(
      root,
      "models",
      "manifests",
      "registry.ollama.ai",
      "library",
      "fixture",
      tag,
    );
  await put(manifest, body);
  return {
    digest: createHash("sha256").update(body).digest("hex"),
    manifest,
    blob,
    metadata,
    bytes:
      Buffer.byteLength(body) +
      Buffer.byteLength(blobText) +
      Buffer.byteLength(metadataText),
    manifestBytes: Buffer.byteLength(body),
  };
}
async function nestedOllama(root, tag) {
  const modelText = "nested-model-weights",
    modelDigest = createHash("sha256").update(modelText).digest("hex"),
    modelBlob = path.join(root, "models", "blobs", "sha256-" + modelDigest);
  await put(modelBlob, modelText);
  const metadataText = JSON.stringify({
      ollama_version: "0.40.13",
      kv: { family: "fixture" },
      omitted: [],
    }),
    metadata = path.join(
      root,
      "models",
      "metadata",
      "sha256-" + modelDigest + ".json",
    );
  await put(metadata, metadataText);
  const inner = JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.docker.distribution.manifest.v2+json",
      config: {
        mediaType: "application/vnd.docker.container.image.v1+json",
        digest: "sha256:" + modelDigest,
        size: Buffer.byteLength(modelText),
      },
      layers: [
        {
          mediaType: "application/vnd.ollama.image.model",
          digest: "sha256:" + modelDigest,
          size: Buffer.byteLength(modelText),
        },
      ],
    }),
    digest = createHash("sha256").update(inner).digest("hex"),
    innerBlob = path.join(root, "models", "blobs", "sha256-" + digest);
  await put(innerBlob, inner);
  const outer = JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.docker.distribution.manifest.v2+json",
      config: {
        mediaType: "application/vnd.docker.container.image.v1+json",
        digest: "sha256:" + modelDigest,
        size: Buffer.byteLength(modelText),
      },
      layers: [
        {
          mediaType: "application/vnd.docker.distribution.manifest.v2+json",
          digest: "sha256:" + digest,
          size: Buffer.byteLength(inner),
        },
      ],
    }),
    manifest = path.join(
      root,
      "models",
      "manifests",
      "registry.ollama.ai",
      "library",
      "fixture",
      tag,
    );
  await put(manifest, outer);
  const link = "../../../../blobs/sha256-" + digest,
    alias = path.join(
      root,
      "models",
      "manifests-v2",
      "ollama.com",
      "library",
      "fixture",
      tag,
    );
  await mkdir(path.dirname(alias), { recursive: true });
  await symlink(link, alias);
  return {
    digest,
    manifest,
    alias,
    innerBlob,
    modelBlob,
    metadata,
    bytes:
      Buffer.byteLength(outer) +
      Buffer.byteLength(inner) +
      Buffer.byteLength(modelText) +
      Buffer.byteLength(metadataText) +
      Buffer.byteLength(link),
  };
}
const task = (id, model, extra = {}) => ({
  id,
  kind: "conversation",
  model,
  ...extra,
});

test("durable references survive chat deletion and release adapters independently from their shared MLX base", async (t) => {
  const root = await fixture(t),
    base = path.join(root, "models", "qwen3-4b-mlx", "weights");
  await put(base, "12345");
  const run = path.join(root, "finetune", "run-one"),
    adapter = path.join(run, "adapter");
  await put(path.join(adapter, "adapters.safetensors"), "1234567");
  await put(path.join(run, "result.json"), "abc");
  const ownerId = "account-a",
    records = {
      "task:chat-a": task(
        "chat-a",
        { runtime: "mlx", repository: "mlx-community/Qwen3-4B-4bit" },
        {
          selection: {
            candidates: [{ runtime: "ollama", digest: "f".repeat(64) }],
          },
          turns: [{ answer: { runtime: "ollama", digest: "e".repeat(64) } }],
          prepared: {
            binding: {
              base: {
                repository: "mlx-community/Qwen3-4B-4bit",
                path: path.dirname(base),
              },
              adapter: { path: adapter, files: {} },
            },
          },
        },
      ),
    };
  const updates = storageReferenceUpdates({ ownerId, records, root, now: 10 });
  assert.equal(Object.keys(updates).length, 2);
  Object.assign(records, updates);
  delete records["task:chat-a"];
  const projects = JSON.parse(JSON.stringify([{ ownerId, records }]));
  let inventory = await storageInventory({
    ownerId,
    projects,
    device: emptyDevice(),
    root,
  });
  assert.equal(inventory.ownerBytes, 15);
  assert.deepEqual(
    inventory.artifacts.map((item) => item.kind),
    ["adapter", "base-model"],
  );
  const adapterItem = inventory.artifacts.find(
      (item) => item.kind === "adapter",
    ),
    baseItem = inventory.artifacts.find((item) =>
      item.artifactId.startsWith("mlx:"),
    );
  assert.deepEqual(
    {
      weightBytes: adapterItem.weightBytes,
      adapterBytes: adapterItem.adapterBytes,
      runBytes: adapterItem.runBytes,
    },
    { weightBytes: 7, adapterBytes: 7, runBytes: 3 },
  );
  let persisted = 0;
  const blocked = await releaseStorage({
    ownerId,
    projects,
    device: emptyDevice(),
    root,
    artifactId: baseItem.artifactId,
    persistReference: async () => persisted++,
  });
  assert.equal(blocked.released, false);
  assert.deepEqual(blocked.retainedBy, ["dependent-adapter"]);
  assert.equal(persisted, 0);
  const persist = async (key, value) => {
    projects[0].records[key] = value;
    persisted++;
  };
  const released = await releaseStorage({
    ownerId,
    projects,
    device: emptyDevice(),
    root,
    artifactId: adapterItem.artifactId,
    persistReference: persist,
  });
  assert.equal(released.reclaimedBytes, 10);
  assert.equal(await exists(run), false);
  inventory = await storageInventory({
    ownerId,
    projects: JSON.parse(JSON.stringify(projects)),
    device: emptyDevice(),
    root,
  });
  assert.deepEqual(
    inventory.artifacts.map((item) => item.artifactId),
    [baseItem.artifactId],
  );
  const reactivated = storageReferenceUpdates({
    ownerId,
    records: {
      ...projects[0].records,
      "task:new": task("new", { runtime: "mlx" }),
    },
    sourceKeys: ["task:new"],
    reactivate: true,
    root,
  });
  assert.equal(reactivated["storageRef:mlx:qwen3-4b-mlx"].active, true);
  assert.equal(
    hasReleasedWeights(projects[0].records, task("new", { runtime: "mlx" })),
    false,
  );
  assert.equal(
    hasReleasedWeights(
      {
        ...projects[0].records,
        ...reactivated,
        "storageRef:mlx:qwen3-4b-mlx": {
          ...reactivated["storageRef:mlx:qwen3-4b-mlx"],
          active: false,
        },
      },
      task("new", { runtime: "mlx" }),
    ),
    true,
  );
});

test("nested Ollama identity uses the verified final manifest layer and counts every unique byte", async (t) => {
  const root = await fixture(t),
    model = await nestedOllama(root, "4b"),
    records = {
      "task:chat": task("chat", {
        runtime: "ollama",
        id: "fixture:4b",
        digest: model.digest,
      }),
    },
    projects = [{ ownerId: "a", records }];
  const inventory = await storageInventory({
    ownerId: "a",
    projects,
    device: emptyDevice(),
    root,
  });
  assert.equal(inventory.artifacts[0].artifactId, "ollama:" + model.digest);
  assert.equal(inventory.artifacts[0].bytes, model.bytes);
  assert.equal(inventory.artifacts[0].reclaimableBytes, model.bytes);
  const result = await releaseStorage({
    ownerId: "a",
    projects,
    device: emptyDevice(),
    root,
    artifactId: "ollama:" + model.digest,
    persistReference: async (key, value) => {
      records[key] = value;
    },
  });
  assert.equal(result.reclaimedBytes, model.bytes);
  for (const file of [
    model.manifest,
    model.alias,
    model.innerBlob,
    model.modelBlob,
    model.metadata,
  ])
    assert.equal(await exists(file), false);
});

test("two accounts share one Ollama manifest and the last release reclaims exact physical bytes", async (t) => {
  const root = await fixture(t),
    model = await ollama(root, "4b"),
    modelValue = { runtime: "ollama", id: "fixture:4b", digest: model.digest };
  const projects = [
    { ownerId: "a", records: { "task:a": task("a", modelValue) } },
    { ownerId: "b", records: { "task:b": task("b", modelValue) } },
  ];
  const before = await storageInventory({
    ownerId: "a",
    projects,
    device: emptyDevice(),
    root,
  });
  assert.equal(before.ownerBytes, model.bytes);
  assert.equal(before.sharedBytes, model.bytes);
  assert.equal(before.artifacts[0].otherOwnerCount, 1);
  let saved;
  const first = await releaseStorage({
    ownerId: "a",
    projects,
    device: emptyDevice(),
    root,
    artifactId: "ollama:" + model.digest,
    persistReference: async (key, value) => {
      saved = { key, value };
      projects[0].records[key] = value;
    },
  });
  assert.equal(first.deleted, false);
  assert.deepEqual(first.retainedBy, ["shared"]);
  assert.equal(await exists(model.blob), true);
  assert.equal(saved.value.active, false);
  assert.equal(
    (
      await storageInventory({
        ownerId: "a",
        projects,
        device: emptyDevice(),
        root,
      })
    ).artifacts.length,
    0,
  );
  const second = await releaseStorage({
    ownerId: "b",
    projects,
    device: emptyDevice(),
    root,
    artifactId: "ollama:" + model.digest,
    persistReference: async (key, value) => {
      projects[1].records[key] = value;
    },
  });
  assert.equal(second.deleted, true);
  assert.equal(second.reclaimedBytes, model.bytes);
  assert.equal(await exists(model.blob), false);
  assert.equal(await exists(model.metadata), false);
});

test("shared blobs and unknown v2 manifests are never removed speculatively", async (t) => {
  const root = await fixture(t),
    one = await ollama(root, "one"),
    two = await ollama(root, "two");
  // Both manifests refer to identical bytes. Unknown future metadata fences all blob deletion.
  await put(
    path.join(root, "models", "manifests-v2", "ollama.com", "future-format"),
    "not understood",
  );
  const projects = [
    {
      ownerId: "a",
      records: {
        "task:one": task("one", { runtime: "ollama", digest: one.digest }),
        "task:two": task("two", { runtime: "ollama", digest: two.digest }),
      },
    },
  ];
  const inventory = await storageInventory({
      ownerId: "a",
      projects,
      device: emptyDevice(),
      root,
    }),
    item = inventory.artifacts.find(
      (value) => value.artifactId === "ollama:" + one.digest,
    );
  assert.equal(item.reclaimableBytes, one.manifestBytes * 2);
  const released = await releaseStorage({
    ownerId: "a",
    projects,
    device: emptyDevice(),
    root,
    artifactId: item.artifactId,
    persistReference: async (key, value) => {
      projects[0].records[key] = value;
    },
  });
  assert.equal(released.reclaimedBytes, one.manifestBytes * 2);
  assert.equal(await exists(one.blob), true);
  assert.equal(await exists(one.manifest), false);
  assert.equal(await exists(two.manifest), false);
});

test("dependent tools and active nonmodel report work block adapter release", async (t) => {
  const root = await fixture(t),
    run = path.join(root, "finetune", "report-run"),
    adapter = path.join(run, "adapter");
  await put(path.join(adapter, "adapters.safetensors"), "weights");
  const binding = { adapter: { path: adapter, files: {} } },
    records = {
      "task:report": { id: "report", binding },
      "tool:tool-a": { id: "tool-a", binding },
      "job:job-a": {
        id: "job-a",
        accountId: "a",
        taskId: "report",
        kind: "trend-calculate",
        status: "queued",
        payload: { reuseToolId: "tool-a" },
      },
    },
    projects = [{ ownerId: "a", records }];
  const id = Object.keys(
    storageReferenceUpdates({ ownerId: "a", records, root }),
  )
    .find((key) => key.startsWith("storageRef:adapter:"))
    .slice("storageRef:".length);
  let persisted = false;
  const device = {
    ...emptyDevice(),
    activeReport: {
      id: "job-a",
      accountId: "a",
      taskId: "report",
      status: "running",
      payload: { reuseToolId: "tool-a" },
    },
  };
  const result = await releaseStorage({
    ownerId: "a",
    projects,
    device,
    root,
    artifactId: id,
    persistReference: async () => {
      persisted = true;
    },
  });
  assert.equal(result.released, false);
  assert.equal(persisted, false);
  assert.ok(result.retainedBy.includes("dependent-tool"));
  assert.ok(result.retainedBy.includes("active-job"));
  assert.equal(
    await readFile(path.join(adapter, "adapters.safetensors"), "utf8"),
    "weights",
  );
});

test("a release interrupted after its durable update can be retried without the deleted chat", async (t) => {
  const root = await fixture(t),
    run = path.join(root, "finetune", "retry-run"),
    adapter = path.join(run, "adapter");
  await put(path.join(adapter, "adapters.safetensors"), "retry");
  const ownerId = "a",
    records = {
      "task:chat": task(
        "chat",
        { runtime: "mlx" },
        { prepared: { binding: { adapter: { path: adapter, files: {} } } } },
      ),
    },
    updates = storageReferenceUpdates({ ownerId, records, root });
  Object.assign(records, updates);
  delete records["task:chat"];
  const key = Object.keys(updates).find((value) =>
    value.startsWith("storageRef:adapter:"),
  );
  records[key] = { ...records[key], active: false };
  const projects = [{ ownerId, records }],
    artifactId = key.slice("storageRef:".length),
    result = await releaseStorage({
      ownerId,
      projects,
      device: emptyDevice(),
      root,
      artifactId,
    });
  assert.equal(result.deleted, true);
  assert.equal(result.reclaimedBytes, 5);
  assert.equal(await exists(run), false);
  const replay = await releaseStorage({
    ownerId,
    projects,
    device: emptyDevice(),
    root,
    artifactId,
  });
  assert.equal(replay.released, true);
  assert.equal(replay.deleted, false);
});

test("a persisted Ollama deletion intent resumes after its manifest is already gone", async (t) => {
  const root = await fixture(t),
    model = await ollama(root, "retry"),
    ownerId = "a",
    records = {
      "task:chat": task("chat", { runtime: "ollama", digest: model.digest }),
    },
    projects = [{ ownerId, records }],
    artifactId = "ollama:" + model.digest;
  await assert.rejects(
    releaseStorage({
      ownerId,
      projects,
      device: emptyDevice(),
      root,
      artifactId,
      persistReference: async (key, value) => {
        records[key] = value;
        throw Error("simulated lost connection after durable write");
      },
    }),
    /simulated lost connection/,
  );
  assert.equal(
    records["storageRef:" + artifactId].deletionIntent.kind,
    "ollama",
  );
  await unlink(model.manifest);
  const replay = await releaseStorage({
    ownerId,
    projects,
    device: emptyDevice(),
    root,
    artifactId,
  });
  assert.equal(replay.deleted, true);
  assert.equal(replay.reclaimedBytes, model.bytes - model.manifestBytes);
  assert.equal(await exists(model.blob), false);
  assert.equal(await exists(model.metadata), false);
});

test("model-check jobs fence every account base model before Device dispatch", async (t) => {
  const root = await fixture(t);
  await put(path.join(root, "models", "qwen3-4b-mlx", "weights"), "base");
  const ownerId = "a",
    records = {
      "task:chat": task("chat", {runtime: "ollama", id: "qwen3:4b", digest: "359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7"}),
      "task:other": task("other", {runtime: "mlx"}),
      "job:check": {
        taskId: "chat",
        id: "check",
        accountId: ownerId,
        kind: "model-check",
        status: "queued",
        payload: { capability: "text" },
      },
    },
    projects = [{ ownerId, records }],
    inventory = await storageInventory({
      ownerId,
      projects,
      device: emptyDevice(),
      root,
    }),
    base = inventory.artifacts.find(
      (item) => item.artifactId === "mlx:qwen3-4b-mlx",
    );
  assert.ok(base.protectedBy.includes("active-job"));
  let persisted = false;
  const result = await releaseStorage({
    ownerId,
    projects,
    device: emptyDevice(),
    root,
    artifactId: base.artifactId,
    persistReference: async () => {
      persisted = true;
    },
  });
  assert.equal(result.released, false);
  assert.equal(persisted, false);
});

test("training-run ledgers and proven legacy training jobs own run directories", async (t) => {
  const root = await fixture(t);
  await put(
    path.join(root, "finetune", "new-run", "adapter", "adapters.safetensors"),
    "new",
  );
  await put(path.join(root, "finetune", "old-run", "run.log"), "legacy");
  const ownerId = "a",
    records = {
      "trainingRun:new-run": { id: "new-run", kind: "adapter-run" },
      "job:old-run": {
        id: "old-run",
        accountId: ownerId,
        kind: "tool-build",
        status: "ready",
        payload: {},
      },
    },
    updates = storageReferenceUpdates({ ownerId, records, root });
  assert.equal(
    Object.keys(updates).filter((key) => key.startsWith("storageRef:adapter:"))
      .length,
    2,
  );
  const inventory = await storageInventory({
    ownerId,
    projects: [{ ownerId, records }],
    device: emptyDevice(),
    root,
  });
  assert.equal(
    inventory.artifacts.filter((item) => item.kind === "adapter").length,
    2,
  );
  assert.equal(inventory.ownerBytes, 9);
});

test("unattributed base models and training runs stay in the legacy protected-byte total", async (t) => {
  const root = await fixture(t);
  await put(path.join(root, "models", "qwen3-4b-mlx", "weights"), "base");
  await put(path.join(root, "finetune", "orphan-run", "run.log"), "legacy");
  const inventory = await storageInventory({
    ownerId: "analytics",
    projects: [{ ownerId: "analytics", records: {} }],
    device: emptyDevice(),
    root,
  });
  assert.equal(inventory.artifacts.length, 0);
  assert.equal(inventory.deviceBytes, 10);
  assert.equal(inventory.protectedBytes, 10);
});

test("only an allowlisted install job pins a model and its account must match the project", () => {
  const digest =
      "359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7",
    ownerId = "account-a",
    job = {
      id: "install-a",
      accountId: ownerId,
      kind: "install",
      status: "queued",
      payload: { modelId: "qwen3:4b" },
    },
    records = { "job:install-a": job };
  const updates = storageReferenceUpdates({ ownerId, records });
  assert.ok(updates["storageRef:ollama:" + digest]);
  assert.deepEqual(
    storageReferenceUpdates({
      ownerId,
      records: { "job:wrong": { ...job, id: "wrong", accountId: "another" } },
    }),
    {},
  );
  assert.deepEqual(
    storageReferenceUpdates({
      ownerId,
      records: {
        "job:unknown": {
          ...job,
          id: "unknown",
          payload: { modelId: "unreviewed:latest" },
        },
      },
    }),
    {},
  );
});

test("an unattributed active marker conservatively blocks release", async (t) => {
  const root = await fixture(t);
  await put(path.join(root, "models", "qwen3-4b-mlx", "weights"), "base");
  await put(path.join(root, "training-runtime-active.json"), "{bad marker");
  const records = { "task:chat": task("chat", { runtime: "mlx" }) },
    projects = [{ ownerId: "a", records }];
  const displayed=await storageInventory({ownerId:"a",projects,root,device:emptyDevice()});
  assert.equal(displayed.reclaimableBytes,0);
  assert.ok(displayed.artifacts[0].protectedBy.includes("unattributed-active-work"));
  let persisted = false;
  const result = await releaseStorage({
    ownerId: "a",
    projects,
    device: emptyDevice(),
    root,
    artifactId: "mlx:qwen3-4b-mlx",
    persistReference: async () => {
      persisted = true;
    },
  });
  assert.equal(result.released, false);
  assert.equal(persisted, false);
  assert.ok(result.retainedBy.includes("unattributed-active-work"));
});

test("other accounts stay private, legacy bytes stay protected, and symlinks prevent any partial deletion", async (t) => {
  const root = await fixture(t);
  await put(
    path.join(root, "models", "unattributed-private-name.bin"),
    "legacy",
  );
  const run = path.join(root, "finetune", "private-run"),
    adapter = path.join(run, "adapter"),
    weight = path.join(adapter, "adapters.safetensors");
  await put(weight, "owned");
  await symlink("/etc", path.join(run, "outside"));
  const records = {
      "task:private-chat": task(
        "private-chat",
        { runtime: "mlx" },
        { prepared: { binding: { adapter: { path: adapter, files: {} } } } },
      ),
    },
    projects = [
      { ownerId: "b", records },
      { ownerId: "a", records: {} },
    ];
  const a = await storageInventory({
    ownerId: "a",
    projects,
    device: emptyDevice(),
    root,
  });
  assert.equal(a.artifacts.length, 0);
  assert.equal(a.protectedBytes, 10);
  assert.doesNotMatch(JSON.stringify(a), /private-run|private-chat/);
  const id = Object.keys(
    storageReferenceUpdates({ ownerId: "b", records, root }),
  )
    .find((key) => key.startsWith("storageRef:adapter:"))
    .slice("storageRef:".length);
  let persisted = false;
  await assert.rejects(
    releaseStorage({
      ownerId: "b",
      projects,
      device: emptyDevice(),
      root,
      artifactId: id,
      persistReference: async () => {
        persisted = true;
      },
    }),
    /symlinks|Unsupported/,
  );
  assert.equal(persisted, false);
  assert.equal(await readFile(weight, "utf8"), "owned");
});

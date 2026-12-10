# Local API contract

Backend binds 127.0.0.1:4173; same-origin local UI is primary. Public Vercel UI must show disconnected until explicitly connected. No cloud proxying of CSVs. All JSON errors `{error:string}`. No endpoint executes model code.

Implemented v1 routes (selected response fields shown; verify health before claiming live):
- GET /api/health → `{status:'ready'|'setup_required', machine:{chip,memoryGB,freeDiskGB}, runtimes:{ollama:{ready,version?},terse:{ready},relay:{enabled,ready,mode:'local'|'relay',error?}}, models:[], recommendation:null|object, catalog}`. Ready depends on local Ollama and Terse, not Relay; Relay is disabled by default.
- GET /api/state → `{datasets:[],tasks:[],jobs:[],trendTools:[],models?:[],recipe:null|object,device:object}` (durable state flattened for UI). `models` (companions with `features.modelLifecycle`) lists model records without sizes; deleted trend tools and profiles are left out.
- POST /api/datasets, raw CSV body, Content-Type text/csv, X-Filename encoded filename → `{id,name,bytes,rows,columns:[{name,type,missing}],importMs}`. Streams into ignored app storage; never sends data to Relay.
- POST /api/models/install with the recommendation’s exact `approval` object → `{jobId}`. Approval button initiates download.
- POST /api/tasks JSON `{request,datasetId,measure:{operation:'sum'|'mean'|'count'|'product_sum',column?:string,column2?:string},dateColumn:string|null,groupColumn:string,filterColumn:string|null,negativePolicy:'include'|'exclude',reuseRecipe?:boolean}` → `{taskId,jobId}`. Explicit column choices clarify ambiguous schema. Count counts rows; product_sum multiplies two numeric columns per row. Negative policy applies to selected numeric measures.
- GET /api/jobs/:id → `{id,status:'queued'|'running'|'ready'|'failed'|'cancelled'|'interrupted',stage,progress?:{completed,total},error?,taskId?,result?}`. Poll every 1s; no SSE required initially.
- POST /api/jobs/:id/cancel → `{ok:true}`.
- GET /api/tasks/:id → `{id,request,datasetId,status,plan?,dashboard?,evaluation?,error?}`.
- POST /api/tasks/:id/dashboard JSON `{filter:null|{column,value}}` → dashboard below; no inference required for filters.
- POST /api/tasks/:id/followup JSON `{request}` → `{taskId,jobId}`; reuse saved measure/column definitions and selected local recipe, no Relay setup required.

Dashboard: `{kpis:[{label,value}],charts:[{title,kind:'bar'|'line',points:[{label,value}]}],filters:[{column,values:string[]}],source:{name,rows,filteredRows,measure,negativePolicy,dateColumn,groupColumn},model:{id,digest},configuration:string}`. Render labels with textContent, SVG nodes or safe framework escaping. At least group bar + date trend when date exists; absent dates need second useful grouping/chart, never fabricate a timeline.

The pairing and authenticated origin checks below apply to these routes, including health; private endpoints do not allow wildcard CORS. The native app embeds the local interface and pairs automatically. The optional hosted UI requires explicit pairing.

Reusable tool creation and runs use `/api/tools`. Monthly reports, saved definitions and new-file runs use `/api/trends` and `/api/trend-tools`. Conversation turns use `POST /api/conversations/:id/turns` and return a job ID. These routes share the Device queue and job cancellation. [Reusable tool contracts](REUSABLE_TOOLS.md) · [CSV trends](CSV_TRENDS.md)

## Encrypted workspace transfer

The local account workspace (Settings › Account, or the sign-in page when sign-in is required) accepts a paired companion and a signed-in account. You can save an archive during a model check. Finish or cancel other account jobs before saving. Restore requires an idle destination account. The archive contains its saved chats and activity records, settings, saved tools, CSV originals, uploaded documents with extracted text, generated pictures, and retained adapter weights and configuration. The exporter selects files from owned records. Missing required files or a changed bound adapter stop the export. Shared bases travel by reviewed model ID and digest or revision. Reuse of a tuned chat also requires its compatible local runtime and worker.

- `POST /api/workspace/export` takes `{passphrase}` and returns the completed `application/vnd.local-lab.workspace` file. Version 1 uses scrypt (`N=131072, r=8, p=1`), a random 16-byte salt and AES-256-GCM with a random 12-byte nonce. The versioned header is authenticated. The passphrase must have at least 12 characters and fit in 1,024 UTF-8 bytes.
- `POST /api/workspace/restore` takes a UTF-8 JSON passphrase string, LF, then the archive bytes. Both routes require the account session. Browser calls require the local workspace origin. The server authenticates the complete file before interpreting its contents.
- The complete archive can occupy up to 1 GiB, including up to 8 MiB of manifest data, 20,000 records and 20,000 files. The exporter checks the aggregate size before reading attachment or adapter contents. Transfer streams through private temporary files on local disk. Allow room for the uploaded archive, decrypted contents, restored files and rebuilt CSV tables.
- Restore assigns new local IDs, copies the two adapter files byte-for-byte, rebuilds CSV tables and atomically publishes the imported records. Other chats in the destination account remain accessible. Imported account and matching model memory settings take effect on completion. Opening the same snapshot again preserves later edits. A different snapshot adds a new set of records.
- A durable journal recovers a stopped restore at companion startup. Before the actor commit, recovery releases that import’s files, CSV tables and ID reservations. After commit, it finishes applying account settings. Historical jobs return as records. Shared model setup requires a separate approval.
- Scope covers the current preview’s saved workspace formats. Device queues, account login credentials, pairing and Relay secrets, training logs, intermediate checkpoints, previously released weights and shared model binaries stay on the source Mac. User-entered chat text and file contents are included verbatim.

After installing the locked root dependencies, run `node scripts/workspace-portability-acceptance.mjs` on the Mac for the browser-free, two-workspace transfer and crash-recovery check.

## Local accounts, chat settings and model storage

Pairing is required for all account operations. Health includes `accounts.hasAccounts` and the current `accounts.account`. Create an account with `POST /api/accounts/register` and sign in with `POST /api/accounts/sign-in`. Both take `{name,password}` and return `{account,token}`. The first registration requires `adoptExisting:true` and adopts the existing Project. Later accounts get empty Projects. Send the session token in `X-Local-Lab-Session` alongside the pairing bearer token. `POST /api/accounts/sign-out` revokes it. Sessions expire after 12 hours or a companion restart. Existing paired access continues until the first account is created.

- Registration accepts `memoryAllowed`, enabled by default for a new account. `POST /api/accounts/memory` with `{allowed}` updates the signed-in account. The account setting controls both earlier messages and saved notes.
- `POST /api/conversations/:id/new` creates an empty chat with the exact model and task setup. Set `useModelMemory:false` here or on a new chat’s first turn for a private conversation. Private chats neither use nor supply cross-chat memory.
- `GET /api/conversations/:id/memory` returns the model scope, consent and notes for these exact weights. `POST` accepts `{enabled,notes,scope?,includeEarlierChats?}`. An empty string clears the notes. Including pre-account chats requires explicit consent for this model.
- Text and email conversations can use up to two relevant 280-character excerpts from earlier user turns and any approved notes. A turn’s `memorySources` lists source chat and turn IDs with excerpt offsets in whitespace-normalized text. Deleting a source chat removes it from subsequent recall. Existing replies are retained in their own chats.
- `POST /api/conversations/:id/delete` takes `{confirm:true}` and removes that account’s chat, turns, saved pictures and associated job history after active work has finished.
- `GET /api/models/storage` measures local model files in bytes. `POST /api/models/storage/release` takes the inventory’s `{artifactId}` and returns the actual bytes reclaimed and any protection reason. This operation preserves saved transcripts.

## Pairing contract (v1)
All `/api/*` reads and writes require `Authorization: Bearer <token>`. Backend creates `.local-lab/pairing-token` mode 0600; operator reads locally and enters into hosted UI (memory only). Never put token in URL or bundle. Set `LOCAL_LAB_ORIGIN` to one exact stable HTTPS deployment origin. Backend permits that Origin and its own `http://127.0.0.1:4173`; unknown Origin/Host rejected. OPTIONS permits Authorization, Content-Type, X-Filename, X-Local-Lab-Session and GET/POST only. Vary: Origin, no-store. Direct CLI requests without Origin still need token. Health is protected too. User gesture starts fetch with targetAddressSpace:'loopback'; browser support/permission failures must show actionable disconnected state. Same-origin /app/ uses same pairing token input. No cloud proxy.

- GET /api/models/inventory → actual model/adapter sizes, dependencies, selection, last use, retention policy, and labeled first-download estimates. Read-only; no automatic deletion.

Jobs use the same durable Device queue regardless of transport. New local jobs expose `transport:'local-durable'`; optional Relay jobs use `transport:'relay'` and fall back to the local queue under the same job ID when delivery is unavailable. Queued historical Relay jobs recover locally when Relay is disabled. Saved credentials alone never enable Relay. See [local-first operation](LOCAL_FIRST.md) for explicit developer opt-in and recovery details.

The companion advertises `features.chatFactChecks` when an existing text chat can submit `confirmPublicLookup: true` after the user approves the displayed public search terms. Older companions can advertise standalone research separately.

### Task-aware setup (additive)

Planned general conversations can continue past 40 turns. When space runs short, `answer.contextWindow` gives the count of recent exchanges included in full (`used`) and the total eligible exchanges in this chat (`total`). Optional `sources` describe older excerpts with a `turnId` and `request` and `response` ranges. Each range is a zero-based UTF-16 offset and length into the original, unmodified string. `expandedSearch: true` means the base model selected a supporting excerpt from a bounded search of older exchanges and the app supplied that source for the answer. Existing replies with counts alone are supported. Cross-chat references appear separately in `memorySources`.

When the latest request explicitly asks for plain code, a single matching Markdown wrapper may be removed without changing the enclosed source. Language mismatches, mixed text and multiple blocks are left alone. Format checks do not establish that the code works, and the app does not execute generated code.

General setup plans include `modelCheck.capability`, `version`, `scores`, and `pending` when installed-model checks apply. `/api/state` exposes the current `modelCheckVersion` so clients can discard scores from older plans and job results. General replies do not schedule checks automatically. An update can resume a queued historical check once because older companions could hand the same job receipt to an explicit request. To request an optional `model-check` Device job, post to `/api/conversations/:id/model-checks` and follow the returned job ID. Result scores include the model ID, runtime, passed and total probe counts, individual outcomes and cache reuse. Cancellation uses the normal job endpoint and preserves the chat. Checks use built-in sample prompts and installed base models. New chats can choose a better-scoring compatible candidate while follow-ups stay bound to the approved model.

When the companion advertises `features.taskPlanning`, post `{request, kind?, taskId?}` to `/api/conversations/plan`. The companion derives the conversation kind from a new request and retains the model for an existing conversation. A supported request returns the selected model, download estimate, readiness, and a `plan` with the capability, selection reason, resource budget, and opaque `key`. An unsupported request returns an explanation before any download starts. Clients that send `instantReplyVersion: 1` can receive `{kind, instantReply:true}` for a supported algebra hint or inline integer CSV total. Earlier clients receive an update message for those requests. Submit that turn with `allowSetup:false` and no plan key. The reply is saved without inference, and a later request that needs a model still goes through normal setup approval.

On a compatible Mac, `GET /api/health` can include a `chatSetup` offer with the model, revision and download size. After consent, `POST /api/chat-model/prepare` with that revision queues the local setup job. Installation can already have queued it. When a plan includes a `setupJobId`, send it with the plan key and `allowSetup: false` to use that approved download. If setup stops, the queued message reports the failure and can be retried. A different model needs its own approval.

Send that key as `planKey` with the turn and set `allowSetup` when the user approves installation. If the request, selected model, or required download changes, obtain a new plan and review the updated setup. On a general conversation using the supported MLX base model, a turn with `mode: "tune"` and 6–12 distinct `{request, response}` examples starts a local training comparison. The final two examples are held out. The task records both scores and the selected model. Subsequent turns use the selected adapter when it qualifies. A turn with `mode: "restore-base"` returns the conversation to its original model.

Companions that advertise `features.generalConversations` accept file-free local conversations. `GET /api/conversations/setup?kind=general` returns the selected local text model, readiness and download size. Submit a turn to `POST /api/conversations/:id/turns` with `kind: "general"`, a request, a unique turn ID, the last successful turn ID as its parent (initially null), and explicit setup consent. The response includes the queued job ID. Read the completed turns from `GET /api/tasks/:id`. Replaying a turn ID returns its existing job. Research and other specialist conversations use their own kinds. Quarterly sales conversations retain their original CSV-backed contract with the kind omitted.

### Reply feedback (additive)

Companions that advertise `features.turnFeedback` accept a rating on a saved reply: `POST /api/conversations/:id/turns/:turnId/feedback` with `{"rating":"good"|"needs-work"|null}`. Both IDs must be UUIDs and the body must hold only `rating`. `null` clears the rating. The response is `200 {"turnId":"…","feedback":{"rating":"good","at":1765360000000}}`, or `{"turnId":"…","feedback":null}` after clearing. The rating is stored on that turn as `turn.feedback` and returned with the chat from `GET /api/tasks/:id`. The call is idempotent: repeating the same rating keeps the original `at`. An invalid ID, a body that is not JSON, a body over 32 KB or an invalid rating returns `400 {"error":"…"}`; an unknown or forgotten chat or message returns `404 {"error":"…"}`. Neither changes anything. A chat record saved with `turn.feedback` through any other path (first save, workspace restore) has the field stripped. Feedback only changes through this endpoint, so a reply saved later from an older read can neither erase nor invent a rating. Ratings stay on this Mac. They are not sent anywhere and do not start a job or training. Private chats store ratings in the same way, but a rating on a private chat (`useModelMemory:false`), a private turn or a personal-profile chat is stored with `excludedFromTuning:true`, so later tuning never uses it.

`POST /api/models/recommend` accepts `{request,inputKind?,preferences?:{priority:'balanced'|'speed'|'quality',allowDownload?:boolean,maxDownloadGB?:number}}`. It returns measured `machine`, `runtime`, `requirements`, `selected` (nullable), ranked `candidates`, `catalogVersion`, `catalogSource`, `selectionBasis`, `id`, and persisted `events`. Candidates include compatibility reasons, actual installed state, digest, downloadRequiredGB, memory/disk budgets, tuning limitations and source URL. This endpoint does not install anything. Hardware fixtures are test-only, never accepted from the API.

`POST /api/models/install {recommendationId,model,digest,byteLimit}` queues a catalog-allowlisted setup job. It verifies the pinned digest and returns actual `cacheReused` in the result. Retry with the same approval. The Device worker reserves model payload bytes per blob before transfer. Verified complete blobs can be reused. An interrupted blob retains its full reservation, so a retry that exceeds the remaining allowance requires a new recommendation and approval. `POST /api/tasks` accepts optional `modelId` and preferences; without a dataset/document it creates a bounded text/code task whose `textResult` contains answer and actual model binding. Setup must be completed first. Task model identity remains pinned; follow-ups retain the original identity. Tuning another base returns unavailable instead of applying Qwen weights.

Each job now exposes `events:[{at,actor,phase,status,summary}]`, persisted only on real stage/status changes. Document result adds `answer` and `synthesis` while preserving `parts` with source spans. See `docs/MODEL_SELECTION.md` for supported artifacts, context limits, hardware estimate definitions and honest built-in catalog fallback.

### Model lifecycle (additive)

Companions that advertise `features.modelLifecycle` keep one record per model in the Project actor (`model:<id>`). A model is `kind` `chat` (made from a chat), `tool` (a reusable tool), `report` (a saved monthly CSV report) or `profile` (a personal profile). Records for tools, saved reports, profiles and chats that share a tuned adapter are back-filled on read with stable ids (a SHA-256 name-based UUID of the source key), so the same model keeps its id across restarts. The first change to a back-filled model stores it. Every request body is JSON of at most 32 KB; anything else returns `400`. Mutations are serialized with other workspace writes and refused while an account deletion runs.

Public model shape (`GET /api/models`, `GET /api/models/:id`, and without sizes in `/api/state.models`):

```json
{
  "id": "9a1c2b3d-4e5f-5a6b-8c7d-0e1f2a3b4c5d", "name": "Weekly update writer", "purpose": "Drafts the Friday team update",
  "kind": "chat", "recipeKind": "general", "profileId": "(profile models only)",
  "baseModel": { "id": "mlx-community/Qwen3-4B-4bit", "revision": "abcdef1", "runtime": "mlx", "artifactId": "model:…", "bytes": 2300000000, "shared": true },
  "adapters": [{ "artifactId": "adapter:…", "bytes": 84000000 }],
  "status": "in-use" | "saved" | "deleting", "createdAt": 1765000000000, "lastUsedAt": 1765300000000,
  "chatIds": ["…"], "chats": [{ "id": "…", "title": "Write the weekly update", "at": 1765300000000, "recipeKind": "general" }],
  "open": { "type": "task" | "trend", "id": "…" }, "source": "derived" | "stored",
  "sizeBytes": 84000000, "sharedBytes": 2300000000, "unsaved": true, "idle": true,
  "deletion": { "pending": true, "deleteChats": false }
}
```

`sizeBytes` counts files on this Mac that only this model uses; `sharedBytes` counts files it shares. `idle` is true for an unsaved model not used for 7 days.

- `GET /api/models` → `{models:[…], storage:{usedBytes, ownerBytes, reclaimableBytes, freeBytes|null}, unsavedReminder:{count, bytes, ids, idleDays:7}}`. `usedBytes` is Local Lab's measured storage on this Mac; `freeBytes` comes from the file system.
- `POST /api/models {chatId, name?, purpose?}` → the new `chat` model (Make a model for this). The chat must exist and not already belong to a model (`409`). Repeating the same request returns the same model.
- `GET /api/models/:id` → the model plus `deletePreview:{keepChats:{freedBytes,released,kept,blockedBy}, deleteChats:{…}}`. `kept` items carry `reason` (`shared`, `kept-chats`) and a readable `detail`.
- `PATCH /api/models/:id {name?, purpose?}` → the model. Names are 1–60 characters without control characters; purposes at most 300.
- `POST /api/models/:id/save` → the model with `status:"saved"`. Idempotent.
- `POST /api/models/:id/delete {deleteChats?:boolean}` (`?dryRun=1` returns the plan without changing anything) → `{id, name, deleted:true, freedBytes, released, kept, chats:{deleted, kept}}`. The deletion removes only the model's own tuned weights and run files through the storage release path. A base model or file that other models, chats, accounts or work use is kept and listed in `kept`. With `deleteChats:false` (the default) the chats stay readable, lose their `modelId` and record `formerModel:{id,name,at}`; their base model is kept so they can continue. A tool is disabled, a saved report and a profile are marked deleted. It returns `409` while a job uses the model. The record is written as `deleting` first, so a crash resumes the same plan on retry; repeating a finished deletion returns its result with `alreadyDeleted:true`. Deleted models stay as tombstones so back-fill never brings them back.
- `POST /api/conversations/:id/turns` accepts optional `modelId` (UUID) on a new chat: New chat in this model. The model must be a `chat` or `profile` model that is not being deleted; a profile model also needs its `profileId`. The chat stores `modelId`, and a later turn cannot change it. A new chat in a `chat` model runs on its base model; reusing a tuned adapter for new chats is not part of this phase.

Deleting a model's weights and forgetting a chat are separate operations: model deletion never forgets chat content unless `deleteChats:true`. Workspace archives do not yet include `model:` records; after a restore, back-filled models reappear and stored names and purposes for chat models are lost.

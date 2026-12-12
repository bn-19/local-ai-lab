# Changelog

## Unreleased

- Tune on 8 GB Macs such as an M1 MacBook Air: add a second reviewed MLX tuning base, Qwen3 1.7B (Qwen's 4-bit MLX conversion, Apache-2.0, pinned revision and file hashes). The same memory budget picks the strongest base whose smallest settings fit the Mac when idle, with no memory bracket, so 16 GB and up keep the 4B and an 8 GB Mac with about 4.2 GB free gets the 1.7B. Chats keep the base they were made with. The 1.7B's memory figures are estimates until a trial run measures them on a Mac. `npm run simulate:macs` now shows the tuning model for each Mac.
- Decide what each Mac can run and tune from its own specs with one rule (`lib/mac-capability.mjs`) instead of fixed memory tiers: a model is offered when the Mac has its verified minimum memory and preferred when its working budget fits in an estimated share of memory, and a tuning base is offered when the Mac's idle tuning budget holds its smallest settings. `npm run simulate:macs` shows the result for Macs from the MacBook Neo to a 512 GB Mac Studio. Add unverified placeholder entries for bigger models (Qwen3 8B, 14B, 30B A3B; Qwen2.5 Coder 7B) that are never installed, recommended or downloaded until verified on a Mac (docs/bigger-models-verification.md).
- Edit a text reply to keep your own version in the conversation and restore the original at any time. A separate Settings switch lets eligible future edits contribute to weight tuning.
- Decide background improvement on independent held-out requests with the local pairwise judge. Keep the current version if any changed held-out reply is empty or lacks two readable verdicts, and keep the exact fixed checks required.
- Add Settings › Cloud API cost. See what the tokens recorded in this workspace could cost at standard text API list rates for selected Claude and OpenAI models, with sources, check dates and rate assumptions. The estimate is calculated locally and excludes Mac and electricity costs.
- Stream plain-text chat replies from the MLX model too, so words appear while it writes; the worker that produces the reply is unchanged, so tuned chat adapters need no retest, and structured steps still arrive whole.
- Draft tuning examples from a chat's task description with its local model. Drafts can be edited, approved or removed, and only approved examples are used to tune.
- Size tuning to each Mac's own memory instead of fixed memory brackets. Before a run the app reads total and free memory, keeps room for macOS and other apps, and picks the strongest LoRA settings whose estimated memory fits. A short trial run measures the real peak and steps down to smaller settings if it comes close to the limit or runs out, and training retries with smaller settings rather than crash. The launch check uses the same budget. The estimates are not yet measured on a real Mac. Each run records the settings it used, and Macs that can't tune say why and that chatting still works.
- Offer a one-time shortcut to Settings › Improvement when a model is made from a chat. Scheduled improvement is off by default and can only be enabled in account Settings. Dismissing the suggestion applies only to that model. Show improvement progress on model cards and pages.
- Make the one-time improvement suggestion for models that can improve only through learned preferences, such as Ollama general chats; their card describes the local style guide instead of weight training.
- Add learned preferences for eligible local MLX and Ollama chats, including on Macs too small for weight tuning. The guide uses replies explicitly marked Good and can be viewed, turned off, or rolled back on the model page.
- Attach a text or code file, a PDF or a Word document to a message in an ordinary chat. The file stays on this Mac, is quoted to the model as data (whole when it fits, otherwise matching passages, and the message says so), and turns with a file never feed background improvement. CSV attachments keep their existing analytics path.
- Label every reviewed model as running well, close, or too big for this Mac, suggest one starter model on first launch from this Mac's memory, and prefer larger reviewed models on Macs with more memory.
- Stream plain-text chat replies from Ollama models so words appear while the local model writes; the validated reply still replaces the preview when it is saved.
- Keep requested names and exact sentence counts in short drafts, and run installed-model comparisons only when requested.
- Show download approval and progress during first model setup.
- Return plain source without a single wrapping Markdown fence when explicitly requested, preserving the enclosed code.

- Keep multiple local conversations available with searchable, account-scoped history.
- Add optional personal profiles and opt-in text adapter training with held-out promotion and rollback.
- Improve explicit reply formats, draft revisions, and no-spoiler algebra hints.
- Run supported inline CSV totals and algebra hints without waiting for inference; case-scoped email reviews still run.
- Keep public fact checks explicit and avoid treating local image hue coverage as object recognition.

## 0.8.0.0 — Hosted and source release (2026-12-08)

- Add the local conversation workspace, repeatable model checks, saved CSV trends and draft-only email clarification in the source build.
- Add password-protected Mac accounts, optional saved sign-in, and encrypted workspace export and restore.
- Reject duplicate sales CSV columns before setup or calculation, and show which columns will be used in review.
- Keep the public Mac download on v0.7.0.0 until a separately signed and notarized native release is ready. The newer source and hosted workspace do not upgrade an installed Mac app.

- Remove the seasonal demos, standalone experiments and static starter from the Mac workspace and companion. Existing saved results remain readable. Pending work for retired workflows is cancelled on upgrade.
- Skip full-project reads when the local worker polls an idle queue with Relay disabled.
- Build and serve the workspace from one list of public files so the development server includes CSV trends.

### Earlier 0.8 work (2026-11-24)

#### Added
- Create reusable whole-file sales-reporting tools with verified local model setup, genuine QLoRA weight adaptation, held-out comparison and critical-behavior promotion gates.
- Download and verify app-owned Python and pinned learning wheels without global Python, administrator access or a cloud account.
- Bind saved tools to exact base, adapter, harness and runtime identities; reopen and run them locally with explicit calculation review.

#### Changed
- Put reusable tools first in the Mac interface, with plain-language setup, one live creation state, real phase-local counts, stable Stop and optional diagnostics.
- Add event-driven tool-assembly motion with a static reduced-motion alternative; retain one-time tasks for older companions used with the hosted frontend.

#### Fixed
- Drain detached local workers and persist cancellation before Quit; keep durable services available during cleanup and retain failure evidence when drainage is unconfirmed.
- Preserve pending creation and Stop across navigation, and recover interrupted connections without silently duplicating a creation request.
- Preserve the managed learning runtime through source updates alongside saved tasks and local weights.

#### Removed
- Retire the seasonal theme from the workspace.

This source merge does not publish a new downloadable Mac ZIP. The existing v0.7.0.0 download remains available until a separately verified native release.

## [0.7.0.0] - 2026-11-01

### Added
- Start and run local model tasks without a cloud account; use Relay only after explicit opt-in.
- Update compatible installed runtime source while preserving private files, model weights and durable tasks, with source verification and rollback.
- Inspect local queue execution in Activity and use the same CSV controls across datasets.

### Fixed
- Recover pending Relay-waiting jobs through the local durable queue and prevent late delivery from reviving cancelled work.
- Execute the native updater through resolved resource paths and exclude concurrent startup/source updates with a shared runtime lock.

### Changed
- Lead setup documentation with the account-free Mac download and a verified CSV example.
- Keep dataset-specific adapter experiments behind explicit experimental opt-in.


## [0.6.0.0] - 2026-11-01

### Added
- Run Local Lab in a native Mac window with guided runtime setup, explicit coordination consent, automatic local pairing and a native file picker.
- Start, cancel and stop owned local services from the app while preserving saved tasks, files and model downloads across restarts.
- Reproduce real CSV dashboards with a cloud-developed acceptance runner that checks installed model identity, local inference, independent statistics and saved results.

### Changed
- Lead the setup guide with the native Mac download and document its measured CSV workflow and distribution limitations.

### Fixed
- Keep repeated Quit requests behind confirmed process cleanup and require readiness from the app-owned launcher before opening its workspace.


## [0.5.0.1] - 2026-11-01

### Fixed
- Load the local interface and document extractor correctly when the installation path contains spaces, including the default Local Lab folder.


## [0.5.0.0] - 2026-10-31

### Added
- Install Local Lab on Apple Silicon Macs with a source-bundled helper, verified runtime downloads and locked dependencies.
- Start and stop an owned foreground service group, with explicit cloud-setup consent and private logs. Wait for the local UI before offering to open it; retire completed setup groups and retain recovery details if cleanup fails.
- Preserve existing installations and verify release source and assets with published checksums.

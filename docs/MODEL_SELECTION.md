# Task-aware model setup

The app recommends from a small reviewed catalog; it does not claim to find the best model on the internet. Cold-start selection uses task/input rules and measured hardware without running an LLM. Models are downloaded only by the explicit setup endpoint, using trusted Ollama pulls. Inference and installation share the Device queue.

## Reviewed catalog (2026-10-31)

| Artifact | Purpose | Download | Working-memory estimate at 8192 context | License |
| --- | --- | --- | --- | --- |
| qwen3:4b, Q4_K_M | General text, document and CSV planning | 2.5 GB | 6 GB plus OS headroom | Apache-2.0 |
| qwen2.5-coder:1.5b, Q4_K_M | Code explanation/generation; smaller text fallback | 0.986 GB | 3 GB plus OS headroom | Apache-2.0 |

Official sources: [Qwen3 artifact](https://ollama.com/library/qwen3:4b), [Coder artifact](https://ollama.com/library/qwen2.5-coder:1.5b), [Coder publisher model card](https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct), [Ollama API](https://github.com/ollama/ollama/blob/main/docs/api.md). The reviewed full manifest digests are in `lib/model-catalog.mjs`. Downloads verify the resulting manifest digest before readiness; tag drift fails rather than silently changing a task.

These are app resource estimates, not official minimum requirements or comparative quality benchmarks. Both artifacts are text-only. Code is returned as text, never executed. Images/audio/video, OCR and agent tool execution are unavailable. The supported local platform is currently Apple Silicon macOS. Runtime installation remains a separate prerequisite; missing runtime yields an actionable setup instruction, not a false successful install.

## Fit labels, the starter pick and bigger Macs

`lib/model-fit.mjs` labels every reviewed model for this Mac in plain words, from its catalog budgets and the measured memory and disk. These are estimates, not speed tests:

| Label | When |
| --- | --- |
| Runs well on this Mac | Total memory covers the working-memory budget plus 4 GB for macOS and apps, and enough memory is free now |
| Will run, but close other apps | Meets the minimum, but free memory is below the budget or total memory leaves under 4 GB of headroom |
| Too big for this Mac | Below the model's minimum system memory, or not enough free disk for the download (0.5 GB once installed) |
| Needs a Mac with Apple silicon | Not Apple silicon macOS |

`recommendModels` adds `fit`, `fitLabel` and `fitReason` to each candidate; a model labelled too big or unsupported is never compatible, so it is never selected. `/api/health` adds `starter` (one suggestion for first launch) and `catalogFit` (every reviewed model with its label). The welcome shows "We suggest … for this Mac" with the label, the reason and one setup button; the Models page lists the base models with their labels, and Setup details shows the label for each candidate.

There are no fixed memory tiers. One rule in `lib/mac-capability.mjs` decides what any Mac is offered, from its own specs and each reviewed model's declared needs, so a MacBook Neo with 8 GB and a Mac Studio with 512 GB go through the same arithmetic:

| Check | Rule | Today's values |
| --- | --- | --- |
| Chip | Apple silicon macOS only. Any Apple silicon chip counts; speed is not gated because it has not been measured. | — |
| Chat: offered | The Mac has at least the model's verified `minSystemMemoryGB`. | Qwen2.5 Coder 1.5B from 6 GB, Qwen3 4B from 8 GB |
| Chat: preferred | The model's working budget (`memoryBudgetGB`) fits in 62.5% of the Mac's memory, so macOS and open apps keep the rest. | 5 GB on 8 GB, 10 on 16, 15 on 24, 20 on 32, 40 on 64 |
| Chat: runs well now | `modelFit`: the budget fits in what is free now, with 4 GB headroom. | — |
| Tuning | No share and no bracket. The budget is the memory free when a run starts minus headroom for macOS (the larger of 1.5 GB and a tenth of total memory), and the run uses the strongest LoRA settings whose estimated peak fits it; a short trial run measures the real peak and steps down if needed (`lib/tuning-tiers.mjs`). A base is offered when the Mac's idle budget (total memory minus about 3 GB for macOS and the headroom) holds the base's smallest settings. | The 4B base's smallest settings (about 4.1 GB, an estimate) fit from about 9 GB of memory; the 1.7B base's (about 2.7 GB, an estimate) fit from about 8 GB, so an 8 GB Mac tunes the 1.7B when about 4.2 GB is free. Below about 8 GB nothing tunes |

The chat share and the tuning memory estimates are not measurements, and they are revised when memory is measured on real Macs. Memory is read from exact bytes when the Mac reports them, and a Mac that has not reported its memory is planned as an 8 GB Mac. A model the Mac lacks the minimum memory for is not compatible. The starter is the largest general text model that runs well and is preferred on this Mac, else the largest that will run. For other tasks the balanced and quality priorities add the memory budget of a preferred model that runs well to its score, so bigger Macs prefer bigger reviewed models; the speed priority keeps the smaller pick. When a bigger model is verified, its own measured numbers decide which Macs get it, with no other change.

`npm run simulate:macs` prints what each declared Mac, including every real configuration from the MacBook Neo to a 512 GB Mac Studio, would be offered, whether it can tune, with which reviewed base model and which settings. The profiles are in `test/fixtures/simulated-macs.mjs` and `test/fixtures/mac-profiles.mjs`; what the bigger placeholder models would mean on each Mac is checked in `test/model-tiers.test.mjs` with planning numbers, not measurements.

With today's two-model catalog every Apple silicon Mac with 8 GB or more gets Qwen3 4B as its starter ("Will run, but close other apps" on 8 GB). Its first-launch setup is the reviewed MLX chat download of the same base (`starterSetup:'chat'`). A larger starter uses the approved catalog install: the welcome requests a recommendation, checks that it selected the suggested model and that the approved byte limit is no larger than the size on the button, then posts that approval to `/api/models/install`.

Bigger models are listed as clearly marked placeholders (`placeholderCatalog` in `lib/model-catalog.mjs`: `verified:false`, `placeholder:true`, digest, sizes, budgets and license `null`): `qwen3:8b`, `qwen3:14b`, `qwen2.5-coder:7b` and `qwen3:30b-a3b`, plus MLX tuning bases `mlx-community/Qwen3-8B-4bit` and `mlx-community/Qwen3-14B-4bit` in `lib/model-tiers.mjs`. They fail closed: `catalog` holds only entries that pass `isVerifiedEntry` and whose manifest file in `lib/manifests/` hashes to the pinned digest, and `recommendModels`, `starterPick`, `catalogFit`, `catalogModel` and `reviewedManifest` each drop or refuse unverified entries again, so nothing can install, recommend, pick or download a placeholder, and the app behaves on every Mac exactly as without them. Promotion and the exact checks are in [bigger-models-verification.md](bigger-models-verification.md). `test/model-tiers.test.mjs` proves the exclusion and shows, for simulated 8–128 GB Macs and real configurations from the MacBook Neo to a 512 GB Mac Studio, which models would be offered once each candidate is verified (fixture values, not measurements); `test/model-fit.test.mjs` covers labels, low free memory, low disk and non–Apple silicon machines.

## Selection and saved identity

Inputs include actual attachment kind, request and speed/quality/download preferences. Available memory is estimated from macOS free + inactive + speculative pages; free memory is also reported separately. This is reclaimable capacity, not a guaranteed allocation. Disk budgets include staging/headroom. Model choice is deterministic: coding requests favor the coding specialist, general/document/CSV favor Qwen3, speed or tighter capacity may favor the smaller artifact. Constraints are checked again at installation. Missing or incompatible candidates return explicit reasons.

New task records pin artifact id, digest, runtime, quantization and 8192 context; older bindings retain their 4096 default. Every inference verifies the installed digest. Follow-ups retain their original model. New task selection does not mutate old tasks. Sales-tool training uses its reviewed Qwen3 MLX base.

Installation progress, failures, cancellation and cache reuse are real Device jobs. Cancelled downloads may leave Ollama partial cache for a later retry; no model is declared ready until digest verification. Models remain on disk until explicitly removed. GPU/model loading is serialized, and Ollama requests use zero keep-alive to release the model after each call. This trades reload latency for avoiding resident model overlap.

## Activity and optional shared catalog

Job `events` are persisted stage/status changes, not timed animations. Selection events are System actions; Planner/Evaluator/Trainer labels apply only to actual role invocations. Catalog version, source, model digest, receipts and job IDs belong in technical evidence.

No Supabase configuration or connector was present in this workspace. The default is **Built-in catalog / not synced**. An optional read-only adapter can use an already configured `LOCAL_LAB_SUPABASE_URL` and `LOCAL_LAB_SUPABASE_PUBLISHABLE_KEY` (with legacy `LOCAL_LAB_SUPABASE_ANON_KEY` fallback). It reads `local_lab_model_catalog` rows with `id,digest,version,enabled`; only enabled artifacts matching locally reviewed digests can be selected. HTTPS `*.supabase.co` only, bounded response, short timeout and explicit built-in fallback on failure. No projects/tables were created and no cloud synchronization was verified. No task text, documents, CSVs, weights, adapters or benchmark results are uploaded. Publishing benchmarks is not implemented.

## Bounded document synthesis

All extracted parts produce bounded source notes with page ranges and character offsets. A final answer reconciles notes across every part, rather than showing independent excerpts as a whole-document summary. Prompt input has a conservative UTF-8 byte cap within the 8192 context; overflow fails explicitly. Planning-only outputs are rejected with one bounded retry. Cancellation is checked between calls and before saving. Source notes and per-part answers remain available for review. Text extraction cannot see figures or scanned pages, and passing API checks alone does not establish factual accuracy.

## Actual acceptance evidence

On the measured Apple M5 / 32 GB Mac, a code request recommended `qwen2.5-coder:1.5b` while a document request recommended `qwen3:4b`. Device install job `898cc3fd-2f98-4f77-96fe-259d0404a01a` downloaded the reviewed coding artifact in 88.142 seconds. Task `0971cf4b-ce1b-4fd4-9188-b82d8a8a6d21` used that artifact and correctly explained that `[1,2,3].map(x => x * 2)` produces `[2,4,6]`; inference took 1.948 seconds. Task and result retained the actual full digest. A second install reused the verified cache; attempting its QLoRA recipe was explicitly rejected. This run used the then-pinned 4096 context; subsequent new tasks explicitly select 8192, while the saved evidence keeps its original setting.

Evidence: ignored `.local-lab/model-selection-acceptance.json`. This is one real execution smoke check, not evidence that the coding model is universally better. Unit scenarios for constrained memory/disk and incompatible modalities use declared simulated hardware and are not measurements of other machines. PDF quality evidence is maintained independently in `docs/PDF_SUMMARIZATION_ACCEPTANCE.md`; execution success must not be treated as factual certification.

### PDF acceptance boundary

The final bounded retest passed the short NASA Webb fact sheet's five independent fact groups using the complete source directly (task `76bd0d30-74ab-4d5c-a7f1-282974cca4c2`). The longer Landsat document remains **not ready**: job `e3933d9e-8267-4d16-85f6-177794ab826b` failed because a proposed evidence quote did not appear verbatim in its source. No long-document summary was saved as successful. Earlier hallucination/placeholder/length failures are preserved in the independent acceptance evidence. Source guards prevent known failures from being presented as success; they do not prove all possible summaries accurate.

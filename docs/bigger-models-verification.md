# Bigger models: what to verify on a Mac before promotion

Status: every candidate below is a **placeholder**. Nothing here has been checked yet. The registry and Hugging Face were not reachable from the machine that wrote this, so no digest, size, budget or license in this repository comes from them. Anything marked **unknown** must be found out on the Mac, not guessed.

Until a candidate is promoted, the app ignores it completely: it is not in `catalog`, so it cannot be installed, recommended, suggested as the starter or downloaded, and every Mac gets exactly what it gets today (`test/model-tiers.test.mjs` proves this).

## Where things live

| What | File |
| --- | --- |
| The rule for which Macs get a model or tuning base, from each Mac's specs | `lib/mac-capability.mjs` |
| Chat placeholders (Ollama) | `lib/model-catalog.mjs` `placeholderCatalog` |
| Tuning-base placeholders (MLX) | `lib/model-tiers.mjs` `tuningBases` |
| The verification gate | `isVerifiedEntry`, `installableEntry`, `isVerifiedTuningBase` |
| Reviewed manifests | `lib/manifests/<id with : replaced by ->.json` |

## Smaller reviewed tuning base (not a placeholder)

`Qwen/Qwen3-1.7B-MLX-4bit` (Qwen's own 4-bit MLX conversion) is reviewed for tuning on 8 GB Macs, separately from the bigger candidates below. Its revision `21457c6f51ed54a7c16e988c0844db973815c137`, license (Apache-2.0), file sizes and hashes were read from its Hugging Face page and API on 2026-12-12 and pinned in `lib/tool-artifacts.mjs` `smallTrainingModel`; `scripts/download-training-model.py --model qwen3-1.7b` fails closed if a downloaded file differs. What is still unmeasured: its training peak (`peakGB` in `lib/model-tiers.mjs` is the estimate from `lib/tuning-tiers.mjs`, about 2.7 GB at its smallest settings) and a full run on a real 8 GB Mac. On a Mac, check it with the same steps as an MLX tuning base below: download, a short trial run, and compare the measured peak with the estimate.

## Candidates

| Candidate | Size class (`paramsB`) | Macs it would be offered on with the planning numbers in `test/fixtures/mac-profiles.mjs` | Upstream card for context facts |
| --- | --- | --- | --- |
| `qwen3:8b` | 8 | 16 GB and up | `Qwen/Qwen3-8B` |
| `qwen3:14b` | 14 | 24 GB and up | `Qwen/Qwen3-14B` |
| `qwen2.5-coder:7b` | 7 | 16 GB and up | `Qwen/Qwen2.5-Coder-7B-Instruct` |
| `qwen3:30b-a3b` | 30 (total; about 3B active) | 48 GB and up | `Qwen/Qwen3-30B-A3B` |
| MLX tuning base `mlx-community/Qwen3-8B-4bit` | 8 | follows from its measured training peak | same as `qwen3:8b` |
| MLX tuning base `mlx-community/Qwen3-14B-4bit` | 14 | follows from its measured training peak | same as `qwen3:14b` |

There are no fixed tiers to change. Which Macs get a candidate follows from the numbers verification fills in (`minSystemMemoryGB` and `memoryBudgetGB` for chat, `peakGB` for a tuning base) through the one rule in `lib/mac-capability.mjs`. The planning numbers above are not measurements; The model-tiers tests check what they would mean on each real Mac (`test/fixtures/mac-profiles.mjs`). If measurements show the chat share there, or the tuning memory estimates in `lib/tuning-tiers.mjs`, are off, change them there and every Mac follows.

Unknown for all candidates: whether each Ollama tag still resolves (in particular `qwen3:30b-a3b`), which upstream release the tag points to today, the license text in the manifest, and whether the two `mlx-community` repositories exist under these names.

## Chat candidates (Ollama): steps for each

Run these for each tag, `<name>` and `<tag>` being for example `qwen3` and `8b`. Use a scratch Ollama store so nothing touches the app's models or your own:

```sh
# Terminal 1: a throwaway Ollama server with its own store
export SCRATCH=$(mktemp -d)
OLLAMA_MODELS="$SCRATCH" OLLAMA_HOST=127.0.0.1:11499 ollama serve
```

1. **Manifest and its digest.** Save the exact bytes the registry serves, then hash them:

   ```sh
   curl -sH 'Accept: application/vnd.docker.distribution.manifest.v2+json' \
     https://registry.ollama.ai/v2/library/qwen3/manifests/8b -o /tmp/qwen3-8b.json
   shasum -a 256 /tmp/qwen3-8b.json          # -> digest (64 hex, no "sha256:")
   python3 -m json.tool /tmp/qwen3-8b.json   # config + layers with mediaType, digest, size
   ```

   Fill: `digest`. Keep the file byte-identical (do not reformat it); it becomes `lib/manifests/qwen3-8b.json`.

2. **Download size.** `downloadGB` = (config size + every layer size) / 1e9, the same sum `modelBytes` makes:

   ```sh
   node -e "const m=require('/tmp/qwen3-8b.json');console.log([m.config,...m.layers].reduce((a,b)=>a+b.size,0)/1e9)"
   ```

   Also note the model layer size: that is `contextSpec.weightsGB` (in GB, /1e9).

3. **Confirm with Ollama itself.**

   ```sh
   OLLAMA_HOST=127.0.0.1:11499 ollama pull qwen3:8b
   OLLAMA_HOST=127.0.0.1:11499 ollama list            # ID = first 12 hex of the digest; SIZE ≈ downloadGB
   curl -s http://127.0.0.1:11499/api/tags | python3 -m json.tool   # full "digest" must equal step 1
   OLLAMA_HOST=127.0.0.1:11499 ollama show qwen3:8b --modelfile     # FROM blob = the model layer digest
   OLLAMA_HOST=127.0.0.1:11499 ollama show qwen3:8b                 # architecture, parameters, context length, quantization
   OLLAMA_HOST=127.0.0.1:11499 ollama show qwen3:8b --license
   ```

   Fill: `quantization` (expected `Q4_K_M`; confirm), `family` (`ollama show` architecture). If any digest differs from step 1, stop: the tag moved between the two reads; start again.

4. **License.** Read the license layer (`ollama show --license`) and the upstream model card's license. Expected Apache-2.0 for all four, but this is **unknown until read**; Qwen releases have used other licenses for some sizes. Fill `license` with the SPDX id only if the two agree; otherwise leave the candidate unpromoted and note it.

5. **Context facts.** From the upstream card and its `config.json` at a recorded revision: native context, `num_hidden_layers`, `num_key_value_heads`, `head_dim`. Fill `contextSpec: {maxContext, layers, kvHeads, headDim, weightsGB, source}`. For `qwen3:30b-a3b` also record the expert counts; whether `lib/context-window.mjs` sizes mixture-of-experts models correctly is **unknown** and needs a check.

6. **Memory under load.** The app has no per-model memory measurement for Ollama models; it reads whole-Mac memory in `/api/health` (`machine.availableMemoryGB`, from vm_stat). Measure with Ollama and the app's reading together, with other apps closed:

   ```sh
   curl -s http://127.0.0.1:4173/api/health | python3 -c "import json,sys;print(json.load(sys.stdin)['machine'])"   # before
   curl -s http://127.0.0.1:11499/api/generate -d '{"model":"qwen3:8b","prompt":"Summarize the history of the bicycle in 400 words.","stream":false,"think":false,"options":{"num_ctx":8192,"num_predict":600}}' > /dev/null &
   OLLAMA_HOST=127.0.0.1:11499 ollama ps          # SIZE and PROCESSOR (must be 100% GPU) while it runs
   curl -s http://127.0.0.1:4173/api/health | python3 -c "import json,sys;print(json.load(sys.stdin)['machine'])"   # during
   ```

   Repeat with a prompt near 8,000 tokens. Fill `memoryBudgetGB` with a conservative value at least the largest loaded SIZE seen plus working buffers (today's entries use 6 GB for a 2.5 GB model and 3 GB for a 1 GB model), `diskBudgetGB` (today equal to the memory budget, covering staging), and `minSystemMemoryGB` (today 8 for a 6 GB budget, 6 for 3 GB). Record the Mac model, total memory and macOS version next to the numbers. These describe that one Mac only.

7. **Promote.** In `lib/model-catalog.mjs` move the entry from `placeholderCatalog` into `reviewedEntries`, fill every `null`, set `verified:true` and `verifiedOn:'YYYY-MM-DD'`, delete `placeholder`, rewrite `reason` without "Placeholder", add the manifest from step 1 as `lib/manifests/<name>-<tag>.json`, and bump `catalogVersion`. Then:

   ```sh
   npm run check && node --test --test-concurrency=1 test/*.test.mjs
   ```

   `test/model-tiers.test.mjs` fails if a verified entry's manifest is missing or does not hash to its digest. Update its expectations for the newly real model. If the shared Supabase catalog is in use, add the row there too (`id`, `digest`, `version`, `enabled`); it accepts only ids and digests already in the local catalog.

8. **Run it in the app.** Start the app, check the 32 GB+ Mac now gets the model in Setup details and as the starter where expected, approve the download, let it verify, and run one real chat. Remove the scratch store afterwards: `rm -rf "$SCRATCH"`.

## Tuning bases (MLX): steps for each

Promoting a tuning base is **not data-only today**: the tuning pipeline (`lib/tool-artifacts.mjs` `trainingModel`, `scripts/download-training-model.py`, `scripts/finetune-worker.py`) is built around the one reviewed Qwen3-4B base. The data below is needed first; the code change is separate work.

1. **Repository and revision.**

   ```sh
   curl -s https://huggingface.co/api/models/mlx-community/Qwen3-8B-4bit | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['sha'],d.get('cardData',{}).get('license'))"
   ```

   Fill `revision` with that 40-hex commit. Unknown: whether the repo exists under this name.

2. **Files at that revision**, with sizes and hashes in the shape `trainingModel.files` uses (`sha256` for LFS files, git `blob` id for small files):

   ```sh
   curl -s "https://huggingface.co/api/models/mlx-community/Qwen3-8B-4bit/tree/<revision>?recursive=1" | python3 -m json.tool
   ```

   `oid` is the git blob id; `lfs.oid` is the SHA-256 and `lfs.size` the size. Sum the sizes for `downloadGB`.

3. **License and provenance.** Read the repo card and the base model it converts (`Qwen/Qwen3-8B`): license (expected Apache-2.0; unknown until read), conversion details, quantization (4-bit; group size unknown). Record attribution and revision as AGENTS.md requires.

4. **Memory while tuning.** After the pipeline supports the base, run one tuning job in the app on the Mac; the worker reports `peakMemoryBytes`. Fill `peakGB` conservatively from it, in GB, for the base's smallest settings (for the 4B base, `MINIMUM_PEAK_BYTES` in `lib/tuning-tiers.mjs`, about 4.1, an estimate). Which Macs can tune it then follows from the idle tuning budget in `lib/mac-capability.mjs`.

5. **Promote** in `lib/model-tiers.mjs` `tuningBases`: fill `revision`, `license`, `peakGB`, `verifiedOn`, set `verified:true`, delete `placeholder`.

## Fields to fill, per chat candidate

| Field | From step |
| --- | --- |
| `digest` | 1 |
| `downloadGB`, `contextSpec.weightsGB` | 2 |
| `quantization`, `family` | 3 |
| `license` | 4 |
| `contextSpec` | 5 |
| `memoryBudgetGB`, `diskBudgetGB`, `minSystemMemoryGB` | 6 |
| `verified:true`, `verifiedOn`, remove `placeholder`, manifest file | 7 |

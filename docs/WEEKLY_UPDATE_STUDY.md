# Weekly update teaching and reuse

Follow-up: [a revised source-preserving workflow passed a new three-week reuse test](WEEKLY_UPDATE_REUSE.md). The original failed results below remain unchanged.

The conversation can now save a writing guide and reuse it after restarting the Mac app. The measured writing quality did **not** earn automatic reuse: all three approaches failed the frozen eligibility rule. The unchanged model preserved facts best, but largely repeated the notes. Saved instructions and the trained adapter introduced factual errors. No adapter was promoted.

## Implemented experience

In **Conversation**, provide examples, request a draft, and correct it. **Save writing style** summarizes the teaching and corrections into a visible, persistent guide. **New update with this style** sends fresh notes with that guide and excludes previous project facts; subsequent revisions use only the new update's conversation segment. Reopen the conversation through **Recent work** after quitting and reopening the app.

Saving is an explicit local queued model operation. The guide, source-turn identifier and save time persist with the conversation in Terse. Existing parent checks, admission serialization, failed-job retry and turn-ID replay protection apply; replay protection also checks the operation mode. Style saving and fresh-note submission are disabled while work is running. The guide is generated text and should be reviewed. It is saved instructions, not weight training.

The first actual native build rejected the teaching request with “Describe a picture or an email reply, or attach a CSV.” The existing uncommitted source already supplied general conversation. This change extends that source rather than replacing it. A second blocker appeared in the real local readiness check: the model emitted a valid JSON string instead of `{text: ...}`. The conversation now normalizes a JSON string to bounded text, retaining validation and readiness checks.

## Frozen experiment

Fictional lead Mara Chen teaches weekly project updates using Cedar examples. An independent agent authored two unseen Harbor weeks and a rubric before generation. No Harbor notes entered training, validation, examples or prompt revisions. Outputs were scored under anonymous labels P/Q/R before those labels were mapped back to methods. Any preference is **simulated**, not a human user judgment.

The rubric scores facts /5, owners /5, dates and uncertainty /5, correction /2, and style /4, with unsupported claims counted separately. Reuse requires zero unsupported claims, full facts/owners/correction, and at least 3/4 style. Style asks for a headline, Shipped / Risks / Next in order, concise bullets without conversational framing, and at most 150 words. The concrete correction is to attach “date not set” to the task with no agreed deadline, never invent a date or replace a supplied tentative target.

Evidence is in [dist/weekly-style-study](../dist/weekly-style-study/): frozen fixtures and hash, raw native accessibility trees, persisted turns/jobs, saved guide, anonymous outputs, model/config identities, timing, token audit, queue-exclusion proof and cleanup checks. These generated results remain local and ignored by Git; do not commit weights or private runtime logs.

## Native-window journey

All teaching, drafting, correction, saving, opening Recent work, and requesting new updates occurred through the **native macOS accessibility controls** in the actual packaged WKWebView. Completion and durations below come from the **service's persisted job timestamps**. Raw accessibility trees confirm the visible controls and drafts. No Chrome session or standalone web-interface simulation was used.

| Operation | Queue admission to stored completion |
|---|---:|
| Initial teaching response, including readiness checks | 10.079 s |
| First draft from teaching-week notes | 5.454 s |
| Apply “date not set” correction | 5.640 s |
| Save writing guide | 8.042 s |
| New held-out week A | 6.554 s |
| Quit, reopen, then held-out week B | 6.783 s |

The scripted end-to-end interaction, including text entry and result polling, took 6.293 s for the first draft, 6.192 s for correction, 8.421 s for saving, 7.560 s for week A and 7.631 s for week B. These are not human typing times or streamed-token measurements. Two earlier failed readiness attempts took 5.270 and 3.580 seconds; they are retained in the evidence.

The stored guide matched byte-for-byte after restart, and week B was requested without repeating instructions. **Persistence passed; correction application did not consistently pass.**

| Native draft | Score /21 | Critical unsupported claims | Unique edits needed |
|---|---:|---:|---:|
| Week A | 17 | 2 | 2 |
| Week B after restart | 18 | 2 | 4 |

Week A attached Leila's follow-up to the timezone failures instead of SSO, and added “Date not set” to Omar's dated pilot target. Week B lacked a headline, introduced an approval condition for the pilot, applied “date not set” to that dated target rather than Mara's undated decision, and placed completed documentation under Next. The saved guide existed, but neither native draft earned reuse.

## Controlled local model comparison

All three methods used the same frozen unseen notes, same general system instructions, greedy decoding, and a 512-token output cap. The base model received no style guide. The instructions method received the exact guide saved by the native flow. The adapter received no guide: it learned from three corrected example pairs; the fourth pair was validation only. This controlled comparison ran through a **service/controller harness**, not the native UI, and therefore its latency and scores are reported separately from the native journey.

Model: `mlx-community/Qwen3-4B-4bit`, pinned revision `4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25`, Apache-2.0. The actual Apple M5 Mac has 32 GB memory. Training reused the app's verified Python/MLX runtime and existing `finetune-worker.py` training function: rank 8 QLoRA, 8 layers, 40 iterations, batch 1, learning rate 0.0001, seed 7, maximum sequence 1024. The token audit found 199–205 tokens per example, so no target was truncated. The audit was corrected after the run to count token IDs rather than tokenizer dictionary keys; it did not retrain or alter outputs. The adapter contains **1,966,080 nonzero LoRA-B parameters**, with its SHA-256 recorded.

| Method | Week A /21 | Week B /21 | Unsupported claims A/B | Edits A/B | Earned reuse |
|---|---:|---:|---:|---:|---|
| Unmodified model (Q) | 18 | 18 | 0 / 0 | 3 / 3 | No |
| Saved instructions (R) | 14 | 15 | 1 / 3 | 3 / 6 | No |
| Locally trained adapter (P) | 17 | 16 | 1 / 1 | 4 / 5 | No |

**Simulated preference: unchanged model**, solely for factual fidelity. It copied the notes without the requested headings/bullets or exact correction wording. Instructions misassigned the SSO deadline, omitted an owner, invented Ravi's completion date and treated finished documentation as pending. The adapter changed Harbor to “Catalina” and asserted Mara's coordinator was already chosen. Both taught approaches regressed factual fidelity. All methods tie on the final reuse decision: none qualifies.

Edits are distinct textual fixes, not the sum of overlapping rubric deductions. Adding the section structure is one edit; converting prose to bullets is another. The independent reviewer also counts moving completed work into Shipped as an editorial edit even when the frozen style score has no separate section-membership point.

| Method | Model load | Week A generation | Week B generation | First text A/B |
|---|---:|---:|---:|---:|
| Unmodified | 0.408 s | 3.130 s | 3.437 s | 0.530 / 0.562 s |
| Instructions | 0.400 s | 3.000 s | 3.765 s | 0.900 / 0.860 s |
| Adapter | 0.451 s | 3.059 s | 4.102 s | 0.551 / 0.586 s |

Generation timings exclude model load. Both weeks share one loaded model per method. Full subprocess wall time for the pair was 7.724 / 7.909 / 8.405 seconds respectively. Training alone took **44.539 seconds**; training plus all six evaluations took **68.577 seconds**, excluding fixture preparation and artifact verification. A two-note study is small and order was fixed; these timings do not establish a general performance ranking.

## Setup, queue and verification

This run used a **clean conversation store with copied, verified cached model/runtime files**. No weights were downloaded: new download bytes/time were zero. Cache copying and the source update were not separately instrumented and are not included in the draft timings. Native package builds took 6.69 and 6.27 seconds of Swift build time, excluding packaging.

Historical cold-install context remains separate: [the prior fresh-install measurements](../dist/everyday-7ce4117/fresh-install-timings.json) recorded 49.204 seconds to the workspace, 385.257 seconds from text submission to setup completion, and 409.334 seconds from submission to first email draft. Those are prior email/setup measurements, **not** a newly measured cold weekly-update run.

The native flows used the app's existing worker and Device queue. The offline study stopped the native app, started only its actor service, and acquired the same persistent Device reservation for all inference/training. A second reservation returned null while training was active. It never held one reservation while waiting for another. The study finished and released its reservation; the actor process group was stopped. An immediate cleanup socket poll preceded listener shutdown; a later process and socket check confirmed all three service ports closed. Both observations are retained. Native app and task-owned model processes were confirmed gone. No Chrome browser was launched.

Verification: JavaScript static checks passed; all **83 frontend tests** passed, including a new persisted-guide/fresh-note/running-job check. Four targeted backend checks passed for fresh-note isolation, revision boundaries, bounded JSON-string responses, cancellation, retry and existing email continuity. The actual native run exercised failed attempts, a corrected retry, saving, restart and subsequent real inference. The local study verified base-file fingerprints, recorded adapter identity, and measured actual changed weights. Existing uncommitted work was preserved; packaging used an isolated temporary Git snapshot. The tested native package's source snapshot is `561841065eda70fa46c5bda0342cc6ad5a107517`; subsequent changes were test/report and study-audit code, not product behavior.

The next quality experiment should use a newly frozen holdout if prompts, guide extraction, training data or model choice change. These observed failures must remain part of this experiment rather than becoming tuning examples for a revised score on the same notes.

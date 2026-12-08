# Writing preferences and email voice — December 7, 2026

This follow-up fixes the three issues found after [weekly-update verification](WEEKLY_UPDATE_REUSE.md). It preserves the earlier unsuccessful freewriting study in [WEEKLY_UPDATE_STUDY.md](WEEKLY_UPDATE_STUDY.md). Generated evidence is in `dist/writing-preferences-email-voice/` (ignored local artifacts).

## Implemented and verified

- Current structured notes take priority over correction detection in both the regular composer and **New update with this style**. Native submissions of Maple notes containing “Inez owns the materials deadline: date not set” produced Maple, without Cedar facts.
- “The May 12 launch is confirmed. No date changes are planned” remains unchanged. A separate genuinely undated deadline gets the requested annotation. Explicit preferences are reversible: **Stop adding that phrase** disables it, a quit/reopen preserves that choice, and **Use date not set for missing deadlines** enables it again.
- **Use a saved writing guide** starts a conversation with a guide and empty project context. **New conversation with this guide** does the same from an existing conversation. Stable guide IDs select the newest saved preferences. Guides predating this change can be selected; the 40-turn limit remains. Tests cover importing a guide from a conversation at that limit; native checks cover legacy reuse, restart, reversal, and a fresh Ash conversation without Pine facts.
- Email conversations can save a style and explicitly edit **Writing preferences**. The cold local model tried to save a complete email as a guide. That observed failure now produces an actionable error rather than saving the draft. The same check rejects old email-body guides on reuse. This is a bounded heuristic, not a proof that arbitrary guide text contains no project facts.

All native submissions used the packaged Mac application's WKWebView and accessibility controls. Service snapshots supplied exact job timestamps and persisted-state assertions. No Chrome session was launched. The native disclosure helper initially reported success without opening HTML disclosures; clicking their accessibility-reported coordinates resolved the harness issue. Text input was verified before subsequent submissions, with slower input after an automation mismatch.

## Fresh-install native email simulation

Fictional author Rowan taught short, warm, direct emails with a named greeting and “Thanks, Rowan.” The isolated profile began without a runtime, model, actor cache, npm cache, or Hugging Face cache. The cold package was snapshot `6e27927a0819cfc8b7322590be695b057ee8232a`; the recovery/fix verification package was `edbec29ce3d59058aae84dcf1ceb84fd6868d229`. These are temporary local packaging snapshots, not commits integrated into the working branch.

| Measurement | Time | Source |
| --- | ---: | --- |
| Launch to usable workspace | 46.5 s | Native window |
| Model/runtime setup through selection | 231.1 s | Service events, from first admission |
| Download reached 2,263 MB | 230.1 s | Service event, from first admission; overlaps component setup |
| Initial content checks | approximately 15.7 s | Service events |
| Actual first drafting stage | 6.7 s | Service events |
| Launch confirmation to first visible draft | **301.9 s (5m 02s)** | Native window |
| Follow-up revision, stored / visible | 7.3 / 8.0 s | Service / native window |
| Exact manual voice save | 0.4 s | Native submission to service completion; no inference |
| Fresh conversation using saved voice | 22.6 s | Native submission to service completion, including checks |

Intervals overlap and must not be added together indiscriminately. Earlier cold email evidence was 459 seconds including 385 seconds of setup; this single run does not establish a code-driven speedup because download conditions vary. Earlier warm weekly drafts took 9.2–12.8 seconds. These new native weekly requests took approximately 5.6–10.4 seconds to storage.

The first cold draft preserved Mia, Tuesday, Oak Studio, WS-92 and the connector question, and used the requested sign-off. Changing Tuesday to Thursday preserved the remaining facts. One teaching example was partly dropped by native automation; the actual request and mismatch are retained in `cold-timings.json`. The explicit voice instructions and current-email facts were intact. Subsequent requests were checked for exact entry.

Automatic style extraction failed: it returned the Mia email itself. After the guard rejected a repeat attempt, the user entered exact preferences and saved them through the native editor. A fresh Oren conversation preserved its own facts and contained no Mia/Oak/WS-92 leakage. However, its draft echoed “Ask which access pass you need. Do not promise a pass.” and used “Hi Oren.” This needs at least a greeting edit, a question rewrite, and removal of the instruction. Persistence success is not email-quality success.

## Controlled unseen-email comparison

The independent assessor authored three held-out briefs and one recipient-change revision before seeing model outputs. Training and prompt inputs were frozen before the briefs were revealed. The training set contains six fictional examples and two validation examples. Training hash: `c8800d37400d2ebb5dd0c16e92b3044d462898e7d2fee75c696a4e655a6580ff`. Holdout hash: `0a581c7b0b790175b219cfd12087ac0fcbe43c673542f9fc1968bb9bc309a1a9`.

All conditions use the same downloaded local model, unseen briefs, deterministic decoding and 512-token output limit. Saved instructions use the exact author-entered voice, not the failed automatic extraction. The adapter uses 60 iterations, rank 8, eight layers, batch size 1, learning rate 0.0001, seed 7 and 1,024-token training sequences. A token audit checks that no training targets are truncated. All inference/training runs serially under the app's Device reservation. No held-out tuning is performed.

The comparison is a **service harness measurement** of raw generation. Its follow-up uses conversation history and the same base system; it does not run the native email pipeline's specialized edit and review passes. Do not interpret its generation timings as native end-to-end timings. Adapter training and selecting that adapter for a voice conversation are not currently exposed by this Mac conversation interface.

The fixed reuse gate requires all four outputs to preserve facts, owners, dates and uncertainty, carry the requested recipient correction, and follow voice without edits. Preference judgments are simulated, not user research.

The pinned model was `mlx-community/Qwen3-4B-4bit`, revision `4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25`. The adapter contained 1,966,080 nonzero LoRA-B parameters after training, confirming that the comparison used changed weights.

| Condition | Model load | First text, initial drafts | Complete generation, initial drafts | Recipient revision | Additional training |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default model | 0.43 s | 1.01–1.05 s | 2.68–2.96 s | 3.00 s | None |
| Saved instructions | 0.40 s | 1.24–1.27 s | 3.20–3.41 s | 3.68 s | None |
| Trained adapter | 0.50 s | 1.04–1.08 s | 3.38–14.15 s | 4.23 s | 115.36 s |

The adapter's 14.15-second output hit the token limit and was invalid JSON; that timing does not represent a usable draft. Total controller phase times, including process startup, were 13.02 seconds for default inference, 14.80 for instructions, 115.36 for training, and 27.13 for adapter inference. Setup/download costs are reported separately above.

### Blind assessment and reuse decision

The independent assessor received anonymized conditions P/Q/R, with the mapping withheld until scoring finished. P was saved instructions, Q the adapter, and R the default model. Its exact rubric, outputs and assessment are saved with the evidence.

| Approach | Required facts preserved | Required edits: A / B / C / revision | Unsupported claims | Earned reuse |
| --- | ---: | --- | ---: | --- |
| Default model | 19/25 | 2 / 2 / 4 / 4 | 0 | No |
| Saved instructions | **24/25** | **0 / 1 / 0 / 0** | **0** | No |
| Trained adapter | 17/25 | 5 / 3 / 3 / 3 | 4 | No |

**Simulated preference: saved instructions are closest; none qualifies for automatic reuse.** Their only required held-out edit is naming the Finch archive in B. They pass the taught voice rules and fully carry the Nadia-to-Talia correction. The default model lacks the requested closing throughout and omits project identities/explicit undated status; it also weakens Devin's specific action. The adapter regresses, including repetition/truncation, omitted or obscured facts and unsupported sequencing. Its first output needs a delivery repair as well as content repairs. No output receives a penalty for literal newline escapes: numerical inspection confirmed real line breaks in all valid JSON-decoded texts.

All three tie on failing the strict reuse gate, but they do not tie on usefulness or required editing. This small six-example adapter experiment is evidence against deploying this particular adapter, not evidence that local training can never help. The native email recovery draft also required edits despite correct guide persistence. No held-out-driven prompt or training retuning was done to improve these reported results.

### What the Mac user can do today

Teach with examples, request a draft, correct it, save or explicitly edit preferences, quit/reopen, choose an existing guide, and start a conversation with clean project history are available in the Mac interface. Automatic voice extraction can fail and now offers the explicit editor as recovery. Running this controlled voice-training comparison, choosing its trained adapter for these email conversations, and obtaining the blind rubric assessment required the service/development harness. They are not claimed as native user features.

## Verification and release scope

Ten targeted writing/guide/admission regression tests, two email/style integration fixtures, 84 web tests, and static JavaScript checks passed. Native evidence includes both composers, confirmed and missing dates, preference reversal across restart, legacy guide reuse, manual voice saving and clean new conversation context. The 40-turn source case is covered at the admission/UI test layers rather than by typing forty native turns.

Existing checkout changes are preserved. Branch integration and signed, notarized distribution remain on the release backlog. Test packages are locally ad-hoc signed.

Cleanup verification found both task-owned native apps closed, ports 4174/7101/11436 closed, and no remaining task-owned runtime processes. The study controller exited and its actor port closed. No personal browser or profile was used.

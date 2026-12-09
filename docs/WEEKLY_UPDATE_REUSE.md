# Reliable weekly-update reuse: follow-up verification

**The revised workflow earned reuse in the three-week held-out simulation.** An independent reviewer found zero missing or altered facts, zero unsupported claims, and zero required factual or editorial edits in all three drafts. Each draft followed a real native-app quit and restart without repeating the teaching instructions. This is a simulated judgment for the supported format, not evidence that arbitrary writing tasks are reliable.

The [first study](WEEKLY_UPDATE_STUDY.md) remains a failed reuse experiment. Its unchanged model, saved instructions and adapter results are not overwritten or rescored. This follow-up changes the writing workflow, not the model weights; no adapter was promoted.

## What changed

The earlier guide summary dropped taught requirements, while free rewriting changed project names, owners, dates, completion states and uncertainty. The weekly recipe now:

- Saves the exact user teaching and correction text alongside a small, explicit format: headline, Shipped / Risks / Next, bullet points and a word limit.
- Asks for a title followed by one complete note per line, with each note's owner and any dates. The original wording stays intact.
- Uses the local model only to assign each note to a section. Every note must receive one valid label. Invalid coverage retries once, then reports an error instead of publishing a partial draft.
- Builds the update from the original notes. The learned “date not set” correction is appended only to the same note that explicitly states no agreed or replacement deadline. Tentative targets and withdrawn dates remain verbatim.
- Refuses to silently truncate facts to meet a word limit. It reports the actual count and asks for shorter notes.
- Offers **Notes used** and **Copy update** in the conversation. **New update with this style** omits previous weeks' facts. Saved conversations retain their teaching when recipe checks need to run again after an update.

The supported weekly format is deliberately narrow. It organizes concise source notes; it does not promise arbitrary paraphrasing, summarization, custom headings, or automatic factual edits. To change facts, supply revised notes. Other writing styles retain the existing general-conversation path. Source-preserving output can retain slightly redundant wording rather than risk changing meaning.

## Evidence and independence

A separate agent authored three new fictional weeks for Ada Nwosu's Juniper project and froze the rubric before implementation testing. The implementing agent did not view their contents until the implementation was frozen. They contain failing and subsequently completed tests, an unshipped scheduled release, conditional pilot targets, changing owners, withdrawn dates and tasks without deadlines.

Frozen fixture SHA-256: `aa96e1630e50700ff883c76bd0f63866f2b7aafa55b886655bf0b42f2979f71a`.

Tested package snapshot: `6022a46eab56b258c998594c84fa87278d2d4377`. Product-source hashes were recorded before opening the test notes and matched after all evaluations. No held-out note was used to change prompts, parsing, training or implementation.

The local evidence directory, `dist/weekly-style-v2/`, contains frozen notes/rubric, exact implementation hashes, native accessibility trees, saved tasks and jobs, outputs with source-to-section mappings, timings, independent review and cleanup results. Generated evidence and packaged binaries remain ignored local artifacts. The evidence excludes model weights and runtime credentials.

## Native journey and reuse gate

The same first-time development conversation supplied an example, requested a draft, corrected missing-deadline wording and chose **Save writing style**. Then, for **each** held-out week, the harness launched the actual signed Mac app, opened the conversation from Recent work, selected **New update with this style**, pasted only the new notes, and quit normally afterward.

All interactions used the **native window's accessibility controls** and its packaged WKWebView. The **service** supplied persisted job timing and saved-state evidence. No standalone browser interface or Chrome session was used. The original guide, including the verbatim correction, matched exactly after each restart. Source coverage matched every input note exactly.

The unchanged gate required all three weeks to preserve every fact, owner/date association, completion/planned/blocked state, condition, replacement and withdrawal; zero unsupported claims; the exact missing-deadline phrase on the right task; the taught format; and at most one nonfactual editorial edit per week. No averaging could rescue a failed week.

| Week | Facts and associations | Unsupported claims | Correction retained | Required edits | Result |
|---|---|---:|---|---:|---|
| A | All preserved | 0 | Mei's recovery documentation | 0 | Pass |
| B | All preserved | 0 | Niko's load testing, after owner and date changes | 0 | Pass |
| C | All preserved | 0 | Suri's rollback instructions | 0 | Pass |

The independent reviewer accepted the section placement of mixed-status notes. In week B, completed encoding fixes provide context for an explicitly upcoming, unshipped export release under Next. Splitting it would be optional polish. The reviewer assessed draft contents independently; the separate native harness verified the actual restart procedure.

**Simulated decision: reuse this source-preserving workflow for the tested weekly format.** Unlike the initial study, this conclusion meets the frozen content criteria, not just persistence or test-suite completion.

## Measured time

| Operation | Queue admission to stored completion | Submit to observed completion |
|---|---:|---:|
| Teaching acknowledgment and initial model checks | 6.226 s | 6.668 s |
| First development draft | 8.643 s | 8.783 s |
| Apply the concrete correction | 8.858 s | 9.084 s |
| Save the exact guide | 1.068 s | 1.312 s |
| Held-out A after restart | 8.777 s | 9.177 s |
| Held-out B after restart | 12.480 s | 12.816 s |
| Held-out C after restart | 11.843 s | 11.987 s |

Observed completion includes native submission and service polling, but excludes scripted text entry. The accessibility tree was then captured. Restart to the usable workspace took 3.551, 3.551 and 3.502 seconds. These are warm-cache results, not first-install measurements or human task-time estimates. The local classifier is not faster than the first study's free-writing path; factual reliability is the improvement.

The same verified `mlx-community/Qwen3-4B-4bit` model, revision `4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25`, ran on the Apple M5 Mac with 32 GB memory. Runtime and weights were already cached: new download time/bytes were zero. No new training occurred. Swift compilation took 6.26 seconds; packaging/source update time was not separately instrumented. Prior cold-install costs stay in the [original study](WEEKLY_UPDATE_STUDY.md#setup-queue-and-verification) rather than being folded into draft timing.

## Verification and limits

All model calls used the existing conversation worker and its Terse Device reservation. No extra inference queue or cloud model was introduced. The prior queue-exclusion evidence remains applicable because queue admission/reservation code did not change. The native app and model workers exited, and ports 4174, 7101 and 11436 were confirmed closed after the last run.

JavaScript static checks passed, all **83 frontend tests** passed, and **eight targeted backend checks** passed. Coverage includes immutable source facts, missing-date variants, preservation of tentative/withdrawn dates, total-note coverage, overlong-input failure, malformed-label retry, cancellation, fresh-note isolation and existing conversation continuity. A development harness race attempted to type before the UI enabled the composer; the harness was fixed to wait for enabled controls. The app itself was not changed in response, and all held-out runs used the corrected harness.

The user's uncommitted checkout was preserved. Packaging used a separate temporary snapshot rather than committing or resetting the checkout. The tested product code stayed frozen throughout held-out evaluation; only tests, evidence and documentation were finalized afterward.

Three synthetic weeks cannot establish universal reliability. Section assignment remains model-dependent, missing-deadline annotation covers explicit supported wording, and the recipe expects complete notes with clear associations. The evidence supports reuse under these stated constraints. Future changes to the recipe need new held-out notes, with this round preserved as recorded.

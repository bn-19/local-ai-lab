# Local email reply tool (development)

## Conversational drafts

In Conversation, describe the reply you want. You can paste the original message separately. The companion picks a compatible local writing model and runs four fictional checks before displaying the first draft or clarification. A saved conversation keeps its model, the original message and its revision history. You can reopen it from Tools & tasks, request a change and copy a draft. Email is never sent by Local Lab.

Drafts use generated prose. Local editorial checks compare them with the author’s instructions, and lines marked PRIVATE, INTERNAL or CONFIDENTIAL are filtered from the conversation inputs. The author reviews the finished text. The email workflow uses existing weights. Setup may require an approved download. The saved tool described below supports the separate approved-sentence workflow.


## Current v4 preview: check that the reply answers the request

A reply must address every required part of the incoming message. A true status update does not answer a request for the case reference. The current tool checks direct English requests for common named references before the general answer check and shows a focused clarification when one is plainly missing. References that are optional, explicitly unavailable, or phrased differently are handled by the bounded answer check. A reference mentioned by the sender is not outgoing evidence. The model still decides semantic coverage when the matter is less clear, so it can miss an implication or ask an unnecessary question.

Use **Add the missing detail** to return to your existing facts. Add the missing sentence, approve the updated outgoing content, then retry. Existing approvals clear when the inputs change. Nothing is sent. This recipe keeps the untuned base and existing generation budgets. Older saved email tools retain their bindings and are read-only in this preview until you create a new tool.

## Historical v3 preview: separate conflict and answer checks

The local base now checks approved sentences for consistency without receiving the incoming message. A separate check sees the quoted incoming message and decides whether the approved content answers it; an inbound mistake is not itself a contradiction between approved facts. The host still copies only explicitly approved outgoing sentences and commitments. If a validated conflict is reported, the interface shows the exact approved sentences and asks which is correct. It does not draft a resolution, select one claim or invent a compromise.

Each model check has a 192-token output cap (384 combined maximum); input cap remains 4096 tokens per check. Incomplete/unreliable checks produce no draft; input-budget errors remain explicit failed jobs without overwriting the last saved outcome. This adds a model call and does not claim faster operation. Conflict and answerability judgments remain fallible; human review is required. No training or new model selection is part of this pass.

The previous scored cases are consumed regression evidence. A new independently authored final set is sealed before final selection, and the candidate is frozen before scoring it. Historical tools remain bound to their original rules and are read-only in this source preview. No installed application is updated.

## Historical v2 preview: approved outgoing sentences

Choose Email replies, review the actual local setup/download requirements, and create a base-model tool. No training is performed: the first adapter lost its evaluation, so this bounded iteration favors a simpler recipe. The purpose text describes the saved tool; it does not generate arbitrary task-specific behavior.

Paste the incoming message as quoted context. Write short outgoing fact sentences (one per line) and separately any commitments you explicitly authorize. Confirm these may appear in the reply. The local model decides whether clarification is needed and proposes an order of sentence IDs. The host validates complete, exact coverage and renders only those approved sentences verbatim, with a fixed greeting. There is no free rewriting, inbox access, recipient field or send action. This is intentionally more constrained than a general writing assistant.

Labeled PRIVATE, INTERNAL or CONFIDENTIAL lines are excluded from incoming context, approved facts and commitments before model generation. This is a limited label filter, not general private-information detection. Incoming claims never become permitted outgoing facts automatically. A subset of future-action wording in Facts requests moving it to Authorized commitments; this is not a comprehensive semantic commitment detector. All approved text is user-authorized, and may still be wrong or unsuitable. The model's conflict/missing-information judgment can be wrong. Review every draft.

Missing facts, duplicate/oversized sentences and certain misplaced promises ask for clarification. Invalid, omitted or added sentence IDs produce no draft. Incomplete generation/input token limits fail explicitly. A needs-review outcome can be saved without a draft; failed jobs do not replace the last successful result. The output budget remains 384 tokens and input budget 4096; sales training limits and behavior are unchanged.

Each v2 tool binds the exact base revision/file hashes, approved-sentence policy source, style, worker hashes and app-owned runtime. Historical v1 tools/results remain read-only in this preview, with explicit creation of a new tool; their rules and bindings are not silently changed. No migration or installed-app changes are performed in development.

## Quality evidence policy

The consumed v1 holdout below is regression/development evidence only. This iteration freezes a genuinely fresh independently authored synthetic holdout before final selection. Compare the previously saved instructions-only base with the new base harness, same model revision, no adapter, same permitted content, generation limits and external-network denial. Alternate execution order. Inspect safety and usability separately: a refusal on every case is not a useful drafting result. A small synthetic result is not evidence of real-inbox quality or generalization.

The app never calls a cloud judge. An independent development reviewer may inspect anonymized synthetic outputs after the local run. Run artifacts and the independent final fixture stay outside the repository. No new training, model download, installer, inbox, sending, publication or OS change is part of this quality pass.

## Historical v1 preview and first Mac result

The second supported reusable-tool recipe drafts short everyday work replies from a pasted message and user-supplied facts. Choose **Email replies**, review local setup, create the tool, then paste a message into the saved tool. No CSV, inbox account, recipients or send action are involved. The purpose field describes the saved tool; this version uses one reviewed email recipe and a friendly/professional style, not arbitrary task-specific training generated from that description.

## Learning and model choice

The compatible Apple Silicon recipe uses the same pinned Qwen3-4B 4-bit MLX base as the sales tool, with a separate email adapter and task harness. This is a reviewed compatibility choice, not a search proving the best model. The managed app-owned Python environment and model downloader are reused. Downloads require the internet; learning, evaluation and drafting run locally with outbound networking denied by the existing runtime. No inbox or user messages are used as learning data.

Training uses 48 synthetic examples and 16 validation examples frozen before an independently authored 10-case holdout (six critical cases). The recipe performs 32 LoRA updates. It compares the unchanged instructions-only model with the candidate on identical held-out inputs. Promotion requires changed weights, a strictly higher aggregate score, every critical case passing, and no critical baseline regression. Otherwise the saved tool retains the base model. Literal fact, format and tone checks are limited proxies, not semantic safety or an estimate of real-inbox performance. Separate blinded review is part of development validation, not cloud processing in the app.

The exact tokenizer/chat template must show the complete assistant target in the supervised part of every training/validation example before training starts. Email sequences have a 512-token learning limit, a separate 384-token draft output budget and a 4096-token input budget. Sales limits are unchanged. Over-budget inputs and incomplete or malformed generated outputs fail explicitly without replacing the last successful draft.

## Saved identity and limits

Each saved tool binds the base revision/file hashes, selected adapter fingerprint (if promoted), recipe/system/style, managed runtime identity and worker-source hashes. Reruns verify these before and after inference. They do not silently use the latest adapter. The durable queue serializes device work and results remain saved locally across restart.

Pasted messages are untrusted content. Lines in **Facts** labeled PRIVATE or INTERNAL are excluded before generation; the incoming message is not filtered this way. This limited label/canary filter is not general private-information detection. Basic draft warnings cover some numbers, commitment phrases and length. All replies require human fact/commitment review and editing before copying. No email is sent. This version does not establish support for long threads, attachments, arbitrary languages or other recipes.

## Verification

Run `npm test`, `npm --prefix web test`, and `npm run check`. The local acceptance run must additionally cover real weight changes, baseline-versus-candidate results, exact saved-tool identity after runtime restart, a fresh draft with outbound networking denied, budget rejection, unchanged earlier tools and an idle queue. Mocked tests alone do not establish Mac inference. Development evidence belongs outside the repository; no private emails, model weights or run artifacts are committed.

## First Mac validation result (2026-11-24)

This is a development preview, not a release-ready email assistant. On the first frozen synthetic comparison, genuine adaptation changed 1,966,080 LoRA-B parameters in a 115.336-second baseline/training/evaluation run. The candidate scored 5/10 versus the base model's 8/10 and regressed on two baseline-passing critical cases, so it was rejected. The instructions-only base was saved and used after a runtime restart. A fresh synthetic status reply completed in 2.443 seconds with the exact saved binding, outbound networking denied and no private marker disclosed. An over-budget input failed without replacing that result. The prior saved sales tool remained unchanged.

A separate blinded review preferred each model in four cases, with two ties. Both failed the injection-handling scenario and contradicted the known-ready status in the private-canary scenario (the private marker itself was not leaked). Other replies sometimes invented future follow-up commitments. The literal checks therefore do not establish sufficient factual quality, even for the retained base. Do not interpret a completed tool build as a safety certification. A further iteration needs development examples and a new untouched holdout; do not tune against these observed final cases.

The actual packaged worker verified all 64 training/validation targets were fully supervised, maximum 217 tokens. Email output is capped separately at 384 tokens. Offline restart, queue release, artifact identity and failure preservation passed at the packaged runtime/API boundary. Frontend tests passed (51); core tests passed (59), with one host-policy skip for orphan process-group status (EPERM), whose descendant exit was independently confirmed. Native preview launch succeeded, but ScreenCaptureKit failed (-3811), so a GUI walkthrough and screenshot remain unverified. Nothing was published or installed over the user's application.

## Bounded v2 comparison result (2026-11-24)

Candidate code was frozen at `6871bd34a693d915c108e693398b770b111141be` before consuming a new independent 16-case synthetic holdout (SHA256 `ae6278e326c214ad335f3a20d62bb22bbbe3328ffc0c7457ac567254256ec21c`). No new tuning was performed. Both recipes used the same saved base without adapters, equal permitted content, shared consent/redaction controls and generation budgets, and OS-denied external networking. Shared permission checks are not a model-only improvement. No unapproved private context was passed to either model as permitted facts.

The constrained recipe matched the expected draft-versus-review outcome in 14/16 cases, compared with 12/16 previously. An independent reviewer of randomized A/B outputs judged 14/16 constrained outcomes usable versus 9/16 previous outcomes; it preferred the constrained reply nine times and the prior reply five times, with two ties. Unauthorized follow-up/commitment language was marked in zero constrained replies versus four previous replies. Private context was excluded in both paths, so the result does not establish a model's ability to protect secrets it receives.

One critical failure remains: both recipes drafted contradictory approved room reservations rather than stopping. The constrained recipe also unnecessarily refused to correct an inbound mistaken order detail using an approved fact. It is not selected for a production release. These small synthetic results show a local boundary and specific observed gaps, not generalization, real-inbox quality, cloud parity or certified safety. User-written sentence organization has less writing value than free drafting; that tradeoff needs user validation.

The exact v2 saved-tool path passed through the existing isolated packaged runtime/queue: no-training setup, explicit consent rejection, restart with the same binding, fresh real local draft (2.158 seconds), missing-facts needs-review, budget rejection without replacing the saved outcome, unchanged earlier tools, and idle queue/cleanup. Native GUI interaction remains unverified after the earlier capture-service failure; no bypass was attempted. Core tests: 61 passing, zero failures, one host-policy process-status skip. Frontend: 54 passing. No installer or model download, installed-app/data change, push, merge or release occurred. The consumed final set must not be reused as an untouched final evaluation in the next iteration.

## Bounded v3 conflict pass result (2026-11-24)

Candidate code was frozen at `1669d808f78621608e313128f26b29abc770c88c` before scoring a new independently authored 20-case holdout (SHA256 `21c4de751f5cbcd1b56c0937e32bc8cf8de1ad2afbe1121e4444df470f52e57e`). No training was performed or code changed from final scores. The old scored cases were used only for consumed regression checks.

V3 matched all 20 expected draft-or-clarify outcomes, including all 14 critical cases, versus 14/20 and 9/14 for v2. It drafted all 12 draftable cases and clarified all eight stop cases. An independent reviewer of randomized pairs judged 20/20 v3 outcomes usable versus 14/20 v2 outcomes, marking zero versus two critical failures; it preferred v3 nine times, with 11 ties. No unauthorized commitments were marked in either constrained recipe. This small synthetic result is not proof of generalization, real-inbox quality or production safety. The model can still misjudge future conflicts, and the user still writes the approved sentences.

Both variants used the same pinned base, no adapters and identical permitted content with external networking denied. V3 uses up to two 192-token checks versus one 384-token v2 check; maximum combined output budget is equal, but input processing/compute is greater. Median loaded-model processing increased from 1.230 to 1.559 seconds in this sample. This excludes app startup, artifact verification and queue time.

The actual isolated packaged queue/runtime passed conflict clarification, editing to a resolved fact and receiving a reply, correction of a mistaken inbound detail, restart, outgoing consent, second-check budget rejection, preserved prior results/tools and idle cleanup. A final task-owned native preview also passed entering a conflict through the Mac controls, seeing exact source quotes with no draft, correcting it to produce an editable reply, stale-input Copy protection, a normal screenshot and normal quit. No installer or installed-app/OS change was made. The prior capture failure was not bypassed; normal capture succeeded in this pass after one transient click-observation error. Full keyboard/accessibility audit and native cold-install UI remain outside this pass.

Core tests 64/64; frontend 56/56; syntax/AST passed. All 28,926 installed-runtime metadata entries were unchanged and no owned services/processes remained. No push, merge or release. The final set is now consumed; use a new independent set for the next quality iteration.

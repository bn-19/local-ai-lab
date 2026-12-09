# Personal profiles: implementation and acceptance

This describes unreleased source behavior. It does not change the published Mac installer or migrate an existing workspace.

New chat defaults to no profile. Choose a named Writing, Coding, Statistical reporting, Tutoring or Image profile explicitly. Reviewed preference fields are applied immediately to fresh chats; correcting them clears stale examples and restores original weights. Existing chats retain their preference snapshot. Profiles are account-scoped, never read model memory, and their turns are excluded from ordinary model recall. Sharing cached weights does not share chat context.

Preferences are prompt instructions, not training. No transcripts or files are collected automatically. Approve standalone sanitized request/answer examples separately, then explicitly enable background weight updates (off by default). Six examples are required; at most 24 are supported per revision. A correction can invalidate existing examples. This slice intentionally limits preference fields rather than accepting arbitrary project facts. Screening is not a general personal-data detector: the user's review is required.

Text adaptation uses the existing pinned Qwen3-4B-4bit MLX QLoRA runner. Both evaluation arms receive identical current profile instructions and frozen held-out requests. The candidate must strictly improve, pass both critical cases, and retain every previously passing case. Otherwise keep the current binding. Accepted versions for the same preference revision can be restored, or return to original weights. Foreground requests stop background training; the Device reservation stays held until process cleanup completes. Interrupted/pending updates require explicit retry after restart. No automatic failed-batch retry.

Statistical reporting uses a selected account-owned numeric CSV column and fixed DuckDB count, median and average calculations. Preferences control ordering and decimal display only. Model-generated code/SQL is never executed. Image profiles condition only style/palette; no image training or promotion path exists in the reviewed runtime.

## Physical M5 evidence

Synthetic data only, memory off, isolated support and trend ports. The actual conversation frontend ran through linkedom against real companion/services, not a browser. MLX 0.32.4, mlx-lm 0.32.2, transformers 5.22.1; Qwen3-4B-4bit revision 4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25. Four real 40-iteration adapter updates, each with seven approved training examples, one validation example and five unseen exact-match checks:

| Profile | Current / candidate | Outcome |
| --- | --- | --- |
| Writing | 2/5 / 2/5 | Rejected; original retained |
| Coding | 2/5 / 2/5 | Rejected; original retained |
| Statistical reporting | 2/5 / 2/5 | Rejected; original retained; CSV computation remains deterministic |
| Tutoring | 2/5 / 2/5 | Rejected; original retained |
| Image | Not trained | Style profile tested deterministically; real generation evidence recorded separately |

These are narrow preference and isolation checks, not general capability benchmarks. The model sometimes failed named-preference requests, and an ordinary tutoring response revealed 42 without asking a diagnostic question despite the saved instruction. Saved settings survived restart, but reliable obedience is not claimed. Failed early acceptance runs are retained with the local evidence. All four real candidates were rejected. Promotion and rollback-to-accepted wiring were tested with explicitly simulated results; no real candidate earned promotion.

Image generation and editing require the pinned local runtime. Keep download consent per installation; a missing model is not automatically downloaded by these acceptance checks. The image profile conditions style and palette; it does not learn image weights. Whole-frame hue is a heuristic and cannot confirm that a particular object matches its requested color.

Real follow-up checks interrupted active training with a foreground reply, confirmed process-marker cleanup, then restarted with a queued update: it stayed cancelled, original binding unchanged, and no batch was automatically retried. Account isolation, opt-out/no transcript collection, fresh-chat routing, corrected preferences, deterministic CSV and service restart were exercised. Separate real Device checks cover priority and exclusion. Simulated policy tests cover rejected/accepted versions and rollback.

## Current limits

Preference adherence is model-dependent. Supported single-variable linear algebra can use a bounded, no-spoiler hint path; broader tutoring remains model-dependent. Image weight adaptation is unsupported. Workspace export/import fails closed for profile data pending a portable profile schema. Use isolated support when running acceptance tests. The current public Mac download is unchanged.

## Reproduction

Run `npm run check`, `npm test`, `npm --prefix web test` and `npm --prefix web run build` (no browsers). Physical evaluation: `node scripts/personal-profiles-acceptance.mjs /absolute/test-owned/cache`. It creates isolated support and owns service cleanup. `LOCAL_LAB_PROFILES_RESUME` accepts only this checkout's task-owned evaluation fixtures. Set `LOCAL_LAB_PROFILES_INTERRUPTION=1` with an existing fixture to run explicit interruption/restart checks without repeating the four completed training batches. Do not use a personal workspace or approve new downloads implicitly.

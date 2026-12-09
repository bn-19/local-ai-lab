# Everyday conversation evaluation

Local Lab uses eight public synthetic probes to measure general text capability. Four probes have a revision, for 12 generated answers. A model qualifies when it passes every turn of all eight probes. New chats can use a completed measurement, including a low score, to compare compatible installed models. A change to the prompts, expected answers, instructions, or pass criteria changes the qualification version. The cache also keys on the runtime, immutable model artifact, and generation harness. [Qualification and scoring](../lib/model-qualification.mjs)

A separate acceptance suite sends eight new requests and nine revisions through the paired conversation API. Every case opens a new chat with cross-chat memory disabled. The planner receives the request alone. Revisions use the saved turn as their parent. The acceptance process scores the delivered answers using independent reference answers and constraints. [Conversation fixtures and scoring](../test/fixtures/everyday-conversations.mjs)

## Measured on the first Mac

On December 7, 2026, an Apple M5 with 32 GiB of memory running macOS 26.6.2 (25G83) selected the installed `mlx-community/Qwen3-4B-4bit` base model. It was the fixture’s only compatible installed candidate. The MLX revision was `4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25`, the weights SHA-256 was `e240c0bdc0ebb0681bf0da0f98d9719fd6ebe269a3633f81542c13e81345651d`, and the companion ran Node.js 22.23.4. The fixture copied the warmed model and runtime into a new workspace with an empty score cache.

**The model passed 5 of 8 initial requests and 3 of 9 revisions.** All 17 turns produced answers. Two conversations passed every turn. The table gives elapsed seconds from submission through retrieval of the saved answer, in turn order.

| Conversation | Initial | Revisions | Seconds | Observed result |
| --- | --- | --- | --- | --- |
| Errand order | Pass | Miss | 13.71 / 7.85 | The initial list was sorted. When the bakery extended its hours, it remained first and should have moved last. |
| Seed exchange | Pass | Pass / Pass | 10.31 / 8.97 / 2.88 | Both edits preserved the heading. The final sign asked visitors to bring an envelope to Birch Hall on Sunday. |
| Craft change | Miss | Miss | 12.17 / 3.97 | The first answer included the correct $7 with unrequested working. After one spool was removed, the model counted four spools and returned $0. Correct change was $8. |
| Reservation slip | Miss | Miss | 5.08 / 2.95 | It filled the unknown room with “Craft table.” It updated the room to Fern but kept Robin after the transfer to Noor. |
| Equipment handoff | Pass | Pass | 9.59 / 2.94 | The revision moved pickup to Pine Shed, updated both statuses and preserved the two-sentence limit. |
| Parcel locker | Pass | Miss | 11.75 / 7.67 | Bay fit the original parcel. After its length increased to 47 cm, the model kept the 45 cm locker. Only Ash fit. |
| Puzzle names | Pass | Miss | 7.44 / 3.25 | The three initial names met the structural requirements. The revision replaced Maze Quest and kept Riddle Hunt, the entry designated for replacement. |
| Laundry timing | Miss | Miss | 12.84 / 8.69 | The first time was 09:50 instead of 09:40. The revision gave 09:55 with unrequested working that also misstated the wash finish time. |

Median elapsed time across the 17 turns was **7.852 seconds**, ranging from 2.882 to 13.710. Medians were 11.032 seconds for a first turn and 3.974 seconds for a revision. The full fixture run took 182.949 seconds including startup, qualification and cleanup.

**Idle qualification passed 4 of 8 probes and 8 of 12 turns.** The model passed structured extraction, missing evidence, wording correction, and shared scheduling. It gave an explanation on the number-only capacity question, retained the original lemon quantity and sign on two revisions, and returned an ineligible bundle with the wrong JSON shape. The job started after 15.032 seconds in the queue, 7.010 seconds after the foreground revision finished. Qualification took 21.274 seconds on the Device. An explicit recheck reused the recorded 4/8 score in 0.070 seconds of Device time. Later plans carried the same measurement timestamp, and every follow-up retained its chat’s selected binding.

The Device recorded 19 exclusive reservations for the 17 conversation turns and two qualification jobs. It returned to idle. All three service groups exited, both worker markers were clear and ports 4174, 7101 and 11436 were available after shutdown.

The final raw artifact is `everyday-conversations-v2-LlrZ5F.json` with SHA-256 `7055da3dca48fdd97fcab4f6743266e85677679a2a1e8e8292bb498141079098`. The fixture SHA-256 is `6adf24973a704f07b8b02c7d79a026739ddb07d4994dc66cca82994b74247f59`. The app qualification version is `general-capabilities-v3-300baa1c7c86da63`. The earlier completed v1 run counted trailing line spaces as four additional misses. Its raw result is retained as `everyday-conversations-v1-a5Jd0E.json`. The v2 figures above came from a fresh physical run with the same requests.

## Reproduce on another physical Mac

Use this checkout on an Apple Silicon Mac with Node.js 22 or later and a disposable Local Lab runtime whose chat model has finished preparing. For a matched comparison, the test cache should contain the same reviewed MLX model and managed Python runtime. The runner copies the test cache’s `runtime`, `models`, and optional `training-runtime` directories into a fresh fixture. An installed Ollama candidate in the test cache also participates in selection. The companion generates new pairing credentials, actor storage, and scores for each run.

From the checkout, install the locked dependencies and run the headless checks.

```sh
npm ci --no-audit --no-fund
npm --prefix web ci --ignore-scripts --no-audit --no-fund
npm run check
node --test test/everyday-evaluation.test.mjs test/model-qualification.test.mjs test/model-check-selection.test.mjs web/test/model-checks.test.mjs
```

Pass the absolute path of the test runtime’s `.local-lab` directory. The runner prints the path to a new JSON artifact under `.local-lab/evaluations/`. The Mac needs the three trend ports free for the run.

```sh
node scripts/everyday-acceptance.mjs "/absolute/path/to/test/Runtime/.local-lab"
```

The script starts Terse on 7101 and Ollama on 11436, waits for an actor read, then starts the companion on 4174. It submits each new request to `/api/conversations/plan`, uses its returned kind and plan key, and declines downloads. It reads back every answer from the saved chat. It verifies that the first replies do not start a benchmark, then explicitly requests a model check and a repeat for cache reuse, and verifies that later plans expose the current scores. A separate isolated Device actor tests that a waiting foreground turn takes precedence even when a model check is already eligible. At shutdown the script drains the executor, stops its service groups and checks all three ports. [Headless runner](../scripts/everyday-acceptance.mjs)

## Compare the artifacts

Compare `version`, `fixtureSha256`, `sourceSha256`, the selected immutable model revision, and the measured machine before comparing scores or latency. The JSON contains each public request, delivered answer, failed rule, model time, queue wait, Device execution time, and observed time from submission through saved-answer retrieval. Setup planning time is outside that last interval. `qualification.measurements` contains the underlying per-turn outputs and timings. `verification`, `device`, and `cleanup` record the operational checks.

Exit code 0 means the operational checks and all quality criteria passed. Exit code 2 means the run completed with measured quality misses. Exit code 1 means execution or verification was incomplete. Check `quality.unscored` and the per-case errors before interpreting a partial result. The layout grader in `everyday-conversations-v2` ignores trailing whitespace on individual lines when checking names and headings. The JSON and exact-value checks still reject explanatory prose.

## Second-model comparison

[Same-Mac Qwen2.5-Coder comparison](MODEL_COMPARISON.md) retains the packaged Qwen3 baseline and reports accuracy, latency, exact identities and normal planner behavior.

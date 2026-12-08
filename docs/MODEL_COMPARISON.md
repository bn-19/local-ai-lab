# Local model comparison — December 7, 2026

The smaller Qwen2.5-Coder model was faster but did not improve overall accuracy. Retain the general model selection policy: prefer the compatible default until local qualification provides stronger evidence, compare completed scores, and preserve a chat’s binding on follow-up.

| Measure | MLX Qwen3-4B-4bit baseline | Ollama Qwen2.5-Coder 1.5B Q4_K_M |
| --- | --- | --- |
| Initial requests | 5/8 | 3/8 |
| Revisions | 3/9 | 4/9 |
| All turns | 8/17 | 7/17 |
| Whole conversations | 2/8 | 3/8 |
| Median initial latency | 10.939 s | 3.212 s |
| Median revision latency | 3.705 s | 1.084 s |
| Median all-turn latency | 8.449 s | 2.181 s |
| Separate app qualification | 4/8 probes | 3/8 probes |

This is a small descriptive comparison, not a statistically established ranking. Neither model reliably follows all everyday instructions. The smaller model improved the puzzle-name revision but returned wrong arithmetic, unsorted errands, and incorrect or extra JSON fields. Its three completely successful chats were the sign, equipment handoff and puzzle names.

## Comparable method and identities

Both runs used the same Apple M5, 32 GiB, macOS 26.6.2 (25G83), Node 22.23.4, the eight held-out conversations and nine revisions, cross-chat memory disabled, and unchanged scoring. The fixture SHA-256 is `6adf24973a704f07b8b02c7d79a026739ddb07d4994dc66cca82994b74247f59`. Timing covers turn submission through retrieval of the saved answer; planning and downloads are excluded. Models and managed runtimes were already cached. Initial available-memory estimates were 9.5 and 9.6 GiB.

- Baseline: `mlx-community/Qwen3-4B-4bit`, revision `4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25`, weights SHA-256 `e240c0bdc0ebb0681bf0da0f98d9719fd6ebe269a3633f81542c13e81345651d`. Reuse the packaged preview’s `dist/personal-workspace-98192c8/everyday-results.json`, generated from `2f956f0a235a9d4c4060b25b386d319d67149695`. Artifact SHA-256 `e3f450c5de9f2a6c82629c24de98d347317ab8627ddf766bbca479af5b984942`. This is the packaged baseline, not the separate repeat in EVERYDAY_EVALUATION.md.
- Alternative: `qwen2.5-coder:1.5b`, immutable manifest digest `d7372fd828518a4d38b1eb196c673c31a85f2ed302b3d1e406c4c2d1b64a0668`, Ollama 0.40.13, Apache-2.0. The reviewed manifest pins each blob and the runner verifies the model digest on every generation. All 17 saved turns retained this binding.
- Alternative source: the integrated preview plus production fixes, subsequently committed as `fd65878`. Its artifact records checkout HEAD `cf80f92` because the production merge was not yet committed when the fixture copied and hashed the source. Recomputing the runner’s source hash from commit `fd65878` exactly reproduces the artifact, verifying the executed source despite its earlier HEAD label. Actual source SHA-256: `1626021a116d4906d549f22911ed521e4c0144cad196bcb52031a589099297b6`.

The source hashes differ. Comparison of the generation path against the baseline shows unchanged conversation prompts, context handling, generation budgets, inference calls, qualification prompts and held-out scorer. Changes to the model modules replace download setup with the production bounded-transfer implementation; downloads were disabled during this evaluation. Runtime and quantization differences are part of the candidate comparison. These are single runs on the same Mac, not controlled hardware performance claims for other Macs.

## Alternative per-case results

| Conversation | Initial | Revisions | Saved-answer seconds |
| --- | --- | --- | --- |
| errand-order | Miss | Miss | 3.279 / 2.093 |
| seed-exchange | Pass | Pass / Pass | 3.798 / 2.605 / 0.833 |
| craft-change | Miss | Miss | 3.211 / 0.821 |
| reservation-slip | Miss | Miss | 2.181 / 1.072 |
| equipment-handoff | Pass | Pass | 2.687 / 1.075 |
| parcel-locker | Miss | Miss | 3.213 / 2.111 |
| puzzle-names | Pass | Pass | 1.928 / 1.084 |
| laundry-timing | Miss | Miss | 3.721 / 4.426 |

Raw local artifact: `.local-lab/evaluations/everyday-conversations-v2-xFXVQl.json`; SHA-256 `1675e46bc6c77f17a484da5d2a28c4deb21d37c8a2ce2816c05d1a2bc4ff4702`. The artifact is intentionally excluded from Git. All 17 turns were scored. All eight operational checks passed, including exact binding, foreground priority, cache reuse and exclusive Device reservations. Services exited, worker markers were absent and all three test ports were free.

An optional Ollama Qwen3 same-family experiment was interrupted before completing qualification. Its partial results are not part of this comparison; its service cleanup passed.

## Normal planner with both candidates

The unchanged planner selected MLX Qwen3 for the first chat before scores existed. The normal idle check measured both installed candidates: MLX Qwen3 passed 4/8 probes and Ollama Qwen2.5-Coder passed 3/8. Every subsequent new chat selected MLX Qwen3 from the completed scores; every follow-up retained its chat’s original binding. Explicit rechecks reused the scores and timestamps. No policy change is justified by these results.

This second complete run returned all 17 answers, again passing 5/8 first requests, 3/9 revisions and 2/8 whole conversations. All operational checks passed. The Device returned to idle, all services exited, all worker markers were clear and ports 4174, 7101 and 11436 were free. Raw local artifact: `.local-lab/evaluations/everyday-conversations-v2-0TKPJr.json`, SHA-256 `a056817aef689a96bcfaf41721a9774d3dbbb775242c784e943941c07d5201ca`. Its source is `fd65878`; its fresh qualification records include both exact model identities and runtime/harness keys. Use the retained packaged baseline for the latency comparison above; this extra run verifies normal selection, not a new performance baseline.

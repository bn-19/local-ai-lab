# Conversation workspace release verification

Verified December 7, 2026 on an Apple M5 with 32 GiB. The release branch starts from integrated app source `cf80f92` and incorporates production `590ae3b`, preserving download approval across cancellation and retries. Integration commit: `fd65878`.

## Scope and checks

The production diff includes the conversation workspace; writing, email, trip, public-source research, image and CSV conversations; context and explicit example tuning; local accounts, Keychain return, recovery and deletion; model storage and consent; encrypted workspace transfer; native response sharing; installer chat preparation and model-included packaging; and measured model qualification. Retired seasonal experiments and the unused root interface are removed. Existing app evidence at `dist/personal-workspace-98192c8/verification.md` covers fresh installation, upgrade preservation, account return and transfer. That evidence is for the earlier package, not a claim that a new package has been installed.

- Static JavaScript checks pass without browser launch.
- Packaged Node 22.23.4 backend suite: 163 tests, 161 pass, 2 skipped, 0 failures. PDF extraction was skipped because `pypdf` is absent in that test environment. An orphan-process check was skipped because the host denies process-group status; the fixture independently confirmed its descendant exited.
- Frontend DOM suite: 102 pass, 0 failures. Web build passes.
- Packaged Node installer/update suite: 28 pass, 0 failures. An earlier run collided with the active benchmark port; the clean rerun passed after benchmark cleanup.
- Complete native app builds. Native headless checks pass: navigation, selected-response sharing, consent, runtime inspection, double-quit gate, injected cleanup and real orphan cleanup.
- The production offline acceptance harness passes with real Terse and Ollama: queued and active downloads cancel, an exhausted approval retries with zero registry requests, and new approval reuses the verified config blob and completes with the pinned digest. All fixture services are task-owned and cleaned up.
- Conversation setup regression checks explicit approval, pinned identity and retained debit across same-job retries after replacing the removed production download helper.
- [Second-model comparison](MODEL_COMPARISON.md): all 17 held-out turns scored for the alternative. Both-candidate selection and exclusive Device scheduling pass. Quality misses remain reported; the general default is unchanged.

Review covered production integration, model download consent, account scoping, workspace authentication/path validation, model-output handling and native trust boundaries. It found and fixed the stale conversation download-helper call. Source redaction scan findings were reviewed: public model hashes/sizes, synthetic IDs and example URL credentials, local API documentation, MIME types, and literal privacy-filter rules; no live secrets or private input files were identified. Model weights, account data, generated exports and raw benchmark artifacts remain outside Git.

## Release limits

The Mac package uses the established ad-hoc signing workflow. Developer ID signing and notarization are not configured. Google linking has local signed-token tests but live Google login requires a configured Desktop OAuth client and consenting test account. A second physical Mac and the quarantined-download first-open path remain unmeasured. No Chrome session was launched or attached for this release.

The hosted conversation workspace shipped in [PR #18](https://github.com/bn-19/local-ai-lab/pull/18). The integrated source passed 295 tests with one skip and the production assets matched the tested web build. These checks do not verify a newly published Mac installer.

## December 8 integration

The final source candidate also includes the sales CSV mapping fix. Setup, reuse, and calculation reject a column assigned to more than one field; the setup and report reviews display the selected headers. A synthetic DuckDB sale with quantity 2 and price 20 returns 40. The existing public v0.7.0.0 download stays linked. This is a hosted/source release, not a newly downloadable native build. The private 0.8 candidate is ad-hoc signed, is not notarized, and did not pass default Gatekeeper assessment.

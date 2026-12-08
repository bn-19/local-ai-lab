# Standalone Mac acceptance

The native candidate was exercised through its own SwiftUI/WKWebView window on an **Apple M5 MacBook Pro with 32 GB memory, macOS 26.6.2**. Application source tested: `4c77c3d964b21c81cff454c7b53371c2683e1c9d`. This is a test on the development Mac with a fresh Application Support runtime, not a test on a second physical device.

## What was exercised

| Requirement | Observed result |
| --- | --- |
| Native first launch | The packaged `.app` opened its own setup window; no Vercel page or Terminal window was needed. |
| Runtime installation | **Install Runtime** verified and installed the packaged source, locked dependencies and official Ollama runtime into `~/Library/Application Support/Local Lab/Runtime`. Existing compatible Node 26.5.0 was used; Bun 1.4.4 executed successfully. |
| Explicit coordination consent and retry | **Create Workspace and Start** created the app's Relay setup. The first attempt received a temporary service-overload response; the app stopped cleanly, preserved partial setup, and completed it on retry. |
| Owned startup and authentication | The app waited for its launcher readiness nonce, started its own Terse/Ollama/backend services and paired its embedded local interface automatically. |
| Native file selection | The standard Mac file picker selected a hash-verified public CSV, and the interface imported all 85 entries. |
| Hardware-based model setup | Actual recommendation on this Mac selected **Qwen3 4B**. Its approximately 2.5 GB download ran through the Device queue and completed in the app-owned model store. |
| Actual model work | One local Ollama planning call completed with **304 input tokens, 63 output tokens and 3,901 ms model time**, including 1,034 ms reported load time. These are one run's model measurements, not end-to-end setup time or a general speed claim. |
| Real Relay handoff | The planning job recorded matching request-sent/request-received IDs and matching completion-sent/completion-received IDs. The job was marked `viaRelay: true`. |
| CSV arithmetic and interactive filters | Native UI and independent CSV calculations matched on the public fixture. DuckDB calculated the statistics from the uploaded file. |
| Saved work | The ready task reopened from **Saved tasks** with its result and recorded Activity. |
| Clean quit | The normal **Quit Local Lab** action stopped the app and its owned runtime processes, released ports 4173/11435/7100, and removed launcher/readiness session files. |
| Durable restart | Opening the app again restarted its runtime, paired automatically and recovered the same saved task and 85-entry dashboard. |
| Catalog fallback | Recommendation reported the reviewed built-in catalog, version `2026-10-31-v1`, because a shared catalog was not configured in this fresh runtime. |

## Supporting checks and boundaries

Native app/helper builds and the standalone headless check executable passed, covering navigation, consent arguments, runtime inspection, repeated Quit, injected cleanup errors and real orphan-process cleanup. The launcher suite passed **18 tests**, backend **39**, frontend **28**, plus static checks and the frontend build. An independent source review found and verified fixes for installation paths containing spaces and repeated Quit bypassing cleanup.

The exact-commit package passed ZIP/checksum verification, embedded source revision/hash checks, arm64 executable checks and `codesign --verify --deep --strict`. No credentials, model weights, private inputs or dependency directories were included in its source archive.

The candidate is **ad-hoc signed and not notarized**. It is not an App Sandbox build. Runtime/model setup and Relay coordination use network services; model inference and CSV processing run locally. No new weight fine-tuning was run for this acceptance test. MLX training and broader workflows retain their separate setup and validation requirements.

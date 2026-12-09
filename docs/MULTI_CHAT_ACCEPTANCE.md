# Multi-chat acceptance

This records the isolated acceptance test for multi-chat navigation.

The conversation workspace keeps New chat and searchable chat history visible. History searches titles, requests and text answers in the current account's snapshot. Each chat shows its own sending, queued, replying, saved or error state. Switching does not cancel a reply; in-flight acknowledgements stay attached to their original chat. Unsent follow-up drafts survive switching within a session. Model controls remain in the existing secondary controls.

New chat starts with no parent, guide or conversation history. It uses the existing planner and ready local cache, retains the current chat's model-memory preference, and does not add another inference queue. Shared weights are not shared conversation context. Existing memory-enabled behavior remains available; the isolation check below explicitly disables model memory. Drafts and transient submission state are not persisted across quitting; accepted turns and jobs are persisted by the existing backend.

## Verification on the physical M5

- JavaScript syntax checks and frontend asset build passed.
- Full frontend suite: 110 passed. Includes switching while queued/running, late acknowledgements, disconnect cleanup, private and memory-enabled defaults, uncertain-submit idempotency, safe search beyond three chats, and preserved follow-up drafts.
- Full backend suite: 167 passed.
- Native headless checks passed: navigation, sharing boundaries, consent, runtime inspection, quit gate and owned-process cleanup.
- `scripts/multi-chat-acceptance.mjs` completed using a separate support directory and the `trend` port profile (4174 / 7101 / 11436), with Relay disabled and cached inference dependencies. No browser was launched.
- Real model: `mlx-community/Qwen3-4B-4bit`, revision `4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25`, MLX, context 8192, M5 32 GiB, Node v22.23.4. Both chats had the identical model binding and model memory disabled.
- Chat A retained a synthetic code. Chat B answered UNKNOWN and did not receive the code. The actual conversation DOM switched between both chats, searched saved content and showed A replying while B queued. At most one tested inference job ran at once.
- All owned services were stopped, then restarted against the same durable storage. A fresh frontend reopened both chats; each continued from its own parent turn. A still knew the code; B did not. Cleanup verified the isolated ports were free.

The acceptance runner writes timestamped synthetic results under the checkout's ignored evaluation storage. It records the source hash and owns test service cleanup.

## Limits

The Mac was locked and native UI automation could not unlock it. GUI layout, physical clicking/scrolling in the embedded WKWebView, and user-driven Quit/relaunch were not visually verified. The real-model check uses the actual conversation module through a DOM harness, plus real services and persisted state; it is not a substitute for native GUI acceptance. The package is ad-hoc signed for private local testing, not notarized or published. No installed app or personal workspace was changed.

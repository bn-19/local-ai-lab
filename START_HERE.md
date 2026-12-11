# Start here

On first launch, the new chat shows a short welcome: what Local Lab checked on this Mac and the first model download with its size. Choose **Download** when you are ready (nothing downloads before that), or **Skip intro**. Then open **Conversation** and describe what you want to accomplish. Local Lab checks the request against this Mac and its reviewed models. Review any download, get the first result and continue the conversation. Open **Local model setup** to see the resource requirements and the requested deliverable. On a compatible Mac, **Tune with examples** lets you teach repeatable input/output behavior and test whether different weights help. For help drafting training examples, choose **Draft examples from my task**: the model on this Mac drafts requests and answers from what you described. Check and edit each draft and approve the ones you like; then write two separate test examples yourself. Tuning needs at least six pairs, including those two test examples.

### Verify a public fact without leaving a text chat

In an existing text conversation with its model ready, try “Verify the Apollo 11 lunar landing date with NASA.” Local Lab shows the exact lookup words and the publisher before it connects. Choose **Search NASA** to continue or **Cancel lookup** to leave the conversation unchanged. The draft and earlier messages stay on your Mac. The result appears as a separate cited message, so you can review the source and then ask for a local revision. This flow supports explicit NASA or Wikipedia lookups, not arbitrary websites.

## Reviewing the project

1. Read the [README](README.md) for the available Mac download and the current source features.
2. For the earlier v0.7 public release, follow the [Mac installation and CSV walkthrough](README.md#try-csv-analysis-on-your-mac). The native app starts and pairs its own local companion.
3. Inspect [the local API](docs/LOCAL_API_CONTRACT.md), [Activity evidence](docs/ACTIVITY.md) and [reusable tools](docs/REUSABLE_TOOLS.md) for how work is performed and saved.
4. Use [the run guide](docs/IMPLEMENTATION.md) and [dataset sources](docs/DATASETS.md) to reproduce an analysis.

## Contributing

Read [AGENTS.md](AGENTS.md), then follow the README's setup and validation commands. The native app and the optional hosted site share the frontend in `web/`.

Keep one authoritative heavy-job queue in the Terse Device actor. Preserve originals and keep files, weights, credentials and generated results in ignored local storage. Validate model outputs before executing bounded tools. Obtain session-specific approval before any Chrome automation.

Reviewed recipes supply the models and evaluation cases. Quarterly sales, email, picture generation, research and travel conversations are in the 0.8 source. See [the product scope](PRODUCT.md) for the distinction between these workflows and general task discovery.

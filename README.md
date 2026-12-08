# Local Lab

Local Lab gives you a workspace on your Mac for writing, brainstorming, planning, making pictures, researching questions and working with files.

**Start with a request in Conversation.** Describe the work in your own words. **Local model setup** shows the selected model, why it fits, the Mac resources it needs and any download to approve. For open-ended work, the model derives the outcome, deliverable and constraints locally. Continue in the same chat or reopen it from **Recent work**. The public v0.7 download below has the earlier interface.

In the development Mac app, **Install & Prepare Chat** starts downloading the general text model while the runtime installs (about 2.45 GB for the model and its runner). You can submit a message while setup finishes, or choose **Install Runtime Only** and prepare a model later. Conversation shows download progress and a stop control. **Account & storage** shows the space used by the weights.

The **Mac with Chat** preview includes the same app and a separate **Local Lab Chat Pack** folder. Extract them together and choose **Install with Included Model**. If you already moved the app, use **Choose Downloaded Chat Pack…**. Initial runtime installation still uses the internet. After installation you can discard the downloaded pack and ZIP.

Long general chats keep their full transcript on this Mac. When the model needs a shorter prompt, Local Lab combines recent exchanges with selected earlier passages, including corrections and instructions you explicitly gave for this chat. If the base model reports that a prior detail is missing, it can look for the same idea in earlier excerpts and use the selected source to answer. Open **Context from this chat** beneath a reply to inspect the original excerpts. A private chat can use its own earlier turns.

The development build adjusts the text generation budget as a conversation grows and checks explicit output formats. For a repeatable task, **Tune with examples** in an MLX conversation accepts short request/answer pairs. It tests the original model on two examples kept out of training. When the original needs improvement, Local Lab trains a local adapter and enables it in that chat only if it improves the score and matches both answers. **Use original model** restores the base. Weight tuning requires 24 GB of memory, 8 GB available and 8 GB of free disk.

**Personal accounts on this Mac.** Open **Account & storage** to create a password-protected local account. The first account can take over the existing workspace after confirmation. Sign back in after restarting to reopen a chat from **Recent work** or **Tools & tasks**. In **Chat settings**, choose **New chat with this setup** to reuse its selected model, adapter and task type with an empty history. New accounts start with same-model recall enabled. You can turn it off at signup, for the account, or for a particular model and adapter. Text and email chats can use short, relevant excerpts from your other messages. Open **Earlier messages used** on a reply to see its source. You can also edit saved notes or start a private chat that neither reads nor contributes cross-chat memory. Including pre-account chats requires a separate choice in Chat settings. The account page shows model and adapter sizes in bytes. Releasing your reference keeps chats and shared weights. Deleting a chat has its own confirmation and removes its messages from future recall.

After a guest’s first answer, a dismissible invitation offers to protect the saved chats. In the native Mac app, **Keep me signed in on this Mac** stores a revocable return credential in this Mac’s Keychain for up to 90 days. Returning reopens the last available chat. Sign out revokes saved return credentials. Use **Create a recovery code** to keep a single-use code offline. Account recovery replaces the password and revokes older sessions. **Delete account** requires the account name and password, waits for its jobs to finish, removes its saved data and releases its model references while preserving other accounts’ shared files.

**Move a workspace between Macs.** In the development app, sign in and open **Account & storage → Encrypted workspace**. Choose **Save a workspace archive**, enter and confirm a passphrase, then select **Save encrypted workspace…**. On the destination Mac, sign in to the account that should own the work and choose **Open a workspace archive**. Restore adds the saved chats, records, attachments and tuned adapters and applies the archive’s account and per-model memory settings. Open a restored chat to review any shared model download. Keep the passphrase separately so you can reopen the file. The file limit is 1 GiB. [Archive format, limits and recovery](docs/LOCAL_API_CONTRACT.md#encrypted-workspace-transfer)

**Reusable writing style in the development workspace.** Teach a style with examples in Conversation, request a draft and correct it, then choose **Save writing style**. Review the saved guide and choose **New update with this style** to use fresh notes without importing old project facts. Reopen the conversation from Recent work after restarting. For the Shipped / Risks / Next weekly format, put the title first and one complete note per line: the app organizes your wording without rewriting facts and retains explicit missing-deadline corrections. This saves instructions, not trained weights. [Follow-up reuse verification](docs/WEEKLY_UPDATE_REUSE.md) passed three unseen weeks; the [initial failed study](docs/WEEKLY_UPDATE_STUDY.md) remains recorded.

**Email conversations in the development preview.** Describe an email reply, optionally paste the original, and ask for changes in the same chat. Local Lab selects a compatible local writing model and tests drafting, revision, removal of a detail and clarification before the first result. Drafts and chat history stay on the Mac. [Email workflow](docs/EMAIL_REPLY_TOOL.md)

**Trip itineraries in the development source.** The Mac tests its selected local model before offering a plan. Washington, DC has a bundled offline arts and gardens guide. For a new city, the chat asks for dates and can plan two stops per day for up to three days. It looks for places in English Wikivoyage, checks addresses on operators’ websites, and checks pedestrian routes. Public services receive the city, recognized interests, and public venue addresses or coordinates. The chat and model run stay local. Each visit has a source and an hours status. A saved itinerary can be revised by day and time of day. Coverage depends on the available listings, operator sites, and walking routes.

**Online research in the development source.** Ask a factual question and continue in the same conversation. The Mac selects a local text model and checks source selection, follow-up context and its response to missing evidence. Public search terms go to English Wikipedia and, for space topics, NASA. Each answer uses sentences from retrieved pages and includes the supporting passage, publisher, link and retrieval date. Saved evidence remains readable offline. New searches require a network-enabled session.

**Picture conversations in the development preview.** Describe a picture, then ask for a change in the same chat. Local Lab selects Stable Diffusion 1.5, tests generation and revision before showing the first picture, and uses the previous image for edits. Pictures are saved on the Mac at 512 × 512. The initial download is about 2.17 GB. The image runtime requires Apple Silicon, macOS 26 or later, and 8 GB of memory. [Model and license](https://huggingface.co/Comfy-Org/stable-diffusion-1.5) · [Local image runtime](https://github.com/leejet/stable-diffusion.cpp)

**CSV conversations in the development preview.** Attach a sales CSV with a date, product and quantity. Ask “Which product sold the most last quarter?” and then “How did that compare with the previous quarter?” The Mac trains a candidate and tests both sets of weights before answering. It counts net units in completed calendar quarters, including returns. Follow-ups reuse the tested weights and the attached file. This workflow requires an Apple Silicon Mac with at least 24 GB of memory. Questions about monthly totals open the CSV trends review with the same attachment. Its saved reports can take a new export each month.

The development build installs a verified training runtime on supported Macs. General conversations start with the selected model’s existing weights. You can teach a repeatable task with **Tune with examples**. The quarterly sales tool also trains and evaluates a local adapter. [Training runtime](docs/MANAGED_TRAINING_RUNTIME.md) · [Reusable sales tools](docs/REUSABLE_TOOLS.md)

**No cloud account required.** Local Lab v0.7.0.0 runs its models, CSV calculations, durable queue and saved tasks on your Mac. Internet is needed to install runtimes and download models; supported tasks then work offline. Relay and the shared model catalog are optional integrations.

[Download for Apple Silicon Mac](https://github.com/bn-19/local-ai-lab/releases/download/v0.7.0.0/Local-Lab-Mac-App.zip) · [Get started](#try-csv-analysis-on-your-mac) · [Local-first details](docs/LOCAL_FIRST.md) · [Architecture](#architecture)

## Try CSV analysis on your Mac

You need an **Apple Silicon Mac (M1 or later), macOS 14+**, enough memory/disk for your selected model, and an internet connection for initial setup. The demonstrated machine is an M5 MacBook Pro with 32 GB memory. Git, Homebrew and administrator privileges are not required to use the packaged app.

**[Download Local Lab · v0.7.0.0](https://github.com/bn-19/local-ai-lab/releases/download/v0.7.0.0/Local-Lab-Mac-App.zip)** · [Release notes and checksums](https://github.com/bn-19/local-ai-lab/releases/tag/v0.7.0.0)

### 1. Install, start and connect

1. Extract **Local-Lab-Mac-App.zip** and move **Local Lab.app** to Applications. It is **ad-hoc signed and not notarized**. macOS may block a downloaded copy; review its source/origin and use macOS's per-app Open/Open Anyway flow. Do not disable system security.
2. Open **Local Lab.app**. On a fresh installation, choose **Install Runtime**. If you already use an older runtime, choose **Update Local Runtime** to install the bundled source while preserving saved tasks, private files and model weights. No account or Relay workspace is needed.
3. The app starts and pairs its embedded local workspace automatically. No Terminal window or Vercel page is needed. Model weights remain a separate approved download, with requirements shown before installation.

Source updates require the runtime to be stopped and compatible dependency/runtime versions. Previous source is retained for recovery; it is not a second copy of your private data. [Native setup, update and distribution limitations →](macos/README.md)

### 2. Upload any supported CSV

1. Choose your CSV under **Your data** and describe the analysis you want. Confirm the measure, value/group columns and optional date/filter columns from its actual schema.
2. Select **Review setup**. Review a compatible model, approve its download if needed, wait for **Ready**, then select **Run task**.
3. Inspect the calculated dashboard, filter it, ask a follow-up or reopen it from **Saved tasks**. Activity records the selected model, local queue and measured work.
4. Choose **Quit Local Lab** to stop owned services. Saved work and model weights remain on your Mac.

For a reproducible example, download the public [UCI Bike Sharing dataset](https://archive.ics.uci.edu/dataset/275/bike+sharing+dataset) and use **day.csv** (CC BY 4.0). Ask “Show total bike rentals by season with a working-day filter.” Choose **sum**, value **cnt**, group **season**, filter **workingday**, and no date column. Expect **731 rows / 3,292,679 rentals**; filter `workingday = 1` gives **500 rows / 2,292,410 rentals**. These totals were independently checked with the real model and external networking denied.

![Real native local-first dashboard using the public Bike Sharing CSV](docs/assets/local-first-dashboard.png)

[Measured account-free operation, persistence and recovery →](docs/LOCAL_FIRST.md)

**Troubleshooting:** Wait for setup or the source update to finish. If a port or runtime lock is occupied, stop the other Local Lab session normally. Private diagnostics are in `~/Library/Application Support/Local Lab/Host Logs` and may contain credentials; do not publish them. [Recovery and setup details →](macos/README.md)

## The experience

1. **Describe what you want.** Start with a question, writing brief or idea. Attach a file when the task calls for one.
2. **Review any setup.** The app shows the required download and asks before starting it.
3. **Work in the conversation.** Refine a draft, revise a picture, adjust a trip or ask another question. Online research identifies the public sources it searches.
4. **Resume later.** Recent work reopens conversations and results. Saved monthly report rules can be applied directly to the next CSV.

On a Mac with no measurements, Local Lab uses hardware, task capability and installation status to choose a compatible model. After the first general chat reply, the Mac queues checks on its installed models. Eight sample tasks check everyday text requests, including four follow-up corrections. The coding check uses four tasks and one correction. Open **Local model setup** to see the scores, stop the checks, or run them again. New chats use scores for the current criteria. Existing chats retain their model. [Everyday conversation measurements](docs/EVERYDAY_EVALUATION.md)

The Mac app can share a general chat answer through the system share sheet. Choose **Share answer…** beside the response, then choose the destination.

## Why the infrastructure matters

| Component | Its job in Local Lab |
| --- | --- |
| **Terse Durable Actors** | Persist tasks, job attempts, selected configurations and results. A Device actor owns the queue so heavy local jobs run one at a time. |
| **Agent Relay (optional)** | Explicitly enabled coordination integration. Default startup and tasks use the local durable queue without a cloud account or connection. |
| **Supabase** | Share a read-only catalog of reviewed model identities and versions. Private files, task contents and weights are not stored in that catalog. |
| **Ollama / MLX** | Run supported models locally; MLX provides the separate Apple Silicon reporting-adapter training path. |
| **DuckDB** | Import the CSV and execute validated calculation templates. The app does not execute model-written SQL, Python or shell. |
| **Native Mac app / optional Vercel UI** | The Mac app embeds its locally served interface and manages its owned services. The optional hosted UI connects directly to a paired local companion; CSVs do not pass through a Vercel API. |

Activity exposes recorded work and supporting evidence. A completed pipeline step is not automatically treated as a successful model evaluation.

## Architecture

```mermaid
flowchart TB
    Vercel["Optional Vercel · frontend assets"] --> Browser
    subgraph Mac["On your Mac"]
        Native["Native Mac app · embedded local interface"] -->|"Owned localhost API"| Companion["Local companion"]
        Browser["Optional browser interface"] -->|"Paired localhost API"| Companion
        Companion --> Models["Ollama / MLX · local models"]
        Companion --> Data["DuckDB · selected CSV files"]
        Companion --> State["Terse · Project and Device actors"]
    end
    Companion <-->|"Coordination IDs and aggregate findings"| Relay["Agent Relay"]
    Companion -->|"Reviewed public metadata only"| Catalog["Supabase model catalog"]
```

Raw inputs, outputs, adapters and credentials stay in ignored local storage. Relay receives coordination metadata rather than CSV rows or raw answers. The optional shared catalog falls back to reviewed built-in metadata when unavailable. A project directory or virtual environment is not an operating-system sandbox.

## Quick start

**For developers installing from source.** Mac users can use the [Mac app walkthrough above](#try-csv-analysis-on-your-mac) instead of these commands.

The supported runtime is **Apple Silicon macOS** with **Node.js 22+** and enough memory and disk for the selected model. The demonstrated machine is an M5 MacBook Pro with 32 GB unified memory. Model downloads and initial runtime setup require a network connection.

### 1. Install the project

```sh
git clone https://github.com/bn-19/local-ai-lab.git
cd local-ai-lab
npm ci
npm --prefix web ci --ignore-scripts
npm --prefix web run build
```

### 2. Prepare the local services

The runner expects the official Ollama executable at `.local-lab/runtime/ollama`. If the Ollama CLI is installed and available on your `PATH`, a fresh checkout can reference it with:

```sh
mkdir -p .local-lab/runtime
ln -s "$(command -v ollama)" .local-lab/runtime/ollama
```

For optional cloud coordination, explicitly opt in to Agent Relay; default startup and tasks run locally without it. `npm run setup:relay` provisions a workspace only when you choose that integration. [Installation, identity setup and recovery →](docs/IMPLEMENTATION.md)

Start each service in a separate terminal:

```sh
npm run runtime:actors
```

```sh
npm run runtime:ollama
```

```sh
npm run dev
```

### 3. Connect and analyze

Open the [hosted app](https://local-lab-bn-19s-projects.vercel.app) or [local interface](http://127.0.0.1:4173/app/). Read `.local-lab/pairing-token` locally and enter it in **Connect your Mac**. The token is held in the browser tab's memory; do not put it in a URL or commit it. Your browser may request permission to access the local service.

Attach a CSV, describe the question, review the model recommendation and approve any required download. Reusable sales tools have their own [reviewed training workflow](docs/REUSABLE_TOOLS.md). A clean checkout does not include weights, private inputs or precomputed results.

## Validation and current scope

- The public Bike Sharing dashboard and its working-day filter matched independent totals. An Online Retail check processed 541,909 rows.
- For the reviewed reusable sales tool, held-out plan selection improved from 7/12 to 11/12. Training and evaluation took 153.673 seconds in that recorded run. [Measured sales tool results](docs/REUSABLE_TOOLS.md)

- Short whole-document PDF summarization and a follow-up passed the documented checks. Longer-document synthesis remains limited and fails closed when source evidence does not validate.
- Task support comes from reviewed models and tool recipes. The development preview includes one tested diffusion recipe for picture conversations. Arbitrary model installation, arbitrary code execution, universal fine-tuning and audio generation are outside the supported workflows.

[Analytics measurements](docs/IMPLEMENTATION.md) · [PDF acceptance](docs/PDF_SUMMARIZATION_ACCEPTANCE.md) · [Model selection](docs/MODEL_SELECTION.md)

## Development

```sh
npm run check
npm test
npm --prefix web test
npm --prefix web run build
```

The working frontend is in `web/`; the local API is `server.mjs`. Actor, model, data and coordination modules live in `lib/`. Integration scripts under `scripts/` require running services and their documented public fixtures.

## Documentation

| Guide | What it covers |
| --- | --- |
| [Start here](START_HERE.md) | A short route through the project for reviewers and contributors |
| [Implementation](docs/IMPLEMENTATION.md) | Setup, recovery, security boundaries and measured runs |
| [Local API](docs/LOCAL_API_CONTRACT.md) | Browser-to-companion contract |
| [Activity](docs/ACTIVITY.md) | Task-scoped status, recorded steps and evidence |
| [Shared model catalog](docs/SHARED_MODEL_CATALOG.md) | Supabase schema, read-only policies and fallback behavior |
| [Dataset sources](docs/DATASETS.md) | Attribution, licenses and fixture provenance |

### Credits

Local Lab uses Terse, Ollama, MLX and DuckDB. Agent Relay, Supabase and the hosted web interface are optional integrations.

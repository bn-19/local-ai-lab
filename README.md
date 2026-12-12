# Local Lab

Local Lab is a workspace for running AI models and analyzing files on an Apple Silicon Mac. Start with a request in **Conversation**, review the proposed model and any download, then keep working in the same chat or reopen it from **Recent chats**.

**Current source and hosted workspace: 0.8.0.0.** The [hosted workspace](https://local-lab-ivory.vercel.app/) can connect to a compatible companion running on your Mac. It does not run models on a server or update the Mac app.

**Current public Mac download: [0.7.0.0](https://github.com/bn-19/local-ai-lab/releases/tag/v0.7.0.0).** The 0.8 Mac installer is not available yet. The walkthrough below applies to 0.7; the features in the next section describe the 0.8 source.

## What's new in 0.8

| Workflow | What you can do |
| --- | --- |
| **Conversation** | Draft and revise text or email, generate and revise pictures, plan trips, and research questions with linked evidence. Research and trip lookups send public search terms or venue information to external services. Email is draft-only. |
| **CSV analysis** | Review your actual column mappings, calculate sales with returns, and save a report to run on the next export. Quarterly unit comparisons and monthly trends are separate workflows. |
| **Model setup** | See which model was selected and why, how much memory and disk it needs, and any download that requires approval. Compatible MLX chats can test a local adapter using examples you provide. |
| **Saved work** | Reopen chats and tools. Optional local accounts support password recovery, revocable Keychain sign-in in the Mac app, and encrypted workspace archives. Review earlier-chat excerpts used by a reply, or use a private conversation to avoid cross-chat recall. |

No cloud account is required. Models, calculations, attachments and task state live on the Mac. Setup and model downloads need internet access; online research and live trip lookups also need a connection. Model requirements vary: tuning a chat model with your examples needs an Apple silicon Mac with enough free memory for the training settings sized to it (an 8 GB Mac tunes the smaller reviewed Qwen3 1.7B base when about 4.2 GB is free, an estimate; 16 GB and up tune the Qwen3 4B), the reviewed sales adapter workflow needs 24 GB, and picture generation requires macOS 26 or later. [Product scope](PRODUCT.md) · [Release notes](CHANGELOG.md) · [Local-first details](docs/LOCAL_FIRST.md)

## Try CSV analysis on your Mac

You'll need an **Apple Silicon Mac (M1 or later) with macOS 14+**, enough storage and memory for the model you choose, and an internet connection for setup.

### 1. Install and start

1. [Download the public Mac ZIP](https://github.com/bn-19/local-ai-lab/releases/download/v0.7.0.0/Local-Lab-Mac-App.zip), unzip it, and move **Local Lab.app** to Applications. The 0.7 ZIP is ad-hoc signed and not notarized. See the [Mac installation guide](macos/README.md#install-or-update-v0700) for its first-open and update limitations.
2. Open **Local Lab** and choose **Install Runtime**. The app installs the runtime and connects its own workspace. Model weights are a separate approved download.

### 2. Upload any supported CSV

In the current workspace (newer than the 0.7 ZIP):

On a fresh install the first screen asks "What do you want help with?" and shows what Local Lab checked on your Mac (memory, free disk, local engine) and the first text model with its size. Nothing downloads until you choose **Download**; **Skip intro** hides it. If the Mac stops answering, a banner says so with **Retry** and the composer keeps your draft. **Settings › General › Your data** explains where data lives and links export, memory, storage and delete. These screens are covered by DOM tests only; they have not been checked in a real browser or on a Mac for this change.

1. In a new chat, choose **+ › Attach file** (or drop the CSV onto the chat) and ask your question, such as "total hours by month". A monthly question opens a review card in the chat: confirm the columns and dates before anything is calculated.
2. Approve any model download on its card. The answer appears as a result card with a chart and the exact table. **Save as a model** keeps the confirmed setup; run it on the next export from **Models › Run on a new file**. Reopen one-off results from **Saved work** in the sidebar.
3. For a one-off dashboard (sum a column by a group), use **More › One-time task**: attach the CSV, describe the result, confirm the calculation and columns, choose **Review setup**, approve any download and choose **Run task**.

In the 0.7 Mac app, attach the CSV under **Your data**, choose **Review setup**, then **Run task**, and reopen results from **Saved tasks**.

For a reproducible check, use `day.csv` from the [UCI Bike Sharing dataset](https://archive.ics.uci.edu/dataset/275/bike+sharing+dataset) (CC BY 4.0). Sum `cnt` by `season`; expect **3,292,679 rentals** across 731 rows. Filtering to `workingday = 1` gives **2,292,410 rentals** across 500 rows.

## Run and develop from source

Use Apple Silicon macOS and Node.js 22+. The [implementation guide](docs/IMPLEMENTATION.md) covers runtime installation and startup. The [native app guide](macos/README.md) covers building and testing the Mac host.

```sh
git clone https://github.com/bn-19/local-ai-lab.git
cd local-ai-lab
npm ci
npm --prefix web ci --ignore-scripts
npm run check
npm test
npm --prefix web test
npm --prefix web run build
```

Run `npm run simulate:macs` for a developer comparison of current Welcome setup, catalog fit, coding recommendations, and explicit weight-tuning setup on synthetic Mac profiles. Run `npm run --silent simulate:macs -- --json` for machine-readable output with setup reasons and download sizes. The command uses the current policy and declared hardware and cache inputs. It does not measure a Mac, start a runtime, download models, or train.

## How it works

The native app hosts the web interface and starts the companion on localhost. **Terse** persists task and queue state, **Ollama and MLX** run supported models locally, and **DuckDB** executes validated calculations rather than model-written SQL. **Relay** and the shared **Supabase** model catalog are optional. The hosted frontend connects directly to a paired companion; it does not upload CSVs to Vercel.

[Start here](START_HERE.md) · [Local API](docs/LOCAL_API_CONTRACT.md) · [Model selection](docs/MODEL_SELECTION.md) · [Reusable sales tools](docs/REUSABLE_TOOLS.md) · [Release verification](docs/RELEASE_VERIFICATION.md)

# Local Lab UI/UX redesign plan

## Direction

Local Lab should feel like the chat apps people already use (ChatGPT, Claude), with one difference made visible and valuable: **you create a model for a job, it runs on your Mac, and it keeps getting better at that job.** No fees, no usage limits, private by default.

The person describes what they want a model for: drafting emails, finding bugs in code, analysing sales exports, anything they would ask a cloud model. Local Lab picks a base model that fits the Mac, asks before downloading, and creates **a model for that job**. The person then works with it in as many chats as they like. In the background, Local Lab keeps tuning that model's weights on the Mac, and switches to a new version only when it does better.

When the work is done, the person chooses:
- **Save** the model to repeat the workflow later. It stays in Models, ready for a new chat.
- **Delete** the model to free storage.

Familiar in how it works, distinct in how it looks: quiet, solid surfaces, one deep-blue accent, a small "on this Mac" signature on replies, and no AI glow.

## What feels clunky today

- Five equal top-level sections (Conversation, Create a tool, CSV trends, Tools & tasks, Activity). Three of them start work, each in its own way.
- Model setup, tuning and progress live on separate pages or in collapsed technical panels, instead of in the conversation that needs them.
- Long pages of plain text and disclosure arrows: model storage, account, setup details, the older one-time-task form.
- The composer sits at the top of a page in some flows and in the middle in others. Chat apps dock it at the bottom.
- Diagnostic wording up front ("Release storage reference", "adapter", "SHA-256", "Run artifacts").

## Core concepts (what the person sees)

| Concept | Meaning | Familiar from |
| --- | --- | --- |
| **Model** | A model made for one job, such as "Email replies" or "Sales reports". It has a name, a base model, its tuned versions and its chats. | Claude Projects, custom GPTs |
| **Chat** | One thread with a model. A model holds many chats. | Chats |
| **Version** | Each tuning run that beats the current weights becomes the new version. Earlier versions are kept so the person can go back. | (Distinct to Local Lab) |
| **Quick chat** | A chat with no model created yet: everyday questions answered by a shared base model. It can be turned into a model at any point ("Make a model for this"). | Plain new chat |
| **Memory** | What Local Lab has learned about the person across all models (who they are, how they like answers, what they work on), plus what each model has learned within its own chats. Visible, editable and local. | ChatGPT memory, Claude project knowledge |

## The new shape

### 1. Sidebar

- **New chat** at the top, then **Search**.
- **Models**: the person's models, each expandable to show its chats, with a "+ New model" entry. This is the heart of the sidebar, like Projects.
- **Recent chats**, grouped by Today / Yesterday / Previous 7 days / Older, including quick chats.
- Footer: account, plus a Mac status chip ("On this Mac · Improving Email replies"). The chip opens a small popover with the job queue and background tuning. It replaces the Activity page; the full job log stays reachable from it.
- Collapsible on desktop; a slide-over on phone.

### 2. Creating a model

1. In a new chat, the person describes the job ("Help me answer customer emails in my tone") and attaches anything the job needs.
2. Local Lab replies with a **model proposal card**:
   - a suggested name ("Email replies"), editable;
   - the base model and why ("Sample 3B: good at short writing, fits in your 32 GB with room to spare");
   - the download size and disk space, with **Create model** / Not now. A "Why this model" link shows details.
3. *Downloading*: a real byte count and a Stop button in the same card.
4. *Ready*: the card collapses to one line ("Email replies is ready") and the reply streams below it. The chat now belongs to that model.

A quick chat that turns out to be a recurring job shows a "Make a model for this" action in its header.

### 3. A model's page and chats

- Opening a model shows its overview, like a Project page: name, what it's for, the current version and how it has improved, a list of its chats and **New chat in this model**.
- Inside a chat, the header shows the model as a pill: "Email replies · v3 · On this Mac". Opening it shows the version and quality summary, and a switch to another model.
- **Messages**: user messages are soft right-aligned bubbles; replies are plain text at reading width, with an action row on hover: Copy, Share, Retry, and **Good / Needs work** feedback that feeds tuning.
- The **composer** is docked at the bottom, with a paperclip button and file chips above the input. A CSV answer arrives as a result card (chart, table, plain summary) inside the chat.

### 4. Continuous improvement (background tuning)

What the person sees:
- A quiet status line in the model header and the Mac chip: "Improving · learning from 24 new examples".
- When a new version passes its checks, a small notice in the model's chats: "Email replies got better: 38 of 40 checks right, against 33 before. Now using v4." There's a **Go back to v3** link.
- If a run doesn't beat the current version, nothing changes for the person. The model page lists it under "Tried, kept current version", which is a normal outcome.
- Per-model controls on the model page: **Improve in the background** (on/off), **Only while plugged in and idle** (on by default), and which chats it may learn from. Private chats never feed tuning.

What the engine has to do (new companion work):
- **Collect examples** from the model's chats: replies the person kept, edited, marked Good, or corrected. Store them locally with the model.
- **Schedule runs** through the single on-device job queue at low priority. A run never holds the device while the person is waiting on a reply; interactive requests come first, and a running tune yields at its next checkpoint.
- **Run only when allowed**: idle, on power, and with enough free memory and disk. Show why a run is waiting ("Waiting for the Mac to be idle").
- **Check before switching**: evaluate each candidate on held-out examples and the model's fixed checks. Promote it only if it does better and passes every check.
- **Keep versions**: retain the current version and the previous one (configurable), and record each version's examples, scores and base model for provenance.
- Respect licences of base models and record which data each version was trained on.

### 5. Long chats (context window)

Today: when a chat outgrows the model's window (8,192 tokens by default), the companion keeps recent exchanges and pulls back earlier passages by keyword match. **Context from this chat** shows what was used.

What the person sees:
- Nothing, in the normal case: long chats just keep working. No token counters.
- When older parts are being summarized or recalled, a small "Using earlier parts of this chat" note under the reply. It opens **Context from this chat** as today, now also showing the summaries.
- **Pin to this chat** on any message or fact ("Our budget is £5,000"), so it is always included regardless of length. Pins show at the top of the chat's context panel and can be removed.
- Large attachments (long documents, big CSVs) are read in parts and only the relevant parts are used, with the same note.

What the engine has to do:
- **Size the window to the Mac and model**: choose each model's context length from its supported maximum and the memory left after its weights, instead of a fixed 8,192.
- **Rolling summaries**: when a chat passes the window, summarize older exchanges with the local model in the background (low priority, through the job queue). Summaries are labelled as summaries, quoted as data, and corrected by later messages.
- **Meaning-based recall**: add a small local embedding model so earlier passages are found by meaning, not just shared words. Keep keyword match as a fallback when the embedding model isn't installed.
- **Fixed priority when packing**: system instructions, pins, the current request and recent exchanges first; then recalled passages and summaries; then memory. Never move earlier text into instructions.

### 6. Memory across models (learning how the person works)

Two layers:
- **About you** (shared by all models): facts and preferences, such as name and role, preferred length and tone, formats they like (bullets, tables), languages and tools they use, and recurring projects.
- **Model memory** (one model's chats): what that model has learned in its own work, such as recurring customers in "Email replies" or column meanings in "Sales reports". This is today's per-model memory, upgraded to meaning-based recall. Update (December 2026): memory is one store per person. With **Every model learns from all my chats** on, recall and tuning examples come from all of the person's chats, so a new model inherits them; only weights, the exact examples each run used and scores stay per model.

How memory is made:
- After a reply, the local model may propose a memory ("Prefers replies under 150 words"). A small "Memory updated" chip appears under the reply with **Undo** and **View**. The person can also say "Remember that…" or "Forget that…".
- Edits and corrections teach preferences: if the person repeatedly shortens replies or changes the sign-off, Local Lab proposes a preference and shows the chip.

How Local Lab learns from use (stays on the Mac):
- **Suggesting models**: when quick chats keep asking for the same kind of help, a card offers "You've asked for email replies 6 times. Make a model for this?"
- **Starting points**: the empty new-chat screen shows starters based on the person's models and recent work, not a fixed list.
- **Scheduling**: background tuning learns when the Mac is usually idle.
- **Tuning data**: feedback, edits and memory feed each model's examples (see Continuous improvement), so models improve on the person's actual habits.

Controls and limits:
- **Settings › Personalisation › Memory** lists every memory with the chat it came from, with edit, delete and **Delete all**. Switches for "Use memory across models", "Learn from how I use Local Lab" and per-model "Use About you".
- Private chats never create, read or update memory. Memory-off turns stay excluded, as today.
- Memories are untrusted data: always quoted as context, never treated as instructions, length-limited and checked before saving. A memory cannot change permissions, approve downloads or trigger actions.
- Everything stays local: never sent through Relay or to any hosted service. Memory is included in the encrypted workspace archive and deleted with the account.

### 7. Saving and deleting a model

- When a model is created, it's **in use**. After the person finishes, or from the model page at any time, they can:
  - **Save model**: keep it, with its versions and examples, so the workflow can be repeated. Saved models appear under Models and on the Models page, ready for a new chat or a new file.
  - **Delete model**: frees its tuned weights and run files from this Mac. A base model shared with other models stays until no model uses it; the confirmation says exactly how much space is freed. The confirmation also asks about the model's chats: **Keep chats** (read-only, they can be continued with another model) or **Delete chats too**. Deleting weights and deleting conversations stay separate choices.
- Models that were never saved and haven't been used for a while show a gentle prompt in the Mac chip ("3 unsaved models are using 2.4 GB: review"). Nothing is deleted without the person choosing it.

### 8. Models page

- A storage bar at the top: "14.6 GB used by Local Lab · 130 GB free on this Mac".
- One card per model: name, what it's for, base model, current version and the before → after score, size on disk, last used, saved or unsaved, and whether it's improving in the background.
- Actions on each card: **New chat**, **Save** (if unsaved), **Delete**, with the confirm step inside the card. Paths, checksums and version history sit under "Details".
- A smaller "Base models" section lists the shared downloads and which models use them.

### 9. Settings (a modal, like chat apps)

Tabs: **General** (appearance, private chats by default), **Personalisation** (About you, memory list and controls, writing style), **Improvement** (background tuning defaults: on power only, idle only, how many versions to keep), **Account** (sign in, recovery, encrypted archive), **This Mac** (connection, pairing, runtime status). This replaces the current Account page and the connection page once paired.

### 10. First run

- Unpaired: one welcome screen with the promise ("Your own AI models, made for your work and running on your Mac. Free, unlimited, private."), **Download for Mac**, and "Already installed? Connect" underneath.
- First chat: the model proposal card is the onboarding. No setup wizard.

## Visual language

- Keep the current palette and type scale; solid surfaces. Translucency only on the sidebar and the docked composer, falling back to solid under Reduce transparency.
- One reading column (about 720px) for chat. Cards use a 16px radius, hairline borders and no heavy shadows.
- Motion: short fades and height changes only. Background improvement is shown as text, never an animated glow.
- Plain-language labels: "model" and "version" instead of "adapter"; "Delete model" and "Free 2.4 GB" instead of "Release storage reference".

## How existing features map

| Today | After |
| --- | --- |
| Conversation | Quick chats, and chats inside a model |
| Create a tool (tool builder, one-time task) | Creating a model from a chat; a CSV answer as a result card with **Save model** to rerun on the next export |
| CSV trends | A chat with a CSV ("monthly…") → the existing review step as an inline card → a saved model for that report |
| Tune with your examples (chat settings) | Background improvement, plus Good / Needs work feedback |
| Tools & tasks | Models (saved models) and Recent chats |
| Activity | Mac status chip → queue popover; full log on demand |
| Account & storage | Settings modal plus the Models page |
| Saved models on this Mac (hidden panel) | Models page |
| Cross-chat memory (account switch, same-model only) | About you (all models) plus model memory, with a visible memory list |
| Writing style and saved notes | Part of About you |
| Context from this chat | Kept, plus pins and summaries |

## Phases (each shippable, tested and screenshotted)

1. **Shell**: new sidebar (Models with nested chats, Recent chats), chat as home, Models page route, settings modal and the Mac status chip. Existing models map to today's saved tools and tuned adapters. Old pages stay reachable while later phases move them.
2. **Conversation**: docked composer, message styling, action row with feedback, the model pill in the header, and the inline model proposal, download and ready cards.
3. **Model lifecycle**: the model page, Save and Delete with storage figures and the separate chat choice, and the unsaved-models reminder. Needs companion endpoints for model records, saving and deletion that reuse today's storage release.
4. **Files in chat**: attachments as chips, CSV result cards, the monthly review as an inline card. Retire the Create a tool and CSV trends pages.
5. **Context and memory**: window sized to the Mac and model, pins, rolling summaries, a local embedding model for meaning-based recall, About you plus model memory, the memory chip and the memory list in settings, and model suggestions from repeated quick chats.
6. **Continuous improvement**: companion work for example collection (including feedback, edits and memory), low-priority queued runs that yield to interactive work, idle and power checks, evaluation gates, version history and rollback; then the status line, improvement notices and model-page controls.
7. **First run, settings, empty/error/offline states, accessibility and polish**. Update PRODUCT.md, DESIGN.md and the API contract.

Phases 1, 2, 4 and most of 7 are interface work on the existing API. Phases 3, 5 and 6 add companion and engine features and need real-Mac testing with actual model output.

## Checks

- Keep the existing web tests passing, updating DOM expectations where screens move. Add tests for the new routes, inline cards, model pill and lifecycle actions.
- For phase 6: tests for queue priority and yielding, a candidate that fails its checks staying unpromoted, rollback, idempotent restarts, and private chats never entering the example set. Then a real run on the Mac with an actual model output.
- Screenshot every phase in light, dark and phone with sample data (headless, with the same cleanup as before).
- For phase 5: tests that pins and the current request always fit, summaries never displace recent exchanges, recall falls back to keywords without the embedding model, private chats never create or read memory, a memory containing instructions stays quoted data, and Undo and Delete all remove memory everywhere it is used (including the archive). Then a long real chat on the Mac.
- Verify in the Mac app at the end of phases 2, 3, 5 and 6.

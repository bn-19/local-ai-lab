# Product

## Register

product

## Users

People who want to use AI on their own computer for professional or everyday work. They know the job they want done and can describe it in their own words. The initial team combines industrial engineering and ML/statistics/software experience.

## Product Purpose

Let people describe a process in their own words and carry it out with a suitable local model. Local Lab should understand the outcome, determine hardware and software requirements, acquire the model, adapt it to the work and keep it available in a familiar conversation.

## Intended task flow

1. The person describes the outcome they want and supplies any material the job itself needs, such as a spreadsheet to analyze or an email to answer.
2. Before downloading, Local Lab checks the required capability against available runners, memory, disk and cached model identities. The person approves the proposed download. A local model then interprets open-ended requests into an outcome, deliverable and constraints.
3. The chat configures inference for the request and available context. Explicit bullet counts, word limits and JSON output can be checked directly and repaired. With examples of repeatable answers and a compatible MLX model, the person can also train and compare weights on this Mac.
4. The person can continue a general chat past 40 exchanges with the same model or adapter. When the complete conversation no longer fits, the app keeps recent exchanges and retrieves relevant passages from earlier in that chat. Open **Context from this chat** to inspect the words supplied from either speaker. Facts the person pins stay in every reply of that chat. When turns are left out, a background job on this Mac summarises them in blocks of eight, after any reply and never ahead of one, and **Using earlier parts of this chat** opens the context panel with the pins, summaries and recalled passages. The chat's context window is sized to the model and to this Mac's free memory (at least 8,192 tokens; MLX chats stay at 8,192).

The default conversation accepts new subjects without adding a workflow for each. Model choices come from the reviewed catalog and managed runtimes. Specialized runners handle capabilities such as image generation, retrieval of public sources, and calculations from an attached CSV. Tasks requiring other tools or modalities need further runner support.

In a general conversation, choose **Check installed models** to queue a comparison on synthetic examples. The checks measure exact results, format and multi-turn corrections. New conversations can use scores for the tested model revision and runtime. The Mac share sheet lets a person take a specific answer into another app of their choice.

For quarterly product sales, a person attaches a sales CSV and asks which product sold the most last quarter. The Mac prepares a pinned local model and compares its original and tuned weights on ten held-out questions about ranking, comparisons and unsupported requests. A candidate must pass every check before the first answer. DuckDB calculates net units from the file. A follow-up can compare the same leaders with the preceding calendar quarter.

Files go into the chat: **+ › Attach file**, drag and drop or paste. The file is processed on this Mac and excluded from training. A monthly reporting question with a CSV opens the monthly definition for review as a card in the chat; nothing is calculated until the person confirms it. The answer is a result card with a chart, the exact table, **Download CSV** and **Save as a model**, which saves the confirmed rules as a model. The model page runs it on the next export (**Run on a new file**). A question that asks for something repeatable, or **Save as a model** on a sales answer, opens **Make this a reusable model** in the chat: the same review, approvals, progress and Stop as before, ending with the model listed under Models. One-off reports, dashboards and documents are listed under **Other saved work** on the Models page; CSV dashboards, text and document tasks that are not chats remain under More › One-time task.

Models collect the work a person keeps: a chat they make into a model (••• › **Make a model for this**), a reusable tool, a saved monthly report or a personal profile. Each model has a page with its purpose, base model, size on this Mac, last use and chats, and starts new chats in that model. A model stays **In use** until the person saves it. Unsaved models left unused for a week get a reminder in the Mac status popover; Local Lab never deletes them on its own. Deleting a model frees only the files that are its own, shows the exact space before confirming, keeps chats by default and keeps any base model that other models or the kept chats use. Deleting weights and forgetting chats stay separate choices. A new chat in a model made from a chat currently runs on that model's base model; reusing its tuned weights for new chats comes later.

The quarterly workflow uses a predefined model and evaluation set. General weight tuning uses reference answers the person approves. They can write training and validation examples or approve drafts from the chat’s local model. The two final test examples must be written separately by the person. Approved drafts keep their source even when edited. Broader model discovery and evaluation of open-ended quality remain future work. Picture conversations select a pinned Stable Diffusion 1.5 checkpoint on compatible Macs. Before the first picture, Local Lab checks generation and editing on a separate example. A follow-up uses the preceding saved picture and scene description.

## Brand Personality

A calm, clear and approachable working direction. Use plain language, useful progress and truthful uncertainty. Local Lab is a provisional name.

## Anti-references

Avoid a technical model-store front page, a dense terminal interface, unsupported accuracy percentages and theatrical agent chat. No decorative AI glow or jargon-heavy onboarding.

## Design Principles

1. Put the user's job first: purpose and selected file before model infrastructure.
2. Offer one clear next action at each step: Review setup, Create tool, Stop, Open saved tool.
3. Replace completed setup with visible work in the same place. Never require Activity to understand a run.
4. Use plain English and real on-device state. Counts belong to their actual phase; never invent an overall percentage or ETA.
5. Explain file handling and downloads before consent. CSV rows are calculation inputs, not training examples for the current learning recipe.
6. Keep diagnostics on demand. Model identities, scores, weights and raw logs are evidence, not the default story.
7. Make endings explicit and recoverable. A retained original model is a valid outcome, not a failure. Existing tools stay separate from a new run.
8. Keep keyboard controls stable during polling and announce phase changes without reading every iteration.

## Accessibility & Inclusion

Use native controls, keyboard navigation, visible focus, text alongside status colors and reduced-motion support. Target WCAG AA contrast as an implementation baseline.

## Memory

**About you** keeps short notes about the person (at most 200, 300 characters each) on this Mac. Local Lab adds one when a sentence starts with "Remember…" ("Remember that I sign as Sam"), removes matching notes only for an explicit "Forget that I/my…", "Forget my…" or "Forget what I said about…" (a casual "forget that, use the other venue" changes nothing; a match needs the note's phrase or most of its words), and offers Undo for removed notes. The reply is saved first and memory is checked after it, so Stop never loses a reply and undoes any half-made memory change. While **Learn from how I use Local Lab** is on, it lets the chat's own model propose at most two notes when a message clearly says something about the person (their name, role, where they work or live, or what they prefer, usually or always do). Proposals are treated as untrusted: anything that reads like an instruction, a link, code or a secret is dropped. Notes reach replies as quoted "saved notes about the user", never as instructions. **Use memory across models** shares About you with every model; off, each model keeps only its own notes, and a model page can turn About you off for that model. Private chats, chats with memory turned off and personal-profile chats never read, create or change memory. Notes reach email drafts only as quoted saved notes, never as the writing style. About You notes go into compatible encrypted workspace archives and join the destination’s existing notes on restore. When a workspace contains named models or model-only notes, Local Lab lists what stays on the original Mac and asks you to confirm a partial archive. The archive keeps chat history, supported attachments, and compatible account memory. Affected chats restore separately and keep their history within the chat. Delete all removes About you, every model's notes and the Undo list from this Mac and from later archives, and deleting the account deletes it. Deleting a chat does not delete notes it created: they are the person's, listed and deletable in Settings › Personalisation.

## Continuous improvement

A model made from chats can get better at what the person uses it for, in the background, on this Mac. It learns only from replies the person rewrote with **Edit** (their version, which takes precedence over any other signal for that reply), replies they marked **Good**, a reply marked Good right after one marked **Needs work** (the correction), and replies they pinned. Edited replies require a separate opt-in for weight tuning. Only new edits saved with that permission and effective chat memory on are eligible. Older and restored edits stay visible without becoming examples. Private chats, private turns, chats with memory off, deleted chats and replies whose rating was excluded from tuning are never used. Examples are worked out from the model's chats each time, deduplicated, kept on this Mac with where each came from, and never sent anywhere.

A run is the lowest-priority job on the one Device queue. Replies and every other job go first; a new request cancels a waiting run and stops a running one before anything changes. By default a run starts on its own only when at least 10 examples exist and 8 are new, at most every 6 hours, after 10 idle minutes, on power (an unknown power source waits unless the person allows it), and when the Mac has the memory, free memory and free disk its tuning recipe asks for (see **Tuning on Macs with 16 GB or more** below). **Improve now** on the model page skips idle, power and interval, but still waits its turn. Pause is per model and for all models.

Scheduled improvement is off until you turn it on for this account on this Mac. A new model that can improve on this Mac in either way (weight tuning or learned preferences) can suggest reviewing the account setting once; a model that improves only through learned preferences, such as an Ollama general chat, describes the short style guide written on this Mac from replies marked Good, used in its chats when memory is on, and that can be turned off, and says nothing about weights or versions. A model that can do neither is not asked. Review account settings opens Settings › Improvement without enabling anything. Not now dismisses it for that model only. Model cards and pages then show plain progress, such as "v3 · learned from 12 replies", "Waiting for 5 more feedback examples" or "Waiting for power", and what the latest run did. Improve now is a separate one-time request. A new version replaces the current one only when, on the same tests as the active version, it improves at least one held-out example from the person’s work, passes both fixed checks, and keeps every case the active version got right. Otherwise it is discarded and the reason is shown under **Tried, not kept**. Versions are numbered (v1 is the original), can be gone back to, and at most 1–5 earlier versions (default 2) are kept; older ones are freed through the normal storage release with a journal.

### Tuning on Macs with 16 GB or more

**Tune with examples**, a request to train a model, and continuous improvement all run the same LoRA training on the reviewed 4-bit model. There is no fixed memory line: each recipe has an estimated training peak, and a Mac gets the fullest recipe whose peak fits within 37.5% of its memory (`lib/mac-capability.mjs`, `lib/tuning-tiers.mjs`). The same rule decides which models each Mac is offered for chat. With today's estimates that works out to:

| Mac (total memory) | Recipe | Needs before a run (estimates) |
| --- | --- | --- |
| 22 GB or more (every 24 GB and larger Mac), Apple silicon | Full: LoRA on 8 layers, rank 8, examples up to 1024 tokens, 40 steps (estimated peak 8 GB) | 8 GB free memory, 8 GB free disk |
| 16 to 21 GB, Apple silicon | Lighter: LoRA on 4 layers, rank 4, examples up to 768 tokens, 30 steps (estimated peak 6 GB) | 6 GB free memory, 8 GB free disk |
| Under 16 GB, or not Apple silicon | No tuning; chatting still works | — |

`npm run simulate:macs` shows what each Mac from the MacBook Neo to a 512 GB Mac Studio gets.

The lighter recipe uses the same held-out checks and the same rule for keeping a version, so it never replaces a better one; it may simply learn less. Eligibility uses unrounded bytes (GiB for memory, decimal GB for disk). The 6 GiB MLX allocator setting is a guideline. Training peak memory and performance on a 16 GB Mac are unmeasured, and the app does not guarantee that a run will finish. Every run records its recipe in its manifest and result, and the model page marks versions made with the lighter recipe. The reviewed sales, email and reusable-tool recipes and personal profiles still need 24 GB.

Examples from the same turn or with the same normalized request are kept in the same training, validation, or held-out group. A run that fails (a bad result, a check that cannot start, a version that cannot be bound) still counts as an attempt, so the 6-hour interval applies before the next automatic try; a run the person stops does not count. If a chat it learned from is deleted, has memory turned off or loses its Good rating while the run trains, the run stops or its result is discarded before it can become the current version. Earlier versions that were kept stay as they are: a version trained before a chat was deleted keeps what it learned until that version, or the model, is deleted.

### Learned preferences

Weight tuning needs an MLX general chat and a Mac with room to train. **Learned preferences** work on any Mac and any local runtime, Ollama included. From replies marked Good (never private chats, private turns or excluded ratings), a background job asks the model's own local runtime for a short guide, at most 180 words, to what the person wants: format, structure, tone and length. The prompt asks it to leave out project facts, people, names, dates and example content. The guide is treated as untrusted model output: one that is empty, too long, starts with chatter, contains chat markup, JSON, a link or an address, or copies eight words in a row from a reply is discarded, and the reason is shown on the model page ("Last try not kept: …"). A kept guide becomes the next numbered version and is added to memory-enabled general chats using that model as a quoted guide in the instructions: style only, never facts, commands or permissions, and the latest request wins. Its turns record `preferencesVersion`. The model page shows "Learned from 9 replies marked Good", the guide itself, **Turn off** (replies stop using it and no new guide is learned until it is turned on again) and **Go back to the earlier guide** (up to 5 guides are kept).

It uses the same opt-in, per-model pause, idle and power rules and the same lowest-priority job as weight tuning, with lower thresholds because it is one short local generation, not a training run: at least 3 replies marked Good that fit the guide’s input, 3 new since the last guide, at most one guide every 30 minutes per model, and no memory or disk minimum. Where weight tuning can run, it goes first; the guide applies on top of whichever weights version is current. **Improve now** runs the guide when the weights can’t be tuned right now (another runtime, too little memory or fewer than 10 examples) and at least one reply marked Good that fits is new. A guide learned before a chat was deleted keeps what it learned until a newer guide replaces it, it is turned off, or the model is deleted. How good the guides are depends on the local model and has not been measured.

Limits, stated plainly: only general chats on MLX can tune weights today (email models and Ollama chats show why not, and Ollama general chats improve through learned preferences instead). The two fixed checks score exact output strings. They do not measure isolation between named models. Held-out examples from the person's own replies are free text, so they pass when the new reply is close enough to the reply the person approved: a deterministic word-overlap and character-similarity score of at least 0.6 after normalising case, punctuation and spacing. That is a rough proxy, not judged quality: a reply that says the same thing in very different words can fail, and a near-copy with one wrong fact can pass. The tuning quality and how long a run takes on a given Mac have not been measured yet; nothing in the app claims a speed or quality figure it did not measure on that Mac.

## First run and states

A fresh install opens on the new-chat landing with a short welcome above the main composer ("What do you want help with?"): one line on what Local Lab is (private, free, no usage limits, no account), what it checked on this Mac (memory, free disk and whether the local engine is ready, from the Mac's own readings) and the first text model download with its name and size. Nothing downloads until the person chooses **Download · <size>**; they can also just ask, and the chat asks for approval first. The download can be stopped. **Skip intro** hides the welcome for good on that device, and it never shows once there is any chat or model. A browser that is not paired sees how to get the Mac app, or, on the Mac's own workspace, that it is waiting for the app's pairing token.

Every page uses the same small set of states: a skeleton while content loads, the companion's actual error with **Try again** when loading fails (never an empty list that looks like "nothing saved"), a plain empty state, and a stopped state for cancelled work. When the paired Mac stops answering, a banner says so with the real error and **Retry**, the Mac chip in the sidebar shows **Mac not responding**, and the composer keeps the draft but does not send until the Mac answers again. Polling keeps trying in the background.

**Settings › General › Your data** says where data lives (on the Mac, in Local Lab's own folder) and links the existing ways out: an encrypted export (local workspace, signed-in account), Memory, model storage and Delete account and its data (deleting the local account; downloaded models stay for other accounts). Each says why it cannot be used yet when that is the case. Relay is shown as off unless the person turned it on.

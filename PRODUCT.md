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

The quarterly workflow uses a predefined model and evaluation set. General weight tuning uses user-provided reference answers. Broader model discovery and evaluation of open-ended quality remain future work. Picture conversations select a pinned Stable Diffusion 1.5 checkpoint on compatible Macs. Before the first picture, Local Lab checks generation and editing on a separate example. A follow-up uses the preceding saved picture and scene description.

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

**About you** keeps short notes about the person (at most 200, 300 characters each) on this Mac. Local Lab adds one when the person says "Remember that…" or "I prefer…", removes matches for "Forget that…", and, while **Learn from how I use Local Lab** is on, lets the chat's own model propose at most two notes when a message says something about the person. Proposals are treated as untrusted: anything that reads like an instruction, a link, code or a secret is dropped. Notes reach replies as quoted "saved notes about the user", never as instructions. **Use memory across models** shares About you with every model; off, each model keeps only its own notes, and a model page can turn About you off for that model. Private chats and personal-profile chats never read, create or change memory. Memory goes into the encrypted workspace archive (restored notes join existing ones; model-specific notes come back as About you notes because restored models get new ids), Delete all removes it from this Mac and from later archives, and deleting the account deletes it.

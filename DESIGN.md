# Local Lab design direction

## Physical scene and theme

A person brings a question, a draft, an idea or a file. Follow the Mac’s light or dark appearance. Give the request and the resulting work room to stand out.

## Layout

The app uses the chat-app shell described under App shell. Once paired, it opens to a new chat when the companion supports conversations. The composer accepts an ordinary text request. Show shortcuts for the workflows the connected companion supports, and make task-specific inputs available when needed. Recent work reopens conversations, documents and reports. A saved monthly report can be reused directly with another CSV.

For a monthly report, show the source filename and question, then group the mapping into Dates and Measure. Put the actual download status and Stop near the top. A person can confirm the CSV columns during setup. Preserve their edits when model suggestions arrive. Above the exact monthly table, show the report period, total, included row count, chart and save action. A missing month stays a gap. Default a reusable tool to dates from the next CSV and offer a fixed range under Reuse settings.

On Create a tool, initial setup asks for the purpose and a selected CSV. Disclose column mapping when needed. Review shows the purpose, filename, expected downloads and file handling. Technical selection and training evidence are under Details.

Create immediately replaces setup in place with current on-device progress and a stable Stop control, including while the creation acknowledgement or queue is pending. Use four real phases: check the starting model, learn from examples, test the result, save. Show counts only when backend state supplies a phase-local count. No overall completion bar or guessed ETA. Replace raw worker text with a bounded plain-language phase; retain the raw evidence under Details.

Ready leads to Open saved tool. Stopped, interrupted, failed and disconnected states explain the safe next step. An unknown creation acknowledgement must lead to checking saved tasks rather than an automatic duplicate request. A saved tool puts Ask your saved tool and its latest answer first. Diagnostic Activity is secondary. Use the actual native Mac viewport as the layout baseline.

## App shell

A sidebar on the left, the work on the right, like ChatGPT and Claude.

- **Top:** the Local Lab mark, **New chat**, and **Search**, which filters chat titles and saved turns in both lists.
- **Models:** each model the person has, expandable to show its chats, then **+ New model**. The heading opens the Models page and a model opens its model page. Companions with `features.modelLifecycle` send model records (`state.models`); older companions fall back to deriving a model from a saved reusable tool, a saved monthly CSV report, a personal profile, or the chats that share one exact tuned adapter (`web/src/models-index.js`).
- **Recent chats:** every chat, grouped by local calendar day as Today, Yesterday, Previous 7 days and Older. Empty groups are omitted. A chat that belongs to a model shows the model's name in small muted text after its title. Titles and model names truncate with an ellipsis; the current-row fill stays inside the sidebar padding.
- **More:** Create a tool, CSV trends, Tools & tasks and Activity stay reachable here until later phases fold them into chats and models.
- **Footer:** the account button, which opens Settings and shows the account initial when signed in, and the **Mac status chip**: a dot, "On this Mac" and the live device queue ("1 job running · 2 waiting", otherwise the Mac's chip name). Unpaired, the chip opens pairing. Paired, it opens a small popover (about 280px wide, anchored above the chip and kept inside the window) with the running and waiting jobs, **Full activity log** and **Mac settings**. When unsaved models have gone 7 days unused it adds one line, "2 unsaved models are using 4.2 GB: Review"; Review opens Models filtered to unsaved models. Nothing is ever deleted automatically. The popover lives outside the sidebar so it is never clipped. Escape closes only the popover, and moving focus out of it closes it.

Rows are 34px with 14px text and 12px section labels. Hover is a subtle ink fill; the current chat, model or view gets a quiet accent tint, a heavier weight and `aria-current="page"`. A chat's status shows beside its title only while it is sending, queued, replying or needs attention.

On desktop, a toggle button (`aria-expanded`, `aria-controls="sidebar"`) collapses the sidebar; the choice is saved in `localStorage`. At 800px and below the sidebar is a slide-over with a dimmed backdrop. It is closed by default and closes on Escape, a backdrop click or any navigation, returning focus to the toggle. A closed sidebar is `inert`; while the slide-over is open, `<main>` is `inert`.

**Models page:** a thin storage bar ("4.2 GB used by Local Lab · 120 GB free on this Mac", measured by the companion), then one solid card per model with its name (which opens the model page), kind and status (In use or Saved), plain purpose, last used, number of chats and size on this Mac. With model records a card offers **New chat** (chat and profile models) or Open tool / Use report, **Save** while the model is unsaved, and a quiet red **Delete**, which opens the delete step inside the card. Older companions keep one action per card (Open tool, Use report or Open latest chat).

**Model page:** "← Models", the name with Rename (name and purpose edited inline), the purpose, then **New chat in this model** (or Open tool / Use report), **Save model** while unsaved and **Delete model**. Facts: Status, Base model (short name, revision, whether it is shared), Size on this Mac (its own files, then the base model) and Last used, then its chats. Every figure comes from the companion.

**Delete step** (page or card, never a browser dialog): "Delete <name>?", what deleting removes, the exact space freed for the chosen option ("Frees 84 MB on this Mac"), what is kept and why (a shared base model, a base model the kept chats need), and Keep chats (default) / Delete chats too when the model has chats. The confirm button names the space ("Delete and free 84 MB"); Cancel returns focus to Delete. A model that is busy cannot be deleted until its job ends. After deleting, a toast reports the space actually freed and the view returns to Models. With no models, a short empty state explains what a model is and offers Create a tool (whenever More › Create a tool is available, including on older companions) and Monthly CSV report.

**Settings** is a native modal `<dialog>` with vertical tabs (General, Personalisation, Account, This Mac) that follow the ARIA tabs pattern. Focus stays inside, Escape or a backdrop click closes it, and focus returns to the control that opened it, or to the sidebar toggle and then `<main>` when that control is hidden or inert (the closed phone slide-over). General holds Appearance (System, Light or Dark), applied as `data-appearance` on `<html>`. Personalisation points to the per-chat writing style and memory controls. Account hosts the local account workspace in small groups with 13px muted headings: Profile, Memory, Security (password and Create a recovery code on one row), Encrypted workspace, Model storage and Danger zone, where Delete account is a quiet destructive button that reveals the confirmation form. Headings inside the dialog sit below its `<h2>`. Creating an account or signing in from Settings closes the dialog. When sign-in is required, the account page takes over the main view instead. This Mac shows the connection, the Mac, the device queue, Check connection and Disconnect; Check connection reports its result in the This Mac panel (`#connection-detail`) while the dialog is open. On phones, the dialog fills the screen and its tabs scroll in a row.

## Color tokens

Use the paired appearance tokens in `web/src/styles.css`. All colour and glass tokens, light and dark, are defined there once; the system dark block and the pinned `data-appearance="dark"` block share one documented token set, and `liquid-glass.css` only consumes them. They follow the system unless Settings pins Light or Dark through `data-appearance`; token rules use `:where()` so the accessibility fallbacks below always win. Light mode uses a near-white canvas and steel blue actions. Dark mode uses charcoal surfaces and a pale blue accent. Amber is reserved for caution. Text and native controls adapt along with the window.

## Appllama design references

| Reference | Screen IDs in Appllama | Pattern used in Local Lab |
| --- | --- | --- |
| Claude, Home and Add to Chat | `6473753684/oth_4xxu2`, `6473753684/oth_vtujo` | Group the prompt and optional input sources into one composer. |
| Notion, Workspace Home and source picker | `1232780281/oth_m32gb`, `1232780281/oth_b92te` | Bring recent work within reach and keep attachment choices next to the task. |
| Goodbudget, Income vs Spending | `471112395/oth_wa746` | Pair the chart with exact figures in the same report. |
| Budget, Net Worth Trend | `1525179720/oth_nyywf` | Put the period and headline value where the reader first looks. |

## CSV dashboard

Title, then one summary line naming the measure, entries used and any filter. Key figures share one panel with fine dividers; the first figure leads in the accent at display size. Charts use one accent for the leading mark (the latest point on a trend, the highest group on a comparison) and quiet tints for the rest, dashed hairline grids, a solid baseline and direct value labels. Exact values stay one disclosure away under each chart.

## Monthly report, Activity and saved work

The monthly report uses the dashboard's chart language: rounded axis steps, a soft fill under each observed run, a dot on every observed month with the latest one leading and labelled, and a shaded band where a month has no data. Activity puts the current job and a status pill above a connected step indicator, then recorded steps as a vertical timeline and measured timing as one strip. Tools & tasks groups rows into two panels, each row with an icon for its kind; reusable tools carry the primary action.

## Conversation

**New chat:** the greeting "What can I help with?" and the composer, centred, with up to six starter chips below, most relevant first (Write an email, Analyse a spreadsheet, Fix my code, Explain something, Research a question, Plan a trip, Create a picture), shown only for workflows the companion supports. A chip sets the workflow and a placeholder; it never sends. Attach a CSV and Private chat live in the composer's **+** menu; a chosen private chat or file shows as a removable chip in the composer. "Protect your saved chats" is a slim dismissible banner on the new-chat landing only; dismissing it hides it for the rest of the browser session. Private chat in the + menu is a checkable menu item (`menuitemcheckbox`). Research chats name their public sources in the model pill's popover, not in a caption above the composer.

**Open chat:** one 720px reading column. A compact sticky header holds the truncated chat title, a model pill ("<model> · Tuned · On this Mac") whose popover lists the model, base model and revision, runtime and tuning state, and a ••• menu with Chat settings (a drawer above the messages), Private chat (shown, not changeable, once a chat exists), Save writing style and **Make a model for this** (with model records; it becomes **Open <model>** once the chat belongs to one). In a model's chat the pill shows the model's name. A new chat started from a model shows "New chat in <model>" under the greeting and "Message <model>" in the composer. There is no Change model item until the companion supports switching. The composer docks to the bottom of the column and never covers the last message.

**Messages:** the person's message is a soft right-aligned bubble (at most 75% wide). A reply has no bubble: full reading width, 16px text at 1.65 line height, after the small Local Lab mark. Results that are objects keep their own surface: an email draft is a sheet, research sources and trip days are cards, pictures have a hairline edge. An action row under each reply shows on hover or focus, always on the latest reply and on touch screens: Copy (with a fallback), Share where available, and Good / Needs work as toggle buttons (`aria-pressed`) saved on this Mac. There is no Retry on a finished reply until the companion can regenerate.

**Inline states:** setup appears as a card in the message flow. Needs a model: "This chat needs a local model", the base model, "2.1 GB download · runs on this Mac", the reason, **Download and continue** and Not now. Only the card's button approves a download; Send and Enter never do. Downloading: the stage text, a progress bar only when the job reports real byte counts, and Stop through the normal job cancel. Ready: one line, "<model> is ready", which stays with the reply that needed it. Public lookups use the same card ("Look this up on NASA?" with the exact search term). Work in progress is a quiet "Thinking…" row with Stop; an error is an inline card with Retry; a stopped request is a muted row and keeps the question in the composer. "Thinking…" fades in once and does not pulse. A status line (`role="status"`) is always present for screen readers, collapsed while empty.

## Liquid Glass material

`web/src/liquid-glass.css` layers a translucent material over the base tokens, reserved for the two pieces of chrome that float over the work: the sidebar (an inset sheet) and the composer. Notices, open chat settings, the follow-up field, popovers and the settings dialog are solid. The material is a lightly blurred tint with one top rim and a soft neutral shadow. Panels that hold the work (activity, charts, reports, saved tools, results) are solid surfaces with hairline edges and no shadow; controls are solid capsules; selection is a quiet accent tint. No coloured glows, sheens or ambient gradients behind the canvas. Glass never animates on its own. Reduced transparency, increased contrast and browsers without `backdrop-filter` fall back to opaque surfaces. WebKit does not report the macOS Reduce transparency setting to the page, so the Mac app sets `data-reduce-transparency` on the root element at load and whenever the setting changes; the stylesheet treats it like the media query. Buttons respond to press with a colour change only, no scaling.

## Typography and shape

System sans-serif with 14–16 px body text, 12 px labels (11 px only for uppercase eyebrows and chart axis text) and a 32 px main heading. Medium-weight labels, tabular numerals for measured values, 16 px radii for cards, the sidebar and dialogs, 22 px for larger work panels, capsule controls and hairline borders. The sidebar uses 14 px items and 12 px section labels. No external fonts or remote assets.

## States and copy

Use actual connection and job states: downloading, queued, running, evaluating, ready, failed and cancelled. Only fictional sample data carries a sample badge. Never invent progress or model results. Keep native field labels and actionable errors. Use layout and disclosure to explain workflow boundaries; preserve data provenance and training limits as structured facts. Workspace Activity follows the selected task. The separate Monitor and explicitly labelled device queue counts remain global. Stable control IDs, semantic current-navigation state and safe text rendering serve users, developers and agents.

## Motion and accessibility

Short color/opacity transitions only; honor prefers-reduced-motion. Native labelled file input and buttons, aria-live feedback, semantic headings and visible focus. Explain the output in words, never color alone.

## Creation status and motion

Lead with one live status: a small Step N of 4 label only during active work, one plain-language heading, one helpful sentence, actual current-step progress when available, and a visible Stop. Queued requests say Waiting to start and never mark a step active. Hide the numbered workflow under View all steps; its rows are explanatory, not radio controls. Keep diagnostics separately under Details.

Keep purpose and filename as context above one operation surface. Keep the live phase, explanatory sentence and measured bar together; reserve their space so Stop and disclosures do not jump. On a meaningful phase change, briefly overlap the outgoing and incoming status using opacity and a restrained 2px shift. The outgoing copy is inert and hidden from accessibility, and transitions are interruptible. Urgent Stop and recovery feedback bypass the transition. Count-only polls never replay that transition or replace controls. A thin bar moves only to a real current-step count, with an immediate reset between steps; no overall percentage, ETA, looping spinner or idle motion. Stopping and terminal copy replace active work immediately. Reduced motion skips status transitions and bar easing while retaining all information.

A compact layered-tool instrument sits beside the measured count, outside the text transition. Its base, learning layer and testing surface respond to actual phases. New backend counts trigger one finite seating motion and contact acknowledgement; identical polls do nothing. Waiting is a static outline, stopping/recovery cancels effects immediately, and only verified Ready shows the assembled seal. Reduced motion keeps the same explicit phase composition without movement. The instrument is supplementary; the labelled count and bar remain authoritative.

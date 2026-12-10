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
- **Models:** each model the person has, expandable to show its chats, then **+ New model**. The heading opens the Models page. Until the companion stores model records, a model is a saved reusable tool, a saved monthly CSV report, a personal profile, or the chats that share one exact tuned adapter (`web/src/models-index.js`). Chats in a model are not repeated under Recent.
- **Recent chats:** quick chats grouped by local calendar day as Today, Yesterday, Previous 7 days and Older. Empty groups are omitted.
- **More:** Create a tool, CSV trends, Tools & tasks and Activity stay reachable here until later phases fold them into chats and models.
- **Footer:** the account button, which opens Settings and shows the account initial when signed in, and the **Mac status chip**: a dot, "On this Mac" and the live device queue ("1 job running · 2 waiting", otherwise the Mac's chip name). Unpaired, the chip opens pairing. Paired, it opens a small popover with the running and waiting jobs, **Full activity log** and **Mac settings**.

Rows are 34px with 14px text and 12px section labels. Hover is a subtle ink fill; the current chat, model or view gets a quiet accent tint, a heavier weight and `aria-current="page"`. A chat's status shows beside its title only while it is sending, queued, replying or needs attention.

On desktop, a toggle button (`aria-expanded`, `aria-controls="sidebar"`) collapses the sidebar; the choice is saved in `localStorage`. At 800px and below the sidebar is a slide-over with a dimmed backdrop. It is closed by default and closes on Escape, a backdrop click or any navigation, returning focus to the toggle. A closed sidebar is `inert`.

**Models page:** one solid card per model with its name, kind, plain description, last used and number of chats, plus one action (Open tool, Use report or Open latest chat). With no models, a short empty state explains what a model is and offers Create a tool and Monthly CSV report.

**Settings** is a native modal `<dialog>` with vertical tabs (General, Personalisation, Account, This Mac) that follow the ARIA tabs pattern. Focus stays inside, Escape or a backdrop click closes it, and focus returns to the control that opened it. General holds Appearance (System, Light or Dark), applied as `data-appearance` on `<html>`. Personalisation points to the per-chat writing style and memory controls. Account hosts the local account workspace; when sign-in is required, the account page takes over the main view instead. This Mac shows the connection, the Mac, the device queue, Check connection and Disconnect. On phones, the dialog fills the screen and its tabs scroll in a row.

## Color tokens

Use the paired appearance tokens in `web/src/styles.css`. They follow the system unless Settings pins Light or Dark through `data-appearance`; token rules use `:where()` so the accessibility fallbacks below always win. Light mode uses a near-white canvas and steel blue actions. Dark mode uses charcoal surfaces and a pale blue accent. Amber is reserved for caution. Text and native controls adapt along with the window.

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

A calm reading column: the person's message is a tinted bubble on the right; each reply starts with the small Local Lab mark and reads as 16 px text up to 66 characters wide. The header carries a pill naming where the chat runs. Results that are objects get their own surface: an email draft is a sheet, each research source is a card, each trip day is a card with a route down its stops, and pictures sit on a soft shadow. The chat list lives only in the sidebar.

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

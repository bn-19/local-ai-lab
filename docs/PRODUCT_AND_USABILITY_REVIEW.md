# Local Lab product and usability review

## Where the product earns a second use

The most promising customer is an operations lead or independent consultant who receives the same confidential export every month. Local Lab lets that person confirm which dates and amounts count, see which rows were excluded, and apply those rules to the next compatible CSV. The second file needs no model run. The first report takes setup time. The third report is where the product should prove its value. [CSV trends and calculation limits](CSV_TRENDS.md)

Repeatable reporting is already available in Excel through Power Query. A buyer who already has a working query needs a concrete reason to switch. A more promising first test is someone who still rebuilds a monthly report by hand and needs to explain a number to a client. [Microsoft Power Query](https://learn.microsoft.com/en-us/power-query/power-query-what-is-power-query)

Email replies has a different tradeoff. Authoring every outgoing sentence gives the user control over facts and commitments, but it also consumes much of the time drafting would normally save. Clarifying a missing case reference could be valuable even when composing a short reply is easy. Compare that benefit with the user's own snippets and mail client. Outlook already offers drafting inside the message window. [Local Lab reply rules](EMAIL_REPLY_TOOL.md) · [Outlook drafting](https://support.microsoft.com/en-us/outlook/copilot-pages/draft-an-email-message-with-copilot-in-outlook)

## What the design review changed

The earlier reply screen put the source and the result more than a screen apart. The desktop layout now shows them side by side. Approval sits beside its checkbox, while timing, saved rules and finished activity each have a disclosure. The tool library groups reusable email, sales and CSV tools together. Its navigation stays selected when a saved email tool opens. A narrow glass border frames the workspace and leaves the reading surfaces opaque.

One discoverability question remains. A new user looking for a monthly report can reasonably start at either **Create a tool** or **CSV trends**. Observe their first choice and whether they reach the correct calculation unaided. Also watch whether a user can distinguish an empty month from a zero total and explain which rows contributed to the result.

## A two-week pilot

Recruit six people who already prepare a recurring report. Have each use three successive exports and compare the agreed totals, exclusions and hands-on minutes with their usual process. Count initial setup. A proposed threshold for further investment is four of six independently returning to the saved tool, matching agreed totals, and a 30% reduction in median hands-on time.

For participants who also handle customer replies, compare ten representative messages with their usual method. Include time spent writing approved sentences, resolving clarifications, reviewing and copying. Record omitted details, unsupported commitments and unnecessary clarifications. Look for voluntary repeat use and at least a 20% reduction in median effort before expanding email. Both thresholds are proposed pilot criteria. Customer demand and time savings remain unmeasured.

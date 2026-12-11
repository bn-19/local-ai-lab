# CSV monthly trends — development preview

This is a separate, versioned task flow. Existing saved tools and their calculation rules remain unchanged. It supports monthly sums of a recorded numeric column, or quantity multiplied by unit price, and adjacent month-to-month changes. It does not support arbitrary analysis, averages, causal explanations or forecasts.

## User flow

In a chat, attach one CSV (**+ › Attach file**, drag and drop or paste) and ask a monthly-total question; the review opens as a card in the chat. A pinned local base model receives the question and column metadata, not the CSV rows. It proposes a constrained column mapping and, when grounded in the question, a measure name. Otherwise the name comes from the selected column(s); an uncertain mapping is left for the person to choose. Suggested dates describe CSV coverage, not inferred dates from the question. This is inference, not weight training. Missing model/runtime downloads require explicit approval; there is no cloud inference or silent fallback.

On a fresh install, approving the download opens column review immediately. The form suggests a field when the question names the header unambiguously. Confirm the columns, date range and row rules, then choose **Calculate monthly totals**. DuckDB calculates that specific sum immediately. You can read the report, save the rules and use them on a second CSV while the approved model download continues.

The report displays the background job’s actual progress and offers **Stop model setup**. The model reviews the original question separately. A suggestion, a request for clarification, a failed download or cancellation leaves the confirmed totals available. If you are still editing when suggestions arrive, **Use model suggestions** applies them to the form. If the calculation fails, the form keeps the columns and row rules you chose so you can adjust them and confirm again.

Before any calculation, confirm the date column and format, start date (included), end date (excluded), amount calculation, negative-amount policy, measure name and any exact exclusion codes. Slash dates and timestamps need explicit format confirmation. Timestamps use the calendar date as written, without timezone conversion. Changing review fields clears the confirmation.

Trusted, bounded DuckDB expressions calculate the result. The model cannot submit SQL or executable code. Blank/unreadable dates, out-of-range rows, excluded codes, invalid numeric values and excluded negative amounts have disjoint counts in that order. No usable rows is a recoverable error, not a zero result. Currency and units are not inferred. Sums use double precision, not accounting-grade decimal arithmetic.

Months without dated rows and months with dated rows but no included values both break the line; the table distinguishes those cases. A true observed zero remains zero. The line breaks at gaps; growth is only between adjacent observed calendar months. A percentage is undefined from a zero or negative base. Partial months are labelled. The explanation is generated from the verified arithmetic, without claims about causes.

Jobs use one durable Device queue. It can reserve one confirmed CSV calculation alongside its exclusive model job. The saved report records the CSV fingerprint, the confirmed definition and any model actually used. Reopening reads that saved result. Recalculation checks the CSV fingerprint again.

## Isolated Mac verification

The explicit development-only `trend` port profile uses 4174/7101/11436 instead of the normal 4173/7100/11435. It requires a real separate Application Support directory, a `development-profile.json` marker (`profile: trend`, `isolated: true`) and a Runtime subdirectory. Invalid profiles fail closed. Native navigation and pairing use only the selected loopback port. This lets an existing email preview remain running with its own state and credentials.

Native offline development mode allows loopback and blocks external connections. The earlier offline acceptance run used separately cloned runtime and model caches.

## Reuse a confirmed setup

After a successful calculation, choose **Save as reusable tool**. The saved tool keeps the confirmed columns, date format, measure label, negative-value policy and exact exclusion rules. By default each new CSV supplies its own month range; choose **Keep this result’s date range** to reuse an exact window instead.

Open the saved report under **Models** and choose **Run on a new file**, then choose a new CSV. Required headers must match exactly; additional columns and a different column order are fine. The app reports missing headers before running and does not guess a replacement. Run the saved tool to calculate a new saved result on this Mac. It does not reinterpret the question, load a model, or change earlier results. Unreadable or excluded rows follow the same saved rules. The shortcut is only the confirmed setup, not a copy of the original CSV or its totals.

## Fresh Mac install and report timings

On December 4, 2026, two packaged development builds ran in separate empty Local Lab profiles on an Apple M5 with 32 GB of memory and macOS 26.6.2. Each fetched its pinned runtime dependencies and reporting model. The second run drove the native window, file pickers, download approval and review controls continuously. Timing started at app launch and ended when each result appeared in the window. The app ZIP was already on disk. The driver confirmed the proposed definition immediately, so these figures measure app and network latency with automated input.

| Step in the improved build | Elapsed |
| --- | ---: |
| Launch to paired workspace | 32.36 s |
| First CSV loaded to first report visible | 107.97 s |
| **Launch to first report visible** | **141.98 s** |
| **Use with a new CSV to second report visible**, including the file picker | **2.17 s** |
| Run saved tool to second report visible | 0.85 s |

Both runs summed `net_sales` by `sale_date` with negative adjustments included. Five rows in the first CSV produced January 100, February 150 and March 0. The four rows in the second CSV had reordered headers, an additional region column and a new date range. They produced April 200, May with no observations, and June 90. Both saved reports matched independent decimal sums. The durable queue recorded one model interpretation and two calculations. The second report used only the saved rules.

In the first run, file-picker calibration interrupted the launch-to-result measurement. With the first CSV already loaded, the comparable interval was 111.21 seconds before the changes and 107.97 seconds afterward. The large model transfer took about 80 seconds in each run. The improved app displayed network bytes received throughout the transfer. Fetching the 46 verified dependency files took 7.16 seconds before batching and 5.47 seconds afterward. In four alternating measurements on the same model files, median full model verification fell from 1.44 seconds to 0.68 seconds with the same verified fingerprint.

## Column review during a fresh model download

The same Mac ran the packaged app twice with empty runtime, dependency and model caches. Both runs used the same question, CSVs and 30-second review interval starting when the column form appeared. Each downloaded the pinned 2.3 GB model and completed local inference.

| User-visible interval | Previous flow | Review during download |
| --- | ---: | ---: |
| Download approval to editable columns | 103.37 s | 0.23 s |
| Download approval to first report | 134.18 s | **110.97 s** |
| Reuse on the second CSV, including the file picker | 2.12 s | 2.10 s |

The first report arrived **23.2 seconds sooner (17.3%)** in this pair of runs. At confirmation the transfer had reported 207 MB received. The saved confirmation preceded completion of the model check by 79.79 seconds. DuckDB applied the confirmed rules automatically, and both builds produced the same monthly values, including the observed zero and the missing month.

The updated run took **145.51 seconds from app launch to the first visible report**, including runtime installation and review. A test-profile path correction required a local-services retry before the first CSV was imported on the baseline. Both post-approval timings were uninterrupted. The comparison uses one live download per build, so network speed and time spent reviewing will affect other runs.

## Fresh installs with faster startup and model setup

On December 5, 2026, the packaged pre-redesign app and the optimized redesign each ran on the same Apple M5 with 32 GB of memory, empty app and dependency caches, the same two CSVs, and a new download of the pinned 2.3 GB model. Timings begin with the app ZIP already on disk. Including the verified Node distribution increased the Mac ZIP to 50.4 MB.

| Measured interval | Pre-redesign | Optimized redesign |
| --- | ---: | ---: |
| Launch to usable workspace | 103.52 s | 42.00 s |
| Model approval to editable columns | 0.27 s | 0.24 s |
| Model approval to first 50 MB of measured weight progress | 135.26 s | 6.06 s |
| Model approval to first visible report | 247.32 s | 154.50 s |
| **Launch to first visible report** | **353.95 s** | **198.47 s** |
| Reuse on the second CSV, including the picker | 2.80 s | 3.78 s |
| Run saved tool to second visible report | 0.86 s | 0.96 s |

The optimized app saved the column confirmation at 350 MB with 28 of 46 runtime packages ready. The next update recorded 400 MB. Both builds produced 250 on the first CSV and 290 on the second, preserving the observed zero in March and the missing month in May. Each first report used local inference. The second used the saved column rules and DuckDB.

The earlier 43.58-second gap included 18.91 seconds before the workspace appeared and 24.10 seconds in the model-planning job. The earlier runs used identical native and model setup code. Their traces recorded column review within a quarter second of approval in both builds. A diagnostic run with parallel setup and an unbundled Node runtime subsequently spent 333 seconds fetching Node alone. The Mac package now supplies that archive and starts the pinned weight transfer alongside Python setup.

The observed first-report saving in this fresh pair was 155.48 seconds. The optimized run was also 9.38 seconds slower than the earlier redesign’s 189.09-second run. Live dependency and model transfer times varied between runs.

## First report during the model download

On December 5, 2026, the bundled-Node build and the build with immediate CSV calculation each ran from an empty install on the same 32 GB Apple M5. Each used the same two CSVs, downloaded the pinned 2.3 GB model and allowed 30 seconds to review the first file’s columns.

| Measured interval | Previous build | Immediate calculation |
| --- | ---: | ---: |
| Launch to usable workspace | 78.34 s | 100.29 s |
| Launch to first visible report | 207.79 s | 132.70 s |
| **Calculate monthly totals to first visible report** | **96.66 s** | **0.28 s** |
| Reuse on the second CSV, including the picker | 2.74 s | 2.20 s |

The first report showed 250 with 600 MB of the model received. The saved rules produced 290 on the second CSV at 650 MB. Background setup and local inference finished 101.85 seconds after the first report appeared. Both saved reports still matched their original results, including March’s observed zero and May’s missing value. Each build ran once with live downloads, so installation time varies with the connection.

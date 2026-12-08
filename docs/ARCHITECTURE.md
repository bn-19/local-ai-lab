# Local Lab architecture

The native Mac app pairs its embedded web workspace with the loopback Node companion. The companion imports selected files, checks approved models against the Mac’s resources and persists task and recipe records in the Terse Project actor.

The Device actor reserves one heavy job at a time. The worker runs inference or training outside the actor and records the outcome against the reserved attempt. Startup recovers queued work and fences unfinished attempts. Cancellation drains owned processes before releasing the reservation. [Local operation and recovery](LOCAL_FIRST.md)

DuckDB calculates CSV results through validated operations. Reviewed sales recipes can train and compare an MLX adapter using separate examples. Conversations use their own task-specific models and checks. Model files, adapters, uploaded files and saved results stay on the Mac. [Reusable tools](REUSABLE_TOOLS.md) · [Monthly trends](CSV_TRENDS.md)

The native path runs without a cloud account. Agent Relay is an optional coordination transport and Supabase can supply public catalog metadata. Online research and travel workflows disclose the public queries they send. [Model selection](MODEL_SELECTION.md) · [API contract](LOCAL_API_CONTRACT.md)

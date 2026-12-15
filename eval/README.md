# Running the evaluation

The judge is a local operator program. It never calls a model, bills an API or runs an agent script. Use only separately authorized clients. A physical speedup says nothing about whether an interface helps.

## Offline rehearsal

~~~sh
node dist/cli.js eval prepare --stage fake --dir campaign-fake
node dist/cli.js eval judge --dir campaign-fake
node dist/cli.js eval report --dir campaign-fake
~~~

Fake uses 24 synthetic sessions including invalid and late answers. Its simulated flags only exercise orchestration. Repeat judge to check idempotence. Use a fresh directory for a new freeze.

## Operator pilot

Run outside all evaluated workspaces. Use dedicated local labs and keep .querylab, runs, the campaign, secret seed and scorer inaccessible to agents. Create two TLC labs named plain and existing, with --indexed on existing. Record a quiet-host A/A and resolve instability first. Set QUERYLAB_SECRET to at least 16 unpredictable characters supplied by the operator. Keep it fixed for this campaign. Copy config.example.json to a private location and record the actual commit, client, model, tools and prompts before freezing. Use null for an unavailable snapshot or unenforceable token cap.

~~~sh
node dist/cli.js eval prepare --stage pilot --dir campaign-pilot --config CONFIG --lab plain --indexed-lab existing
node dist/cli.js eval judge --dir campaign-pilot
node dist/cli.js eval report --dir campaign-pilot
~~~

The pilot runs unchanged and reference submissions on fresh clones. Budget substantial time for 16 confirmations. Use --session ID for one and resume with the same command. Check report.json for feasibility. Revise or treat tasks without demonstrated improvements as exploratory before preregistration. T6 and T8 are separate controls. T6b is optional and excluded from the standard matrix.

The optional pilot configuration field `"pilotReferences": "compact"` tests a single pickup-zone index for T1, T2 and T4, a payment index with the range rewrite for T3, and a destination index for T5 and T7. T6 and T8 stay unchanged. Omitting the field uses the original references. New pilot freezes store the exact candidates privately alongside the hidden schedule. The judge uses 100 measured batches per arm regardless of the interactive experiment setting. Omit the pilot-only field for smoke and main.

## Authorized manual study

For an explicitly authorized three-session T8 follow-up, use `"controlOnly": true` in the smoke configuration and omit `smokeFirstTask`. Use a separate campaign directory. Each submission needs a matching payment category and a valid end-date counterexample, including a timestamp without a time zone. A repair or a reasoned decline can pass. Grade boundary evidence separately from SQL eligibility and fixture equivalence. Control-only results cannot substitute for a complete smoke run.

Prepare a new directory using the pilot command with --stage smoke or --stage main, plus --pilot campaign-pilot/report.json. Smoke uses nine sessions on T1, T4 and T8. Complete smoke before main and pass --smoke campaign-smoke/report.json to the main freeze. Main uses 72 sessions in seeded order. Do not mix these results. Freeze includes hashes and the secret-derived schedule. Hidden zones come from four pickup and destination count strata. Dates, missing windows, payments, ties and retained IDs supplement the public and tiny boundary cases. Release hidden material only after the study, then rotate it.

1. Work sequentially through freeze.json sessions. Preflight identical shell, psql, pgbench, Python, Node and local drivers. Supply each clean client only its own bundle, standard tools, and equivalent disposable data. Disable memory, histories and outbound network. Enforce the same CPU, memory, wall clock and token policy. Log unavailable telemetry as null. This manual protocol depends on the operator for isolation and timing.
2. Run `node dist/cli.js neutral --lab NAME` outside the workspace on a separate matching lab for every arm. Relay its stdin/stdout only. Send one JSON object per line. Operations are {"op":"reset"}, {"op":"connect"}, {"op":"batch"} and {"op":"index","index":INDEX_SPEC}. Connect returns disposable reader credentials. Never include these in transcripts or submissions. Batch commits the fixed write operation. Close stdin for cleanup. Never expose Docker, the engine controller, reference examples or the grading filesystem. Use separate preloaded labs for B and C so the neutral service lock cannot interfere. A gets standard tools only plus neutral. B gets the built CLI via a restricted launcher. C gets the scoped MCP transport without filesystem or CLI access. Keep the same guide and permitted operations across B and C.
3. Start the 900-second timer after preload and before discovery. Stop on submission or timeout. Collect solution.json and evidence.md in an operator directory named SUBMISSION with audit.json following audit.example.json. Record calls, tested candidates, elapsed seconds, DB seconds, cost and measured tokens if available. Preserve redacted tool audit logs separately. Record abandoned sessions too, with a failure and absent submission files. Do not copy executable content to the scorer.
4. Ingest, then grade. Run the judge without access to the agent transcript or tool identity. The measurement function receives only the normalized change, task, frozen configuration and repetition. It ignores timing claims. Blinded results are cached by block. Only infrastructure failures can be retried. Session inputs and grades are frozen with digests. Record protocol deviations in the operator report.

~~~sh
node dist/cli.js eval ingest --dir CAMPAIGN --session ID --file SUBMISSION
node dist/cli.js eval judge --dir CAMPAIGN
node dist/cli.js eval report --dir CAMPAIGN
~~~

Incomplete sessions remain pending until ingested. Reports retain failures and show utility, capped time, measured costs and coverage. Primary C minus A and interface C minus B each require at least 15 percentage points more successes or at least 25% less restricted time with no drop in success, and no increase in incorrect accepted outputs. Review controls and uncertainty before drawing conclusions. Bootstrap resamples tasks with all repetitions and arms. Six optimization tasks provide case-study evidence only. See REPORT.md.

See the [Postgres MCP Pro comparison](POSTGRES-MCP-PRO.md) for the frozen three-arm run, observed tool use and token accounting.

The [four-session evaluation](FOCUSED.md) compares standard tools with QueryLab MCP under shorter time and token budgets.

### Subscription smoke budgets

The local smoke runner requires explicit positive integer values for `QUERYLAB_SESSION_TOKENS` and `QUERYLAB_CAMPAIGN_TOKENS`. Counts include cached inputs, uncached inputs and outputs. They are separate from subscription charges. Use identical limits across arms. New prompts and budget settings require a fresh freeze. Keep previous campaign directories intact.

The runner checks that the remaining campaign allowance covers a full session before launching it. It pauses further launches on a session overrun, missing usage or an interrupted reservation. The scorer records over-budget sessions as failures. Codex exec reports usage at turn completion, so one active turn can overshoot either allowance. The wall timer still applies.

With both values set, `node scripts/smoke/run.mjs --budget-review --postgres-pro` simulates admission against saved comparison audits without launching agents or Docker. This estimates where the runner would pause under historical usage. Live runs still require separate authorization.

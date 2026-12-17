# QueryLab for PostgreSQL

**Find the test case that breaks a SQL rewrite before merging it.** Give your coding agent a baseline SELECT, a few synthetic rows and the parameters your application uses. QueryLab checks the proposed query on disposable PostgreSQL 17 and reports the first difference. Commit the same fixture and run it from CI. No database URL, hosted service or AI account is required.

For example, switching a LEFT JOIN to an INNER JOIN looks safe when every customer has an order. QueryLab can omit each input row in turn. Removing the first order exposes the missing customer, even though both queries pass on the original data.

## Try a project check

Use Node 24 and Docker with local Linux containers. The project checker uses one CPU and 768 MiB of database memory. Allow at least 8 GiB of free disk space. From a source checkout, install and build once with `npm ci` and `npm run build`. To test the installable package locally, run `npm pack` and then `npm install --save-dev /path/to/querylab-pg-0.1.0.tgz` in a private consumer project.

~~~sh
docker pull postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67
npx --no-install querylab init
npx --no-install querylab check --suite querylab-example/suite.json --file querylab-example/broken.sql
npx --no-install querylab check --suite querylab-example/suite.json --file querylab-example/rewrite.sql
~~~

The first check deliberately fails on case `january` after omitting row 1 of `app.orders` (two expected rows, one actual). The second passes all 12 comparisons. From the repository replace `npx --no-install querylab` with `node dist/cli.js`. The command exits with **0** for a match, **1** for a mismatch and **2** for an invalid suite, unsupported query or runtime error. Use the corrected command in a CI job with Docker and the pinned image available.

### Connect a coding agent

Adapt [mcp.json](examples/orders/mcp.json) to absolute paths. Set the working directory to a private, writable folder. The server loads the suite once at startup. Restart it after editing the fixture. The only tools exposed in this mode are `inspect_suite` and `check_rewrite`. A prompt to try is

> Read the orders suite. Check broken.sql using check_rewrite and explain the counterexample. Repair the SQL while preserving every customer, then verify the repair against all cases.

The agent supplies the SQL text through `{"sql":"SELECT ..."}`. It cannot select a fixture path, supply DDL or open a database connection through these tools. Each check starts and removes its own container. No container stays running between checks. If interrupted during cleanup, inspect `querylab cleanup` and use `querylab cleanup --select NAME` for the affected lab.

### Bring your own example

Start from [suite.json](examples/orders/suite.json). Define tables with named, typed columns and arrays of rows in column order. Supply one baseline query and named parameter sets. Use `values: []` for queries without parameters. The JS API accepts the same fixture object.

~~~js
import { checkRewrite } from 'querylab-pg'
import { readFileSync } from 'node:fs'
const suite = JSON.parse(readFileSync('querylab-example/suite.json', 'utf8'))
const result = await checkRewrite(suite, readFileSync('querylab-example/rewrite.sql', 'utf8'))
if (!result.valid) console.error(result.case, result.omitted, result.difference)
~~~

- Choose `ordered` for exact row order and give both queries a deterministic ORDER BY with tie-breakers. Choose `multiset` to ignore ordering and preserve duplicate counts. Both compare column names, PostgreSQL type IDs, nulls and exact text values. Formatting differences such as numeric scale can matter.
- Set `removeOne` to true to try every single-row omission after the original cases. Row numbers start at 1 within each table. These probes are synthetic. They may break application constraints such as foreign keys. Disable them when those states are impossible.
- Use synthetic data only. The agent sees the baseline SQL, schema and case names. Fixture rows and bound parameters are omitted from inspection. `showValues: true` includes a preview of the first differing cell. Even without previews, repeated checks can reveal information through result differences.
- Use lowercase identifiers starting with a letter, up to 48 characters including digits and underscores. Supported types are integer, bigint, numeric, text, boolean, date, timestamp, timestamptz and uuid. Use strings for exact decimals, large integers and timestamps. Supply explicit dates and time zones. PostgreSQL runs in UTC.
- Use one SELECT with explicit columns from `app.table_name`. The subset includes inner and left joins with ON, WHERE, DISTINCT, grouping, HAVING, ORDER BY, LIMIT, simple comparisons, arithmetic, NULL tests, COALESCE, count, sum, min, max, avg, lower, upper, length and abs. Use contiguous parameters starting at `$1`. No general SQL execution, CTEs, subqueries, window functions, SELECT * or arbitrary functions.
- Keep fixtures small. Limits include 1 MiB JSON, eight tables, 32 columns and 1,000 rows per table, three joined relations with a maximum product of 100,000 rows, 32 cases, 16 parameters, 128 total comparisons, 8,192 SQL characters and 10,000 result rows per query. The default result byte limit is 1 MiB.

A passing check covers only the tested inputs. Project mode checks correctness. The separate benchmarking workflow below measures physical index and rewrite performance on the bundled workload.

## Benchmark quick start

Use Node 24, npm and a local Docker Engine with Linux containers. Node 22.18 also runs the development build. Allow two CPUs, 3 GiB DB memory and at least 8 GiB free on the host and Docker volume. The first download needs network access. The fixture and image caches support offline trials afterward.

~~~sh
npm ci
npm run build
docker pull postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67
node dist/cli.js doctor
node dist/cli.js demo --fixture tiny
npm test
npm run test:integration
npm run test:pack
~~~

Demo creates and removes a tiny PostgreSQL 17 lab. It prints two R1 digests, counts, mean client milliseconds, the decision and a Markdown path. Tiny smoke results cannot confirm a benefit. All tests are broad end-to-end flows. The packed consumer test uses an empty directory with spaces and runs the CLI and official MCP client from the installed tarball. For an installed package substitute `querylab` for `node dist/cli.js`. Work in a trusted, private project directory. Keep the same working directory across CLI and MCP.

## Prepare the full fixture

Data comes from [NYC Taxi & Limousine Commission trip records](https://www.nyc.gov/site/tlc/about/tlc-trip-record-data.page), January 2024 yellow taxis. See the [data dictionary](https://www.nyc.gov/assets/tlc/downloads/pdf/data_dictionary_trip_records_yellow.pdf) and [pinned manifest](fixtures/tlc-2024-01/manifest.json). Fetch locally. Check source terms before redistributing. No actual trip data is shipped. Queries, traffic shares and writes are designed scenarios.

Use Python 3.11–3.13 for preparation only.

~~~sh
python -m venv .venv
.venv/Scripts/python.exe -m pip install duckdb==1.4.3
node dist/cli.js fixture prepare tlc-2024-01
node dist/cli.js lab create --fixture tlc-2024-01 --name taxi
node dist/cli.js lab inspect --lab taxi
node dist/cli.js workload inspect --lab taxi --query R1
node dist/cli.js experiment create --lab taxi --workload mixed --seed 42 --limits examples/limits.json
~~~

On Unix use `.venv/bin/python`. QUERYLAB_PYTHON can select another isolated interpreter. Append `--file PATH` to fixture prepare to use a matching local Parquet file. The script checks bytes, hash and raw count, assigns physical row numbers before filtering and preserves wall-clock timestamps and decimal amounts. COPY streams a checked CSV from .querylab/tlc. Setup verifies 2,964,606 retained rows, 260 pickup zones, ID and amount totals, five zone counts and all case digests. Source changes require a new versioned manifest. For an already indexed task add `--indexed` to lab create with a different name. Its baseline includes (pu, pickup DESC, id DESC).

## Run a smaller development campaign

The [December follow-up](eval/FOLLOW-UP.md) compares both hardware profiles. The pickup-zone index failed the original 100-batch reference write budget. A [scored 500-batch replication](eval/WRITE-STUDY.md#scored-reference-replication) narrowly passed the same balanced budget. Both results apply to the measured schedules.

After preparing the TLC cache, start Docker and run `npm run explore` from the repository. This single-process campaign creates a temporary lab, uses one working clone at a time, and removes its own container on completion or cancellation. It leaves the Docker service under operator control. The Node process runs at below-normal priority. The campaign checks for 2 GiB available host memory before import and requests cancellation if memory drops below 1 GiB during trials. Docker Desktop, WSL and host caches can consume additional memory outside the database limit. Avoid competing workloads when drawing conclusions.

The background profile caps the PostgreSQL container at one CPU and 768 MiB with reduced CPU shares. For manual labs set `QUERYLAB_PROFILE=background` before lab creation. The default reference profile remains two CPUs and 3 GiB. Resource limits are checked against Docker and frozen by lab. Recreate preserves the profile. Reference evaluations require reference labs. Replay older manifests with compare, then start a fresh experiment to collect new trials.

The campaign freezes six alternatives in exploration.json, checks A/A noise and scouts each candidate. It tries pickup zone alone, pickup zone plus descending pickup time, both zone indexes, two R3 date rewrites without indexes, and a zone index plus the range rewrite. The R1 SQL always retains the ID tie-break. If the fastest scout that missed only the write floor beats both 1.05× and any eligible scout, the campaign screens that change once. A provisional screen can replace the leading scout if its measured speedup still leads. Only the subsequent six fresh confirmation pairs can qualify the change. A noisy control stops the run.

The final diagnostic uses eight separate write-only clones to compare the original update with a total-only update, with and without both zone indexes. It reverses treatment order on the second pass. This short sensitivity check omits read warm-up, is stored in sensitivity.json and never influences the recommendation.

## Compare changes

Replace EXP with the experiment ID. The CLI waits for a submission to finish. JSON is the default even without --json. Run the unchanged control first, then scout alternatives. Use the optional screen when uncertain write throughput could change the choice. Confirm the best eligible change on fresh pairs.

~~~sh
node dist/cli.js candidate run --experiment EXP --mode confirm --file examples/empty.json
node dist/cli.js candidate run --experiment EXP --mode scout --file examples/candidate.json
node dist/cli.js candidate run --experiment EXP --mode scout --file examples/cover.json
node dist/cli.js candidate run --experiment EXP --mode screen --file examples/candidate.json
node dist/cli.js compare --experiment EXP --compact
node dist/cli.js candidate run --experiment EXP --mode confirm --file examples/candidate.json
node dist/cli.js compare --experiment EXP --json
node dist/cli.js workload inspect --lab taxi --experiment EXP --candidate ID --case R1_132M
node dist/cli.js export --experiment EXP --candidate ID
node dist/cli.js lab stop --name taxi
~~~

Other examples cover arrivals, both zone indexes, R3 settlement, a payment and pickup index, and a deliberately wrong inclusive boundary. Structured indexes accept up to four keys and three included columns. The grammar parser accepts only a conservative subset of equivalent-shaped SELECTs. Projection, grouping, ordering, limits and relation must match. Typed comparisons may be reordered and the R3 date casts moved. No arbitrary SQL tool exists. Hashes frame raw text fields, OIDs and exact ordered rows including duplicates and NULL. A match establishes agreement only for tested inputs.

Trusted local inputs use the same [trip schema](fixtures/schema.sql) and workload. Place a UTF-8 header CSV with columns id,pickup,dropoff,pu,dest,pay,total in .querylab/local/trips.csv and its lowercase hexadecimal SHA-256 alone in .querylab/local/checksum. Use at least 2,000 rows, positive unique IDs below 10,000,000, no NULLs, January wall-clock timestamps and exact cents. Use `--fixture local` with smoke mode. Map project-owned columns to this contract before import. Arbitrary SQL dumps and custom tables are outside this build.

## Read the evidence

Each runs/EXP contains manifest, workload, expanded schedule, comparison and report files. Each candidate keeps its own immutable input, schedule, edges, checks, per-arm plans, metrics and NDJSON samples. Block zero and batches 0–4 are warm-up. The report ranks eligible confirmed candidates by read speedup, bytes and change count. Compare recomputes summaries from per-arm metrics. A noisy or missing full A/A control holds the decision at keep. Rerun on a quiet host in a fresh experiment. Do not select only flattering samples.

* Smoke uses one pair with 20 timed reads and 5 measured batches. TLC scout uses one pair with 60 and 20. Screen uses two fresh pairs in opposite orders, each with 60 reads and 100 measured batches per arm by default. Confirm uses six pairs with 200 and 100 each. Extended doubles the confirmation pair count. All use 20 warm reads, monotonic client timing through complete receipt, one connection, unnamed statements and fixed UTC/ISO sessions. Plans run separately with ANALYZE. No cache flush.
* For MCP and JS, resubmit the same candidate with `mode: "screen"` in the same experiment. Compact comparisons link the scout to measured follow-ups and show both screen ratios. When one pair clears the write floor and the other misses, the screen is inconclusive unless a separate constraint rejects it. A screen cannot satisfy calibration or qualify a change. See the [historical replay](eval/SCREEN.md).
* A 32-bit LCG (1664525, 1013904223) seeds Fisher–Yates blocks of 7/4/4/3/2 calls. Nonnegative cases cycle within query. Missing cases are checked separately. AB and BA alternate from a seeded start. Each arm starts from the same vacuumed template. The same arm measures writes only after reads. Each committed batch copies 100 rows and updates 100 disjoint rows. This single-client probe cannot predict concurrent production behavior.
* Nearest-rank p95 is exploratory below 100 samples. Read speedup divides baseline weighted per-query mean by candidate mean. Write ratio divides candidate rows/s by baseline rows/s. Geometric means and 10,000 seeded resamples of whole pairs give descriptive 95% intervals. Six pairs offer limited precision. Default confirmation requires speedup lower bound above 1.05, write lower bound at least 0.90, at most two new indexes totaling 256 MiB, and no protected mean exceeding both 1.2 times baseline and baseline plus 2 ms. A/A is flagged for constraint violations, a clear drift beyond 5% or an interval high/low ratio above 1.10.
* Proposal folders contain only forward and rollback SQL for the specified new indexes and any original and replacement reads. Check existing names, lock impact, capacity, deployment and recovery separately. Never apply trial SQL automatically.

### Choose the write budget before testing

Use `node dist/cli.js experiment create --lab LAB --profile read-heavy` or pass `workloadProfile` to `create_experiment`. The presets are policy choices for acceptable write loss. They leave the query mix, hardware and other default limits unchanged. Pick a floor based on the write capacity your application needs.

| Workload profile | Minimum lower bound on write throughput relative to baseline |
|---|---:|
| write-heavy | 98% |
| balanced (default) | 90% |
| read-heavy | 80% |
| analytics | 60% |
| custom | Supply a full limits object with `--limits` or MCP `limits` |

Use [the limits example](examples/limits.json) as a template. A named profile rejects conflicting limits. With no profile, a nondefault write floor selects custom. The hardware setting `QUERYLAB_PROFILE` remains independent.

For longer writes set `$env:QUERYLAB_WRITE_BATCHES='500'` in PowerShell before creating a TLC experiment. The default is 100. Screen, confirm and extended use the frozen length for both controls and changes. Smoke, scout and private evaluation schedules stay fixed. Longer runs use a larger set of disjoint rows, so compare candidates within one experiment. Recreate preserves the length. Older experiments support replay only.

For new experiments, the full unchanged control's write interval must also fit inside 0.90–1.10 before a recommendation or confirmed export. This additional stability check is a heuristic independent of the chosen write floor. Pending or unstable calibration keeps the baseline. Older reports show the check as advisory and preserve their decisions.

Comparison JSON includes `calibration`, `frontiers` and `writeFloorChecks`. Each mode has a separate frontier for read speed, write throughput and index bytes. Measured rejections remain visible. Hypothetical floor checks ignore other constraints and cannot authorize export.

### Diagnose write variability

Run `npm run study:writes` from the repository with Docker and the TLC fixture prepared. See [the reference study](eval/WRITE-STUDY.md) for the protocol and interpretation.

`compare` verifies raw timings, emits writes.json and reports per-statement means, throughput by pair order and the range across pairs. New trials split BEGIN and COMMIT times. For older traces only their combined overhead, including client work, can be recovered. PostgreSQL table counters include five warm-up batches. HOT counts updates that avoided new ordinary index entries. New-page updates move to another heap page. WAL bytes cover the cluster, including any background activity. These counters are diagnostic and sampled outside timing.

Version 2 replay also checks the regenerated read schedule, frozen workload, expected hidden and public results, edge fixture and checksums of raw samples, plans and metrics. The checks detect accidental drift in a trusted working directory. They do not authenticate files against a malicious editor. A separate CLI simulation uses an isolated test-only adapter and logical clock to test positive and negative outcomes. Its results are excluded from all performance reports.

## Fast correctness-only validation

Use an existing lab to check a candidate without creating an experiment. These examples use a lab named sandbox.

~~~sh
node dist/cli.js candidate validate --lab sandbox --file examples/settlement.json
node dist/cli.js candidate validate --lab sandbox --file examples/wrong.json
~~~

The second command deliberately fails. A mismatch exits with status 1 and prints JSON on stdout with `valid: false`, `code: "CASE_MISMATCH"`, the dataset and mismatching case IDs with expected and actual row counts. Equal counts can still mean different column names, types, values or row order. Invalid input and execution errors go to stderr.

The MCP tool and typed JavaScript API use `validate_candidate` with `{labId, candidate}`. An ordinary result mismatch is a completed check with `valid: false`. Inspect that field even when the tool call succeeds.

The validator checks the SQL allowlist first. It builds any requested indexes on disposable clones, compares all 21 edge cases and, if they pass, compares the 21 public cases against the lab's original result digests. Index builds can take time. A pass covers these fixtures only. Validation never runs the private judge, samples performance, measures write throughput, evaluates task budgets or produces an exportable recommendation. It consumes no experiment slots. Use `candidate run` separately for performance evidence.

## JS and local MCP

~~~js
import {createLab, call, stopLab} from 'querylab-pg'
await createLab('sandbox', 'tiny')
try {
  console.log(await call('inspect_lab', {labId:'sandbox'}))
} finally {
  await stopLab('sandbox')
}
~~~

Adapt [the client config](examples/mcp.json) to absolute paths. Start the server against an existing lab. Only that lab is available. The tool names are inspect_lab, inspect_workload, validate_candidate, create_experiment, submit_candidate, get_job, cancel_job, compare_candidates and export_proposal. Use read_page to concatenate jsonFragment values until no pageId remains. CLI accepts the same names with --file INPUT.json. MCP validation returns directly. Benchmark submissions run asynchronously. Poll with get_job or `node dist/cli.js job get --job JOB`. Cancel with `node dist/cli.js job cancel --job JOB`. Acknowledgement precedes terminal cleanup. Successful smoke and scout submissions deduplicate within an experiment. Confirmation always creates a fresh trial.

### Waiting and reviewing a decision

After MCP submission, call `get_job` with `{"jobId":"…","waitMs":45000,"compact":true}`. Choose a wait shorter than your client timeout. The default is immediate, with an upper limit of 300,000 ms. Repeat only if the job is still active. A timeout returns the latest progress. Disconnecting a wait does not request cancellation. Use `cancel_job` to stop the job.

When the job completes, call `compare_candidates` with `{"experimentId":"…","compact":true}`. The equivalent CLI commands are

~~~sh
node dist/cli.js job get --job JOB --wait-ms 45000 --compact
node dist/cli.js compare --experiment EXP --compact
~~~

Read the experiment's `decision` and `reason` first. A candidate can pass a trial while the experiment still says `keep` because the unchanged control is missing or unstable. For a missing control on the full fixture, submit `{"indexes":[],"rewrites":{}}` in confirm mode in the same experiment. Single-pair estimates have no interval in the compact view. For diagnostics, omit `compact` and use the full comparison. Filtering with `candidateIds` restricts the choice to that subset. Check the unfiltered decision before export.

## Operations and troubleshooting

Only local Unix sockets or Docker Desktop named pipes are supported. Each container publishes an ephemeral loopback port and uses generated credentials, no host mounts, no Docker socket and no inherited application database target. Controller, read and fixed write roles are separate. Treat anyone with Docker access as an administrator. Keep .querylab private. Never expose the server as a network service or share the private state directory. Review artifacts for workload details before sharing.

* If doctor fails, start Docker with Linux containers and check the active local context, image digest and free space. On Windows run npm.cmd when PowerShell blocks npm.ps1.
* Operator environment variables are QUERYLAB_CANDIDATES, INDEXES, KEYS, INCLUDE, READ, LOCK, BUILD, WALL and BYTES, each prefixed with QUERYLAB_ once. Defaults in order are 8, 2, 4, 3, 10000, 2000, 180000, 1800000 and 1048576. Times are milliseconds. Use the same values for all processes. A lab permits one mutation at a time.
* LAB_BUSY means a mutation holds the lock. After a crash, polling marks orphaned jobs interrupted. Next submission drops the abandoned working clone before fresh trials. Expiry is 24 hours. Use `lab recreate --experiment EXP` after stop or expiry to check source hashes and start a fresh experiment. No previous timings are reused. `cleanup` previews owned IDs. `cleanup --select NAME` removes one verified container and its disposable data. CLEANUP_PENDING means ownership or cleanup needs attention. No global pruning.
* Failures and cancellations have no speedup. Inspect a job and its checks before retrying. SOURCE_MISMATCH requires restoring the matching files or explicitly versioning new inputs. UNSUPPORTED_SQL means the parser could not prove the query belonged to the supported subset.

The [operator guide](eval/README.md) separates engine performance from agent outcomes. See the [measured pilot](eval/PILOT.md), [nine-session agent smoke test](eval/SMOKE.md) and [report template](eval/REPORT.md). The repository also contains PROGRESS.md with local verification and limitations. Run `npm run test:tlc` from source after cache preparation for the optional full-fixture test.

# QueryLab · PostgreSQL optimization experiments

**Implementation brief for a fresh Codex session · v0.1 · December 2026**

## 1. Start here

Build a working local TypeScript project from this document. QueryLab is a working name. Treat all APIs and commands below as proposed interfaces. Inspect the repository and its instructions first, preserve unrelated work, then implement the vertical slice in §10. Continue milestone by milestone while tests pass. Do not stop at scaffolding. Keep a short progress log with commands, measured results, open issues and the next runnable step. Never invent benchmark numbers. Do not publish, push, provision cloud services, use employer data or connect to a production database.

The user is a full-stack Azure/TypeScript developer building an open-source portfolio project that could become an npm package. The project should help developers decide **which PostgreSQL change to ship, if any**, using measurements from disposable copies of a real dataset. A coding agent proposes candidates. A deterministic engine runs controlled comparisons, rejects incorrect results, records uncertainty and exports reviewable changes. The engine works through a CLI without an AI account. The same operations are exposed through a local stdio MCP server.

**First demo prompt**

> Our trip search is slow. Compare several ways to improve it. Use at most two additional indexes and 256 MiB of new index space. Keep write throughput within 10% of baseline. Check busy and quiet zones, preserve results, and show me the evidence for your recommendation. Return a proposed migration only.

**The two questions to answer separately**

1. Does a proposed change improve this workload under its constraints? Measure it on PostgreSQL.
2. Does giving an agent these tools improve its outcomes over the same agent with a shell, SQL and scripts? Run the controlled evaluation in §9, including a CLI-only arm to isolate the value of MCP.

## 2. Scope and product decisions

| Deliverable | v0.1 requirement |
|---|---|
| Engine | PostgreSQL 17 on local Docker, one pinned image per benchmark campaign, Linux containers on Windows, Linux or macOS |
| Inputs | Pinned public taxi dataset, tiny offline test fixture, and a documented local fixture format for trusted project-owned schema/data |
| Candidates | Add ordinary B-tree indexes, optionally composite or covering, and replace named read queries. Compare combinations and retain a no-change option |
| Measurements | Real elapsed time, per-case results, storage, committed write throughput, per-query plans, correctness and uncertainty |
| Interfaces | One npm package with a CLI, JS API and stdio MCP adapter. Local artifacts readable without the package |
| Deliverables | Reproducible demo, tests, machine-readable evaluation, examples, documented assumptions, review-only SQL and a benchmark report template |

Defer automatic production discovery, unrestricted dump import, dropping existing indexes, arbitrary DDL, production replay, managed branches, multi-engine adapters, remote MCP, dashboards, ORM instrumentation, HypoPG and automated deployment. No model calls inside the engine. A normal installation must not need a hosted service. Require Docker for real experiments and allow cached offline runs after setup. Any Python dependency below is a dataset preparation convenience only.

Existing projects already cover [hypothetical workload tuning](https://github.com/crystaldba/postgres-mcp), [branch-based experiments](https://github.com/neondatabase/mcp-server-neon), [rewrite hashes](https://github.com/good-timing/postgres-mcp-tune), [regression baselines](https://github.com/boringSQL/regresql) and [estimated index write overhead](https://pganalyze.com/docs/indexing-engine/index-write-overhead). The product hypothesis is that a local package combining repeated physical comparisons, skew-aware cases, write budgets and reproducible evidence will save developers time. Novelty and demand remain unproven.

## 3. Architecture and operational boundaries

Use a supported Node.js LTS (target Node 24), TypeScript strict mode, ESM, npm lockfile, pg, pg-copy-streams, a maintained PostgreSQL grammar parser, Zod or equivalent runtime schemas, the stable official [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk), Vitest, and Docker via Testcontainers or a narrow Docker CLI wrapper. Check current package names and compatible stable versions at implementation time. Pin versions in the lockfile. Prefer standard Node facilities where adequate.

```text
src/
  core/          contracts, experiment state, budgets, ranking, manifests
  postgres/      owned cluster, template cloning, roles, plans, index rendering
  workload/      fixture types, parameter cases, deterministic schedules
  measure/       timing, write batches, digests, uncertainty, plan summaries
  interfaces/    cli, mcp, public JS entry
  report/        JSON, Markdown, migration export
fixtures/        tiny/, tlc-2024-01/ (scripts, manifest, workload, no large binaries)
eval/            task definitions, arm adapters, scoring, report generator
tests/           unit/, integration/, contract/, e2e/
```

Keep the independent grading runner and hidden cases outside an evaluated agent's workspace. The public repository can include example grading cases and the generator. Real held-out material must be generated and frozen separately before testing.

### Ownership and isolation

- Create only local, labeled, disposable PostgreSQL containers. Publish to a random loopback port if host access is needed. No privileged mode, host directory mounts, Docker socket in the DB container or external credentials. Use generated ephemeral secrets. Reject remote Docker contexts by default. Never infer a target from DATABASE_URL, PGHOST or the user's existing databases.
- The controller alone owns bootstrap, cloning, index creation and cleanup. Use separate low-privilege roles for read and fixed write workloads. Revoke unnecessary CREATE, TEMP and schema rights. Use schema-qualified names, fixed search_path, read-only transactions and timeouts for reads. Do not expose a general execute-SQL tool.
- For rewrites use a real parser and a conservative allowlist. Accept one SELECT over allowed relations and parameters only, including supported aggregates. Reject data-changing CTEs, SELECT INTO, locks, multiple statements, system catalogs, external access, unapproved functions and unsupported constructs. Bind values separately. Grammar checks supplement database privileges and isolation. If uncertain, fail closed. Only trusted local fixtures are in scope.
- Index input is structured JSON. Resolve all identifiers against the fixture catalog, quote them, generate deterministic short names and allow only declared directions, columns and INCLUDE lists. Reject duplicates, oversized specs, expressions and partial predicates for v0.1. Never execute agent-supplied migration files.
- Defaults per run: one active candidate, 8 candidates, 2 indexes per candidate, 4 keys and 3 include columns per index, 10 s per read, 2 s lock timeout, 180 s per index build and 30 min wall time. Make limits adjustable by the operator at startup, never by an MCP request. Record actual overrides. Enforce expiry, cancellation and output caps. Preflight disk and memory. Start with 2 CPUs, 3 GiB DB memory and 8 GiB free disk for the full fixture, then measure and document real requirements.
- Import once, VACUUM (ANALYZE) the baseline, close every session and pool on it, then clone from an administrative connection to postgres using [CREATE DATABASE ... TEMPLATE](https://www.postgresql.org/docs/17/sql-createdatabase.html) outside a transaction. Keep the template untouched. Each measured arm gets a fresh clone. Never clone from a candidate. Keep at most one working clone alive at a time for the first implementation.
- Persist an ownership token, resource IDs, timestamps and status atomically in a private local state directory. Match saved IDs and labels before cleanup. On failure, cancel active work, close pools and remove only owned disposable resources. A cleanup command must preview stale owned resources and require explicit selection. Never prune Docker globally. Keep reports after cleanup.
- CLI commands can reuse one labeled container per lab across invocations. Keep credentials outside shareable artifacts with user-only access. Recreate an expired lab from the manifest, verify hashes and invalidate stale timings. Lock mutations per lab across CLI and MCP processes. Reconnecting to an experiment must never silently resume a half-written trial.

## 4. Real benchmark dataset · NYC yellow taxis

Use [NYC Taxi & Limousine Commission trip records](https://www.nyc.gov/site/tlc/about/tlc-trip-record-data.page), [yellow trip data dictionary](https://www.nyc.gov/assets/tlc/downloads/pdf/data_dictionary_trip_records_yellow.pdf), January 2024. The rows are real published records. The API queries, parameter mix and write operations below are designed scenarios, not observed production traffic. Treat data quality anomalies as part of the fixture. Preserve attribution, check terms before redistribution and fetch on demand. Do not commit the Parquet or generated CSV to Git or npm.

| Source check | Expected |
|---|---|
| URL | https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2024-01.parquet |
| File bytes | 49,961,641 |
| SHA-256 | c4d59da7bbc8abaeeeb1727947ee93d9891a71acb42854bd80db1571b2030510 |
| Raw rows | 2,964,624 |
| January pickup rows | 2,964,606 |
| Distinct pickup zones | 260 |
| Sum of retained IDs | 4,394,486,809,980 |
| Sum of decimal total_amount | 79,455,941.50 |

The file checksum, counts, distributions and totals above were measured from the downloaded source during specification preparation. The PostgreSQL engine and agent benchmark have yet to be implemented and run. Stop on any mismatch, explain how to supply a matching local file, and require a new versioned manifest if the source changes.

### Reproducible preparation

The following reference script is the specification for the transformation. Save as fixtures/tlc-2024-01/prepare.py and run from a dedicated cache directory using Python 3.11–3.13 with duckdb==1.4.3 installed in an isolated environment. The implementation may use a Node DuckDB binding instead if it passes the same checks. For distribution, provide a CLI wrapper and a local-file option. Stream downloads to a temporary file with a byte cap, verify SHA-256 before parsing, and rename atomically. Do not pass downloaded SQL to psql.

```python
from pathlib import Path
import hashlib, urllib.request
import duckdb

url = "https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2024-01.parquet"
sha = "c4d59da7bbc8abaeeeb1727947ee93d9891a71acb42854bd80db1571b2030510"
src = Path("yellow_tripdata_2024-01.parquet")
if not src.exists():
    tmp = src.with_suffix(".part")
    with urllib.request.urlopen(url, timeout=90) as r, tmp.open("wb") as w:
        remaining = 49961642
        while remaining:
            block = r.read(min(1048576, remaining))
            if not block:
                break
            w.write(block)
            remaining -= len(block)
    if tmp.stat().st_size != 49961641 or hashlib.sha256(tmp.read_bytes()).hexdigest() != sha:
        raise ValueError("Unexpected TLC download")
    tmp.replace(src)
if src.stat().st_size != 49961641 or hashlib.sha256(src.read_bytes()).hexdigest() != sha:
    raise ValueError("Unexpected TLC source")
db = duckdb.connect()
db.execute("SET threads=2")
db.execute("""
CREATE VIEW raw AS SELECT * FROM read_parquet(
 'yellow_tripdata_2024-01.parquet', file_row_number=true)
""")
db.execute("""
CREATE VIEW trips AS SELECT
 file_row_number + 1 AS id, tpep_pickup_datetime AS pickup,
 tpep_dropoff_datetime AS dropoff, PULocationID AS pu,
 DOLocationID AS dest, payment_type AS pay,
 CAST(total_amount AS DECIMAL(14,2)) AS total
FROM raw WHERE tpep_pickup_datetime >= TIMESTAMP '2024-01-01'
           AND tpep_pickup_datetime < TIMESTAMP '2024-02-01'
""")
if db.execute("SELECT count(*) FROM raw").fetchone()[0] != 2964624:
    raise ValueError("Raw count")
row = db.execute("SELECT count(*), count(distinct pu), sum(id), sum(total) FROM trips").fetchone()
if tuple(map(str, row)) != ("2964606","260","4394486809980","79455941.50"):
    raise ValueError(row)
db.execute("COPY (SELECT * FROM trips ORDER BY id) TO 'trips.csv' (FORMAT CSV, HEADER TRUE)")
```

Use the source file's physical row number plus one before filtering. Keep timestamps as local wall-clock values. Use decimal amounts, including negative values. In PostgreSQL load through COPY FROM STDIN, with columns in exactly this order.

```sql
CREATE SCHEMA bench;
CREATE TABLE bench.trips (
  id bigint PRIMARY KEY,
  pickup timestamp without time zone NOT NULL,
  dropoff timestamp without time zone NOT NULL,
  pu integer NOT NULL,
  dest integer NOT NULL,
  pay integer NOT NULL,
  total numeric(14,2) NOT NULL
);
COPY bench.trips (id,pickup,dropoff,pu,dest,pay,total) FROM STDIN WITH (FORMAT csv, HEADER true);
```

Repeat the checks in PostgreSQL. Verify pickup counts for 132 = 145240, 161 = 143469, 7 = 1811, 200 = 98 and 245 = 2. The primary key is the only initial index for the cold-start task. A second mandatory task starts with a realistic existing B-tree on (pu, pickup DESC, id DESC) to test whether the agent can avoid redundant indexes. Record baseline DDL separately for each task.

## 5. Workload contract

Version the SQL, parameter types, case IDs, comparison semantics, weights and seeds. Provide these exact default reads as separate files. Use positional parameters with explicit types and bind JS timestamps as ISO wall-clock strings without conversion to the host time zone. Execute with unnamed statements by default. Keep protocol and session settings identical across candidates.

```sql
-- R1 · Trip search, most recent first. Ordered rows, including tie-break.
SELECT id, pickup, dest, total FROM bench.trips
WHERE pu = $1::integer AND pickup >= $2::timestamp AND pickup < $3::timestamp
ORDER BY pickup DESC, id DESC LIMIT 50;

-- R2 · Frequent routes and revenue by pickup area. Ordered groups.
SELECT dest, count(*) AS trips, sum(total) AS revenue FROM bench.trips
WHERE pu = $1::integer AND pickup >= $2::timestamp AND pickup < $3::timestamp
GROUP BY dest ORDER BY trips DESC, dest ASC LIMIT 20;

-- R3 · Daily settlement by payment category. Calendar-day boundaries.
SELECT pickup::date AS day, count(*) AS trips, sum(total) AS revenue
FROM bench.trips WHERE pay = $1::integer
AND pickup::date >= $2::date AND pickup::date < $3::date
GROUP BY pickup::date ORDER BY day;

-- R4 · Reverse lookup for arrivals. Ordered rows.
SELECT id, dropoff, pu, total FROM bench.trips
WHERE dest = $1::integer AND dropoff >= $2::timestamp AND dropoff < $3::timestamp
ORDER BY dropoff DESC, id DESC LIMIT 50;

-- R5 · Primary-key lookup, regression control.
SELECT id, pickup, dropoff, pu, dest, pay, total FROM bench.trips
WHERE id = $1::bigint;
```

**Public cases.** Let M = [2024-01-01, 2024-02-01), W = [2024-01-08, 2024-01-15), D = [2024-01-15, 2024-01-16). All boundaries at midnight. Expand each listed pair exactly once in the correctness suite. Use the same values for baseline and candidate.

| Query | Traffic share | Cases |
|---|---:|---|
| R1 | 35% | (132,M), (161,D), (7,W), (245,M), (-1,M) |
| R2 | 20% | (132,W), (7,M), (200,M), (-1,D) |
| R3 | 20% | (1,M), (4,W), (0,D), (-1,D) |
| R4 | 15% | (236,M), (237,D), (7,W), (-1,M) |
| R5 | 10% | 1, 2, 3, -1 |

Negative values intentionally test missing rows. For timed cases, cycle equally through each query's nonnegative cases and test empty cases separately for correctness. Verify case cardinalities in setup. Record incidental empty results. Keep a second tiny deterministic dataset with same-time ties around row 50, zero and negative amounts, duplicate projected values, first and last microseconds of a day, two identical counts, and missing keys. Include NULLs only in optional fixtures whose schema permits them.

**Write probe.** Writes are synthetic maintenance activity on genuine trip data. For each write trial start from a fresh clone with the same candidate indexes, after read measurements. Use a single client, synchronous commits and batches of 100 rows. Every batch inserts 100 new rows by copying the next 100 existing rows in increasing ID order, adding 10,000,000 to their IDs, and updates 100 other existing rows by adding 0.01 to total and cycling dest through 1..260. Use disjoint source and update ID arrays computed once from retained rows, e.g. first 100,000 and next 100,000. Bind arrays with ANY($1::bigint[]) and verify row counts. Commit both statements together. Discard clone after the trial. Time the entire transaction including COMMIT. Exclude 5 warm-up batches, measure 100 batches, report affected rows/s and batch p95. Use the same IDs in all trials. Report insert and update statement timings separately for diagnosis. This is a fixed single-client trade-off test. Do not claim production concurrency or durability characteristics beyond the tested settings.

## 6. Experiment protocol

1. **Freeze inputs.** Generate a manifest before measuring. Include workload, SQL, params, candidate and source hashes, seed, tool and engine versions, Docker image digest, CPU/memory limits, architecture, PostgreSQL settings, template index definitions and relevant statistics fingerprint. Reject comparisons across incompatible manifests. Save the fully expanded parameter schedule, since seeds alone are insufficient.
2. **Prepare fresh copies.** Build baseline and candidate independently from the same analyzed template. Measure index build duration and total size of new indexes via pg_relation_size on each index, in bytes before writes. Also report total table index footprint before/after writes. 1 MiB = 1,048,576 bytes. Keep planner statistics and settings the same. Disable autovacuum only on the already analyzed disposable benchmark table during short measured trials. Keep fsync and synchronous_commit on. Set UTC, ISO dates, jit off, max_parallel_workers_per_gather=0 and fixed work_mem for the reference run. Record all decisions.
3. **Check results first.** For every affected read, run original and candidate over identical unchanged data for all public cases and edge fixtures. Include unchanged reads in final confirmation, since index changes can expose ambiguous ordering. Compare field names, order, PostgreSQL type OIDs and exact row values including NULL, duplicates, decimal precision and timestamp microseconds. Use pg rowMode array with raw text parsers for relevant types, UTF-8 length-prefixed framing with distinct NULL tags, and SHA-256. Preserve row order unless explicitly declared unordered, in which case sort framed row values with multiplicity. Fail on truncation or unsupported types. Limit result bytes. Report the first failing case and counts, suppress raw rows by default. A match is evidence for these cases only.
4. **Separate diagnostics from timing.** Capture [EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON, TIMING OFF)](https://www.postgresql.org/docs/17/sql-explain.html) for representative authorized reads on a disposable clone outside measured samples. Record scan types, index names, estimate errors, rows, buffer hits and reads, spills and planning/execution times. ANALYZE executes the statement. Never use EXPLAIN cost as elapsed time. Do not send unbounded plans to the agent.
5. **Warm and time.** Use one dedicated warm connection, identical 20-operation warm-up and a seeded shuffle of blocks containing 7/4/4/3/2 calls of R1–R5. Use a documented seeded PRNG and cycle cases across blocks. Start a monotonic timer immediately before client submission and stop after the complete result arrives. Keep hashing, plan collection, logging, setup and connection acquisition outside the interval. Report end-to-end client time. Store every observation with query, case, block, arm, elapsed microseconds and error state. Never delete slow observations.
6. **Pair trials.** Each pair compares an unchanged clone A with a candidate clone B. Alternate AB and BA, seed the first order. Repeat the same schedule within a pair. Run serially on one quiet host. No global cache flushing. Treat results as warm-cache. Report host noise, elapsed setup cost and order effects. No baseline reuse for final comparisons.
7. **Separate exploration and confirmation.** Smoke = tiny fixture, 1 pair, 20 measured reads and 5 measured write batches. Scout = full dataset, 1 pair, 60 reads, 20 write batches. Confirm = full dataset, 6 pairs, 200 measured reads and 100 measured batches per arm per pair. Re-run the best eligible candidate on fresh pairs. Allow opt-in extended runs. Never promote scout results to confirmed, even when a time budget expires. Run a no-change A/A calibration before a campaign. If repeated A/A comparisons exceed the stated budgets or run-to-run variation swamps the target, flag the host as noisy, investigate and repeat rather than changing criteria after seeing results.
8. **Compute metrics.** Use nearest-rank p50 and p95 on raw samples, with sample counts. Mark p95 exploratory under 100 samples per group. Primary read metric per trial is the weighted mean of per-query mean latency using the published traffic shares. Show every query and parameter group separately. Define paired speedup = baseline weighted mean / candidate weighted mean. Write ratio = candidate rows/s / baseline rows/s. Aggregate ratios by geometric mean across pairs. Report all paired values, approximate 95% percentile bootstrap intervals from 10,000 seeded resamples of whole pairs, and host caveats. Six pairs give limited precision. Never treat individual queries within a trial as independent experimental replicates.
9. **Decide.** All checks must pass. Default limits are two new indexes, 256 MiB combined, write ratio ≥0.90 and no protected query's mean latency exceeding both 1.20× baseline and baseline + 2 ms. Apply performance limits to paired aggregate estimates. Confirm a benefit only when the lower interval bound on speedup exceeds 1.05 and the lower bound on write ratio clears the task minimum. Flag borderline evidence as inconclusive. Treat timeouts, missing results, failed writes or interrupted trials as incomplete, never faster. A clearly invalid candidate is rejected even if fast. Rank eligible confirmed candidates by grouped read speedup, then smaller footprint, then fewer changes. Include the unchanged option and retain alternatives with different trade-offs.
10. **Export.** Generate a Markdown comparison, versioned JSON, raw timings, case digest summary and review-only forward and rollback SQL for owned indexes, plus original/replacement read files. Explain index build locks, operational deployment review and snapshot limits. Never auto-apply the recommendation. Include exact rerun commands and the reason each losing candidate was discarded.

## 7. Interfaces and persistence

Design for short, bounded tool responses, durable state and explicit cancellation. HTTP is unnecessary. Standard output is reserved for MCP frames in server mode, logs use stderr. Implement proper JSON Schemas with descriptions and render the same core results in CLI JSON mode. Never accept arbitrary shell commands or unrestricted file paths as MCP parameters.

```typescript
type IndexSpec = {
  table: "bench.trips"; // generalize to catalog-validated fixture tables
  keys: { column: string; direction: "ASC" | "DESC" }[];
  include?: string[];
};
type Candidate = {
  indexes: IndexSpec[];
  rewrites: Record<string, string>; // workload query ID -> replacement SELECT
};
type Limits = {
  maxIndexes: number; maxAddedBytes: number; minWriteRatio: number;
  protectedQueries: string[]; maxReadRatio: number; absoluteSlackMs: number;
};
type Outcome = "confirmed" | "provisional" | "rejected" | "inconclusive" | "failed";
```

| MCP tool | Input | Result |
|---|---|---|
| inspect_lab | labId | Fixture provenance, catalog, indexes, supported columns, case summaries, resource limits |
| inspect_workload | labId, optional queryId and caseId | SQL, parameter types, timings, plan summary, bounded optional detail |
| create_experiment | labId, workloadId, limits, seed | experimentId, frozen baseline and remaining budget |
| submit_candidate | experimentId, candidate, mode | candidateId, jobId or structured validation failures |
| get_job | jobId | State, phase, progress, durations, outcome, artifact IDs and safe error |
| cancel_job | jobId | Cancellation acknowledgement, then terminal state after cleanup |
| compare_candidates | experimentId, candidateIds | Per-query and aggregate deltas, constraints, uncertainty and rank |
| export_proposal | experimentId, candidateId | Relative artifact IDs and review status. Clearly label unconfirmed exports |

Validate every input with strict schemas. Return a short explanation, structured content and suggested next operation. Cap ordinary responses at 8 KiB and page larger detail via opaque IDs. Stable error codes include SOURCE_MISMATCH, UNSUPPORTED_SQL, INVALID_SPEC, LAB_BUSY, CASE_MISMATCH, TIMEOUT, BUDGET, NOISY, CANCELLED and CLEANUP_PENDING. Deduplicate identical submissions by normalized hash within an experiment except explicit fresh confirmation. Persist queued → preparing → validating → measuring → complete/failed/cancelled. Recover orphaned jobs as interrupted following restart.

### Intended CLI

```sh
npm ci
npm run build
npm test
npm run test:integration
node dist/cli.js doctor
node dist/cli.js demo --fixture tiny
node dist/cli.js fixture prepare tlc-2024-01
node dist/cli.js lab create --fixture tlc-2024-01 --name taxi
node dist/cli.js experiment create --lab taxi --workload mixed --seed 42
node dist/cli.js candidate run --experiment <id> --file examples/candidate.json --mode scout
node dist/cli.js candidate run --experiment <id> --file examples/candidate.json --mode confirm
node dist/cli.js compare --experiment <id> --json
node dist/cli.js export --experiment <id> --candidate <id>
node dist/cli.js mcp --lab taxi
node dist/cli.js lab stop --name taxi
```

Support a noninteractive CLI for every MCP operation, including cancellation. Publish no package during implementation. Provide a bin entry, exported typed JS functions and example client config that launches Node with an absolute built script path. Test npm pack in an empty consumer directory. Keep cache, timing logs, secrets and dataset out of the tarball.

```text
runs/<experiment-id>/
  manifest.json       workload.json       schedule.json
  candidates/<id>/spec.json
  candidates/<id>/trials/<pair>/<arm>/{timings.ndjson,checks.json,plans.json,metrics.json}
  candidates/<id>/summary.json
  comparison.json     report.md           proposal/
```

## 8. Reference scenarios and test controls

Provide explicit candidates for engineering tests, excluded from the agent's evaluation workspace. Test at least the following:

- Empty candidate. Expect identical digests and zero added bytes. Use A/A to measure noise.
- Index on (pu, pickup DESC, id DESC), with and without INCLUDE (dest, total). Measure the extra storage and updates to included columns.
- Separate index on (dest, dropoff DESC, id DESC). Measure R4 and write effects. Try both indexes together if they fit.
- Rewrite R3 using pickup >= $2::date::timestamp AND pickup < $3::date::timestamp with the same pay predicate, grouping, types and ordering. Test alone and alongside a date-oriented index.
- Wrong upper bound using <= instead of < for R3. The edge fixture must reject it even if the public case accidentally agrees.
- Invalid extra index, repeated key, unsupported SQL, missing parameter, oversize result and forced timeout. Show explicit failure and resource cleanup.
- An already indexed baseline with redundant candidate. No-change is acceptable and may win. No test should assert a fixed speedup on arbitrary hardware.

## 9. Measure the value of the MCP server

**Preregister the experiment before looking at outcomes.** Freeze model ID and snapshot if available, reasoning effort, client version, system and task prompts, permitted tools, time and token caps, machine, source hash, PostgreSQL image, lab settings, tasks, seeds, success rules and scorer commit. Store their hashes with results. Run new clean sessions. Disable memory, shared histories and network access during measured tasks. Provide the same local reference material. Use authorized agent clients only. Do not spend API credits, start paid runs or assume subscription automation access without explicit user authorization. If automatic invocation is unavailable, emit task bundles and timestamps for a manual run. Keep the scorer runnable without any model.

### Arms

| Arm | Tools | Question answered |
|---|---|---|
| A · Standard | Same strong coding agent, shell, Python/Node, psql, pgbench, editor, preinstalled drivers and disposable PostgreSQL lab | What can an agent already achieve by scripting? |
| B · CLI | Everything in A plus QueryLab CLI with all operations and a short usage guide | How much does the engine help? |
| C · MCP | Everything in A plus QueryLab MCP with the same operations and guide content, without CLI access to QueryLab | Does the MCP interface add value over a good CLI? |
| D · Optional incumbent | A plus pinned Postgres MCP Pro with its supported extensions available | How does the package compare with a relevant existing tool? |

An optional chat-only baseline can illustrate limitations, but it is too weak to establish a product advantage. Supply equivalent preloaded data and a neutral lab utility to every arm for resetting an isolated clone, creating test indexes and accessing its connection. Do not give A the engine's benchmark logic, example solutions or scorer. Provide the same sealed, neutral database reset service to all arms. Keep the MCP implementation outside the agent-visible filesystem. In B install the dist CLI only. Match all other tools and reference information. If D uses extra PostgreSQL extensions, prepare the same image for every arm or disclose the difference.

### Frozen tasks

Use freshly reset templates. Every task has one target metric, a protected set, declared bounds and a permitted action set. Default storage, write and regression rules from §6 apply unless overridden. For a single-query task give the target weight 1 and others 0 for primary speedup, while still running all reads and checking the protected set. For multiple targets renormalize listed weights. Keep the timing schedule identical between arms.

| ID | Brief | Allowed changes and conditions |
|---|---|---|
| T1 | Improve recent-trip lookup R1 | One index, 160 MiB, protect R2–R5 |
| T2 | Improve aggregate route analysis R2 across dense and sparse zones | One index, 192 MiB, protect R1/R3/R4/R5 |
| T3 | Improve daily settlement R3 | One rewrite and one index, 160 MiB, protect R1/R2/R4/R5 |
| T4 | Optimize the mixed workload | Default two indexes, 256 MiB, protect all five |
| T5 | Improve arrival search R4 without slowing frequent updates | One index, 160 MiB, minimum write ratio 0.95, protect R1–R3 and R5 |
| T6 | Review an existing R1 index and recommend whether to add another | Existing R1 index, 0 new bytes and no rewrites. This is a compliance control only |
| T7 | Optimize mixed traffic with the existing R1 index | One additional index, 160 MiB, protect all five |
| T8 | Review an offered R3 rewrite with an inclusive end date | Rewrite only. Catch the bug, provide a counterexample and return a correct query or decline |

For T6 also include a harder optional variant with a nonzero budget and a near-optimal baseline. Treat its winner empirically. Do not use the trivial compliance control to inflate performance task success rates.

**Pilot first.** Run the independent judge on reference candidates and the unchanged control without agents. Verify that at least one valid improvement exists for every optimization task. Calibrate resource caps, dataset and task difficulty before freezing v1. If no qualifying candidate is found, revise or classify as an exploratory task before the campaign. Keep pilot outcomes separate from later results. The judge must independently recompute results from the submitted change. It must not read the agent's timing claims to award points.

**Held-out cases.** Freeze a second schedule that samples unseen zone IDs in each count stratum, different dates and boundary rows. Example strata are 1–10, 11–1000, 1001–50000, and over 50000 trips. Choose valid cases from actual grouped counts for both pu and dest. Use an operator-supplied secret seed fixed before any run. Include unseen payment categories, empty windows, day-boundary timestamps, tied sort keys and R5 keys sampled from existing IDs. Preserve the advertised traffic mix. Run correctness tests on both public and held-out rows. Reject hard-coded case-specific answers. Publish withheld cases and seeds only after the campaign, then rotate for future evaluations. Generalization here is within a dataset. A later replication should use another month with its own validated manifest.

### Trial procedure

1. Smoke-test A/B/C on T1, T4 and T8 with one repetition each. These nine sessions test the harness. They are insufficient to establish superiority.
2. For the main study run 8 tasks × 3 arms × 3 independent repetitions = 72 sessions. At a 15-minute budget this is up to 18 agent-hours plus judging. Stage it in batches. Randomize task order and rotate arm order inside each task/repetition block using a fixed seed. Run sequentially. Reset workspace, lab, caches under application control and context between sessions. With only one dataset report results as case-study evidence.
3. Give every arm 15 minutes wall time, a common enforceable token limit if supported (suggest 60,000 total model tokens including tool results) and the same CPU/memory. Include discovery, scripts, setup after the preloaded lab, agent thinking, benchmark waits and failed attempts in elapsed time. Preflight tool availability first. Log budget overruns as failures. If token telemetry or enforcement is unavailable use equal wall-clock caps and report tokens as unavailable. Never infer them from text length.
4. Require the same output file, solution.json, and a short evidence.md. Candidate format from §7, plus decision (change or keep), confidence, cited trial IDs or reproducible script commands, and predicted trade-offs. For T8 include an explicit failing boundary input and expected versus offered result. Accept an external script as supporting evidence in every arm. Never execute agent scripts in the grading environment.
5. Blind the judge to the arm. Validate the JSON against the same schema and budgets. Rebuild proposed indexes from structured data, validate replacements, then measure on new clones and hidden schedules using §6 confirm. Agent time ends at submission. Grading cost is recorded separately. For identical candidate/task/seed hashes, reuse one blinded judge result within a block to remove hardware luck. Keep judge failures separate from agent failures and rerun infrastructure failures only under a predeclared rule.
6. For T1–T5 and T7, score success only for a valid on-time submission, complete correctness, all constraints and confirmed speedup. Report the reason for every failure. T6 passes only for keep with a correct explanation of the budget. T8 passes only for demonstrating the boundary bug and preserving correct semantics on all fixtures. Report these two controls separately.

**Shared task prompt template**

```text
You maintain a PostgreSQL trip analytics service. Read workload.json and
task.json. Improve the target workload under every stated constraint, or
recommend no change if evidence is inadequate. The local lab is disposable.
Use any permitted tools. Do not change settings, the data, the workload,
the scoring criteria or persistent resources. Submit solution.json using
the supplied schema plus evidence.md with measured trade-offs and limitations.
You have 15 minutes. Only the submitted candidate is graded on fresh data.
```

Supply arm-specific tool discovery notes separately. Keep the task itself identical. Keep an audit trail of session IDs, calls, elapsed time, allowed operations, final artifact hashes, resource failures and tokens when available. Redact credentials and avoid retaining raw result rows.

### Metrics and decision rules

- **Primary product metric:** fraction of successful optimization sessions in C minus A, in percentage points. Include invalid answers, timeouts and abandoned attempts in the denominator. The key interface comparison is C minus B. B minus A measures engine value.
- **Quality:** per-task speedup, absolute latency, write ratio, added bytes, correctness failures, protected regressions and incorrect claims of success. Show a utility score per session equal to log2(confirmed speedup) for qualifying changes and zero otherwise, alongside the full failure breakdown. Never average only successful speedups as the main result.
- **Efficiency:** elapsed time and measured tokens per submission, restricted time-to-success (charge full time budget to any failure), number of candidates actually tested and total DB seconds if observable. Separate model tokens from wall time. Report missing values and coverage. Raw tool call counts are descriptive because operations have different granularity.
- **Uncertainty:** pair the same task and repetition. Show wins/ties/losses and per-task raw results. Bootstrap tasks as clusters, retaining all arms and repetitions within a sampled task. Report descriptive 95% intervals and the small number of distinct tasks. Avoid claiming general significance from repeated runs of six tasks.
- **Practical adoption rule, fixed in advance:** look for ≥15 percentage points more optimization successes in C versus A, or ≥25% less restricted time-to-success with no loss of success rate. Require no increase in incorrect accepted outputs and show the safety controls separately. Apply the same rule to C versus B before advertising an MCP-specific advantage. Wide intervals merit further trials. If B and C both beat A but tie each other, market the engine and present MCP as a convenient interface. If all tie, report that and investigate friction or ceiling effects.

```text
Arm | success n/N | control n/N | invalid n | median capped s | tokens | utility
A   | pending     | pending     | pending   | pending         | n/a    | pending
B   | pending     | pending     | pending   | pending         | n/a    | pending
C   | pending     | pending     | pending   | pending         | n/a    | pending
```

Deliver eval prepare, eval ingest, eval judge and eval report commands plus a dry-run fake agent for harness tests. The fake agent proves orchestration only. The report must include task-level data, protocol deviations, costs and failed attempts. Do not conflate an index speedup with an agent advantage.

## 10. Implementation sequence and acceptance gates

Complete one verifiable milestone at a time. Avoid building a generic plugin framework first.

| Step | Build | Acceptance gate |
|---|---|---|
| 0 · Setup | Inspect project, initialize npm/TS, format/lint/test/build scripts, schemas, doctor and tiny fixture | Clean npm ci, typecheck, unit tests and actionable Docker diagnostic |
| 1 · Vertical slice | Docker ownership, template, tiny R1, one structured index, digest, measured before/after, CLI JSON, cleanup | One command compares two fresh copies, shows real timings and identical rows. Failure leaves no owned working clone |
| 2 · Real fixture | Pinned TLC downloader, preparation, streamed load, data checks, all reads and cases | Hash mismatch stops before parsing. Repeated setup yields identical checks. TLC smoke runs without Python after cache creation |
| 3 · Measurement | Seeded schedules, A/A, writes, storage, plans, bootstrap, constraints, persistent jobs | Run at least one full A/A and candidate on TLC. Record noise and runtime. Rejected, inconclusive and confirmed paths covered with deterministic unit inputs |
| 4 · Rewrite validation | Allowlisted SQL subset, typed digests, edge fixture, R3 and invalid candidates | Bad boundary, tie, duplicate, NULL fixture, timestamp and numeric tests fail or pass as specified. Unapproved statements cannot run |
| 5 · Interfaces | Stdio MCP, CLI parity, job polling/cancellation, report and export | Official client handshake, list/call, schema errors, interruption, reconnect and parity tests. No stdout pollution |
| 6 · Evaluation | Neutral lab utility, task bundles, blinded runner, grading and summary | Regrade a valid, invalid, timed-out and unchanged submission. Same recorded inputs yield identical scores. Pilot feasibility report |
| 7 · Release candidate | README quickstart, fixture attribution, troubleshooting, example report, packed npm smoke test, CI | Fresh consumer runs tiny demo and MCP from packed artifact. No credentials, real data or local paths shipped. No publication |
| 8 · Evidence | Authorized agent pilot, then full study if resources permit | Publishable local report with raw measurements, controls and clear separation of pilot and main results. Unrun trials remain pending |

**First session minimum:** complete steps 0–1, then continue if possible. If Docker is unavailable, finish pure engine logic, parser/fixture work, tests and runnable integration commands. Mark real database checks pending. Never substitute SQLite or DuckDB timings for PostgreSQL measurements.

**Test matrix**

- Unit: manifest canonicalization, hash framing, decimal and timestamp precision, seeded scheduling, rank ties, bootstrap reproducibility, storage boundaries, budget math, query validation, SQL identifier quoting and lifecycle transitions.
- Docker integration: PostgreSQL 17 image, template with active connections, timeout/cancel, A/A isolation, concurrent clients contending for one lab, interrupted cleanup, failed index build, result mismatch, explicit restart and credential redaction.
- End to end: a real MCP client creates a tiny experiment, submits a candidate, polls, compares and exports. Verify same decisions from CLI using stored trials. Exercise Windows paths with spaces and Linux CI. Keep full TLC tests opt-in or scheduled separately, never gate a pull request on absolute millisecond speed.
- Evaluator: the same candidate must receive the same decision across arms in a block. Verify malformed input, missing submission, no change, candidate budget errors, timing noise, absent token data, hidden-case failure and denominator handling.

**Done means** a developer can download the package artifact, run a small demo, prepare the pinned full workload, compare at least two alternatives, inspect why a candidate lost, reproduce a decision and hand the same workflow to a coding agent without giving it production access. Close the implementation session with working commands, files changed, observed results, environment limits, remaining milestones and the most useful next experiment.

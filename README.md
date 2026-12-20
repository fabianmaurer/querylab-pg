# QueryLab — Catch SQL regressions before you merge

Test whether a PostgreSQL rewrite changes query results. QueryLab runs both queries against the same synthetic fixtures in a disposable PostgreSQL 17 database. It can omit one row at a time to find counterexamples the original sample misses.

Use QueryLab as a CLI, TypeScript library or local MCP server. No production credentials are needed.

In the [orders example](#quick-start), replacing a `LEFT JOIN` with an `INNER JOIN` passes both date checks. Then QueryLab omits order `101`. The original query still lists customer `1` with zero orders. **The rewrite drops that customer.** QueryLab reports the failing case and the omitted row so you can reproduce the bug.

## When to use QueryLab

| What the agent needs to know | Where to start |
|---|---|
| Why is this query slow? Which indexes might help? | Inspect plans and index options with a database MCP such as [Postgres MCP Pro](https://github.com/crystaldba/postgres-mcp). |
| Does the proposed rewrite change results? | [Connect QueryLab](#connect-via-mcp) and pass schema SQL and both SELECTs to `verify_rewrite`. For a saved suite use `inspect_suite` and `check_rewrite`. |
| Could a missing row expose a join or aggregate bug? | Enable `removeOne` in the [project suite](#bring-your-own-query) and rerun the comparison. |
| How can we catch this regression in the next pull request? | Commit the suite and candidate SQL. Run the same check in CI with the [CLI or TypeScript API](#cli-and-typescript). |

A passing suite establishes agreement on the tested inputs. It cannot prove SQL equivalence or a speedup. QueryLab's separate [index and write benchmarks](BENCHMARKS.md) use the bundled taxi workload.

## Quick start

Use Node.js 22.18 or newer (24 recommended), npm and local Docker with Linux containers. The project checker uses one CPU and 768 MiB of database memory. Allow 8 GiB of free space on the host and Docker volume. No database URL, hosted service, Python or AI account is needed for project checks.

Run these commands in a project directory. The npm package is `querylab-mcp` and the executable is `querylab`.

~~~sh
npm install --save-dev querylab-mcp
docker pull postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67
npx --no-install querylab init
npx --no-install querylab check --suite querylab-example/suite.json --file querylab-example/rewrite.sql
~~~

The example checks two dates against six versions of the fixture. The repaired query passes all **12 comparisons**. To see the regression, run the deliberately broken version separately.

~~~sh
npx --no-install querylab check --suite querylab-example/suite.json --file querylab-example/broken.sql
~~~

The command exits with code 1. The key fields in the JSON report identify the first failing case.

~~~json
{
  "valid": false,
  "checked": 7,
  "planned": 12,
  "case": "january",
  "omitted": { "table": "app.orders", "row": 1 },
  "difference": {
    "kind": "row_count",
    "expectedRows": 2,
    "actualRows": 1,
    "position": 1,
    "column": "id"
  }
}
~~~

Compare [the broken join](examples/orders/broken.sql) with [the repair](examples/orders/rewrite.sql). The repair keeps the outer join and filters the aggregate, so customers with zero qualifying orders remain in the report.

## Connect via MCP

### Verify a rewrite without a suite

Start Docker and pull the pinned image once as in [Quick start](#quick-start). Run `npx -y querylab-mcp@0.1.4 mcp` in a private, writable folder. Registry clients can use [server.json](server.json). For manual setup, add this entry to your MCP client.

~~~json
{
  "mcpServers": {
    "querylab": {
      "command": "npx",
      "args": ["-y", "querylab-mcp@0.1.4", "mcp"]
    }
  }
}
~~~

Call `verify_rewrite` with inline SQL. The same session can check different projects. It accepts no paths, connection strings or application code.

~~~json
{
  "schema": "CREATE TABLE invoices(id integer PRIMARY KEY, paid_on date)",
  "original": "SELECT count(id) FROM invoices",
  "candidate": "SELECT count(paid_on) FROM invoices"
}
~~~

The generated unpaid invoice makes `equivalentOnTestedInputs` false. Inspect `counterexample` for the synthetic rows, bindings and first differing result. Check `truncated` before using it as a reproducer. A tool error leaves the rewrite unverified.

Read `status` for both `verify_rewrite` and `check_rewrite`. A `matched` report has `valid: true`, a `different` report has `valid: false`, and an `inconclusive` report has `valid: null`. The one-call tool mirrors this value in `equivalentOnTestedInputs`. If every comparison returned zero rows on both sides with identical columns, add a matching case or fixture and rerun. A scalar count of zero is still a result row.

For direct comparisons against keys, generation samples the cutoff and nearby values for integers, text and dates where possible. References reuse parent keys. Text neighbors are heuristic and depend on length and collation. Matching examples remain important for business-specific identifiers.

The original SELECT drives fixture generation so repairs can reuse the same inputs. QueryLab repeats values, leaves some parents unmatched where possible, and samples NULLs, duplicates, negative and zero values and comparison boundaries. It generates up to 16 rows per table. Large limits, complex filters and business rules can need custom data. Check `nonemptyChecks` and `coverage.truncated` even on a match.

Use explicit output columns and deterministic ordering for LIMIT. The default compares multisets unless the original has ORDER BY. Override with `order` set to `ordered` or `multiset`. For parameters, use casts or direct comparisons, or provide synthetic bindings such as `"cases": [{"name":"january","values":["2025-01-01"]}]`. The first case guides generation.

### Import a schema or save the generated suite

Run these examples from the built checkout. The first command finds a billing regression and exits with code 1. The second saves a suite for inspection or CI.

~~~sh
node dist/cli.js verify --schema examples/billing/schema.sql --original examples/billing/original.sql --candidate examples/billing/proposed.sql
node dist/cli.js generate --schema examples/billing/schema.sql --original examples/billing/original.sql > billing.json
node dist/cli.js check --suite billing.json --file examples/billing/fixed.sql
~~~

Both commands accept `--cases cases.json` containing the array above. Generated suites use the `app` namespace. Use that qualifier for saved-suite comparisons.

- Provide CREATE TABLE statements or plain `pg_dump --schema-only --no-owner --no-acl` output for the relevant tables in a single schema, including referenced tables. QueryLab parses the SQL and constructs fresh tables. It never runs the dump. Defaults and owners are ignored. Single-column primary, unique and foreign keys are supported. Composite keys, CHECK constraints, enums and arrays require a different fixture design.
- In a trusted project with its compiler installed locally, add `--from prisma --schema prisma/schema.prisma` or `--from drizzle --schema src/schema.ts` in place of the SQL file option. Project configuration and modules can execute code. In our Prisma 7 trial the offline diff required a configured datasource URL.
- TypeScript callers can pass the SQL returned by `await schemaFromTypeOrm(dataSource.entityMetadatas)` or `await introspectSchema(client, ["teams", "invoices"], "public")` as `schema` to `verifyRewrite` or `generateSuite`. Supply existing metadata or your own read-only PostgreSQL client. Introspection queries catalogs only. Keep credentials and real data out of MCP requests.

### Connect a saved suite

For an existing suite, launch `npx -y querylab-mcp@0.1.4 mcp --suite /work/shop/querylab-example/suite.json`.

For clients that support Agent Skills, copy the [querylab-sql-review](skills/querylab-sql-review/SKILL.md) folder from `node_modules/querylab-mcp/skills/` into the client's skills directory. The skill guides agents through a review using MCP or the CLI.

Copy the generated `querylab-example/mcp.json` into your client's MCP configuration and adjust the absolute paths. For a project in `/work/shop`, the entry looks like this.

~~~json
{
  "mcpServers": {
    "querylab": {
      "command": "node",
      "args": [
        "/work/shop/node_modules/querylab-mcp/dist/cli.js",
        "mcp", "--suite", "/work/shop/querylab-example/suite.json"
      ],
      "cwd": "/work/shop"
    }
  }
}
~~~

Use a private, writable working directory. On Windows, paths such as `C:/work/shop` work in JSON. Restart the server after changing the suite. Try this prompt in a coding agent that has access to the project files.

> Check `querylab-example/broken.sql` against the QueryLab baseline. If the results differ, use the fixture and the reported omission to explain which customer disappears. Repair the SQL and rerun the same suite. Report how many comparisons passed.

| Tool | Input | Result |
|---|---|---|
| `inspect_suite` | `{}` | Baseline SQL, table definitions and case names. For large suites, pass `nextOffset` as `offset` and concatenate the fragments. |
| `check_rewrite` | `{"sql":"SELECT ..."}` | First difference or number of matching comparisons. Always check `valid`, even when the tool call succeeds. |

The operator selects one suite at startup. The tools accept no file paths, database credentials or migrations. Each check starts and removes its own container. The agent can see baseline SQL and case names. Keep real customer data and secrets out of the fixture.

## Bring your own query

Edit [suite.json](examples/orders/suite.json). Define the tables and rows, a parameterized baseline SELECT, and named cases with values in parameter order. Use `values: []` for a query without parameters.

- Choose `ordered` for exact row order and give both queries a deterministic ORDER BY with tie-breakers. Choose `multiset` to ignore ordering and preserve duplicate counts. Both compare column names, PostgreSQL type IDs, nulls and exact text values. Formatting differences such as numeric scale can matter.
- Set `removeOne` to true to try single-row omissions after the original cases. Row numbers start at 1 within each table. Declare references to prevent orphan rows. See [fixture mutations](#fixture-mutations) for other edge cases.
- Use synthetic data only. The agent sees the baseline SQL, schema and case names. Fixture rows and bound parameters are omitted from inspection. `showValues: true` includes a preview of the first differing cell. Even without previews, repeated checks can reveal information through result differences.
- Use ASCII identifiers starting with a letter, up to 48 characters including digits and underscores. Quote mixed-case names in SQL. Supported types are smallint, integer, bigint, numeric, text, varchar, boolean, date, timestamp, timestamptz and uuid. Use strings for exact decimals, large integers and timestamps. Supply explicit dates and time zones. PostgreSQL runs in UTC.
- Use one SELECT with explicit columns from `app.table_name`. The subset includes inner and left joins with ON, WHERE, DISTINCT, grouping, HAVING, ORDER BY, LIMIT, simple comparisons, arithmetic, NULL tests, COALESCE, count, sum, min, max, avg, lower, upper, length and abs. Use contiguous parameters starting at `$1`. No general SQL execution, CTEs, window functions, SELECT * or arbitrary functions.
- QueryLab accepts one level of `EXISTS` or `NOT EXISTS`, for example `SELECT t.id FROM app.teams t WHERE EXISTS (SELECT 1 FROM app.invoices i WHERE i.team_id=t.id)`. Use distinct aliases, SELECT 1, a FROM clause and WHERE inside the subquery. The three-relation limit covers all scopes combined. Other subqueries remain unsupported.
- Keep fixtures small. Limits include 1 MiB JSON, eight tables, 32 columns and 1,000 rows per table, three joined relations with a maximum product of 100,000 rows, 32 cases, 16 parameters, 128 total comparisons, 8,192 SQL characters and 10,000 result rows per query. The default result byte limit is 1 MiB.

A match establishes agreement on the tested inputs only. Give the fixture meaningful boundaries, duplicates, empty results and nulls. Performance measurements are available separately for the [taxi workload](BENCHMARKS.md).

## Fixture mutations

The [billing suite](examples/billing/suite.json) contains only paid invoices. Replacing `count(i.id)` with `count(i.paid_on)` appears safe even if you drop rows. Declaring `{"name":"paid_on","type":"date","nullable":true}` lets QueryLab automatically make an invoice unpaid and expose the undercount. Run the example from a built source checkout.

~~~sh
node dist/cli.js check --suite examples/billing/suite.json --file examples/billing/proposed.sql
node dist/cli.js check --suite examples/billing/suite.json --file examples/billing/fixed.sql
~~~

Declare constraints on individual columns. Use `primaryKey: true` for one column per table, `unique: true` for a unique column, and `nullable: false` for required values. A reference such as `"references": {"table":"teams","column":"id"}` must target a primary or unique column with the same type. PostgreSQL rejects invalid seed data and skips edits that violate declared constraints, including removals of referenced parents. Composite keys, checks and business rules must be considered separately.

By default, QueryLab edits only columns with an explicit `nullable` declaration. Fixtures with just names and types keep their original checks. Set `"mutations": false` on the suite to disable column edits, or `"mutations": true` to also try boundaries and duplicates on unannotated columns. `removeOne` is independent. Inspect `mutationMode`, `mutations` and any `mutationHint` in the report to see which settings applied.

QueryLab alternates the following independent edits and any requested omissions. Each variant starts from the original rows.

- Replace one value with NULL only on a column marked `nullable: true`. Omitting the flag still allows existing NULLs.
- For direct comparisons between a baseline column and a parameter, try the cutoff and one step on either side. The step is 1 for integer, bigint and numeric, one day for date, and one microsecond for timestamps.
- Copy a different non-null value from the same column to create a duplicate. Primary and unique columns are excluded from this operation.

The first mismatch includes the case and any `mutation` or `omitted` row. For a boundary mutation, `sourceCase`, `parameter` (one-based) and `offset` identify the edit. The planner limits work to 256 edit attempts and 128 total comparisons, including unmodified cases. `coverage.plannedVariants` counts generated variants by kind, even when execution stops early. `constraintSkips` counts illegal edits and `unchanged` counts redundant ones. If `coverage.truncated` is true, the planner stopped before exhausting the variants. Narrow the suite to focus on a particular risk.

## CLI and TypeScript

In CI, install dependencies, pull the pinned image and run the same `querylab check` command as in the quick start. Commit the suite and proposed SQL. The JSON report includes hashes of both inputs.

| Exit code | Meaning |
|---|---|
| 0 | All comparisons matched with at least one nonempty result |
| 1 | A difference was found |
| 2 | Invalid input, unsupported SQL or a runtime error. Check stderr. |
| 3 | Inconclusive. All compared results were empty. Read the JSON on stdout. |

The JavaScript API runs the same check.

~~~js
import { readFileSync } from 'node:fs'
import { checkRewrite } from 'querylab-mcp'

const read = file => readFileSync('querylab-example/' + file, 'utf8')
const result = await checkRewrite(JSON.parse(read('suite.json')), read('rewrite.sql'))
if (result.valid === null) {
  console.error(result.explanation)
  process.exitCode = 3
} else if (result.valid === false) {
  console.error(result.case, result.omitted, result.difference)
  process.exitCode = 1
}
~~~

## Troubleshooting

- **Docker setup** — Run `npx --no-install querylab doctor` to check the engine and image. The default benchmark profile needs two CPUs and 3 GiB. Set `QUERYLAB_PROFILE=background` to check project-mode resources.
- **Interrupted checks** — Run `npx --no-install querylab cleanup` in the same directory to inspect owned containers. Use `cleanup --select NAME` to remove one. Keep `.querylab/` private.
- **Working from source** — Run `npm ci` and `npm run build` in the checkout. Substitute `node dist/cli.js` for `npx --no-install querylab`. Use `npm pack` to build a local tarball. See the [benchmark and testing guide](BENCHMARKS.md) for the full verification workflow.

## License

[MIT](LICENSE). The optional taxi benchmark downloads [NYC TLC trip records](https://www.nyc.gov/site/tlc/about/tlc-trip-record-data.page) separately. The package includes synthetic examples and no TLC trip data.

See the [changelog](CHANGELOG.md), [contributing guide](https://github.com/fabianmaurer/querylab-pg/blob/master/CONTRIBUTING.md) and [release process](https://github.com/fabianmaurer/querylab-pg/blob/master/RELEASING.md).

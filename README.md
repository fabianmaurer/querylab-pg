# QueryLab · PostgreSQL MCP server for SQL regression testing

**Will this optimized SQL query return the same rows?** QueryLab lets coding agents compare a PostgreSQL SELECT rewrite with a fixed baseline on synthetic fixtures. It runs both queries in disposable PostgreSQL 17 and reports the first counterexample. No production database credentials are needed.

For a **SQL rewrite review**, connect the [stdio MCP server](#connect-via-mcp) to a project suite. Call `inspect_suite` to verify the baseline, then `check_rewrite` with the candidate SQL. A pass establishes agreement on tested inputs only. For **index performance** and write overhead on the bundled taxi workload, use the [benchmark guide](BENCHMARKS.md).

Consider a report that counts each customer's orders. Replacing a `LEFT JOIN` with an `INNER JOIN` passes the sample when every customer has an order. QueryLab can remove one row at a time. Take away the only qualifying order for a customer and the rewritten report silently loses that customer.

| Goal | Start here |
|---|---|
| Check SQL from your project | [Run the example](#quick-start) |
| Let a coding agent verify a rewrite | [Connect via MCP](#connect-via-mcp) |
| Add a regression check to CI | [CLI and TypeScript](#cli-and-typescript) |
| Measure index speed, storage and write overhead on the taxi workload | [Benchmark guide](BENCHMARKS.md) |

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

Registry clients can use [server.json](server.json) under `io.github.fabianmaurer/querylab-mcp`. Supply the absolute path to the suite created above for `--suite`. The equivalent launch command is `npx -y querylab-mcp@0.1.1 mcp --suite /work/shop/querylab-example/suite.json`.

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

> Inspect the QueryLab suite. Check querylab-example/broken.sql, explain which customer disappears and repair the query. Verify the repair and report how many comparisons passed.

| Tool | Input | Result |
|---|---|---|
| `inspect_suite` | `{}` | Baseline SQL, table definitions and case names. For large suites, pass `nextOffset` as `offset` and concatenate the fragments. |
| `check_rewrite` | `{"sql":"SELECT ..."}` | First difference or number of matching comparisons. Always check `valid`, even when the tool call succeeds. |

The operator selects one suite at startup. The tools accept no file paths, database credentials or migrations. Each check starts and removes its own container. The agent can see baseline SQL and case names. Keep real customer data and secrets out of the fixture.

## Bring your own query

Edit [suite.json](examples/orders/suite.json). Define the tables and rows, a parameterized baseline SELECT, and named cases with values in parameter order. Use `values: []` for a query without parameters.

- Choose `ordered` for exact row order and give both queries a deterministic ORDER BY with tie-breakers. Choose `multiset` to ignore ordering and preserve duplicate counts. Both compare column names, PostgreSQL type IDs, nulls and exact text values. Formatting differences such as numeric scale can matter.
- Set `removeOne` to true to try every single-row omission after the original cases. Row numbers start at 1 within each table. These probes are synthetic. They may break application constraints such as foreign keys. Disable them when those states are impossible.
- Use synthetic data only. The agent sees the baseline SQL, schema and case names. Fixture rows and bound parameters are omitted from inspection. `showValues: true` includes a preview of the first differing cell. Even without previews, repeated checks can reveal information through result differences.
- Use lowercase identifiers starting with a letter, up to 48 characters including digits and underscores. Supported types are integer, bigint, numeric, text, boolean, date, timestamp, timestamptz and uuid. Use strings for exact decimals, large integers and timestamps. Supply explicit dates and time zones. PostgreSQL runs in UTC.
- Use one SELECT with explicit columns from `app.table_name`. The subset includes inner and left joins with ON, WHERE, DISTINCT, grouping, HAVING, ORDER BY, LIMIT, simple comparisons, arithmetic, NULL tests, COALESCE, count, sum, min, max, avg, lower, upper, length and abs. Use contiguous parameters starting at `$1`. No general SQL execution, CTEs, subqueries, window functions, SELECT * or arbitrary functions.
- Keep fixtures small. Limits include 1 MiB JSON, eight tables, 32 columns and 1,000 rows per table, three joined relations with a maximum product of 100,000 rows, 32 cases, 16 parameters, 128 total comparisons, 8,192 SQL characters and 10,000 result rows per query. The default result byte limit is 1 MiB.

A match establishes agreement on the tested inputs only. Give the fixture meaningful boundaries, duplicates, empty results and nulls. Performance measurements are available separately for the [taxi workload](BENCHMARKS.md).

## CLI and TypeScript

In CI, install dependencies, pull the pinned image and run the same `querylab check` command as in the quick start. Commit the suite and proposed SQL. The JSON report includes hashes of both inputs.

| Exit code | Meaning |
|---|---|
| 0 | All comparisons matched |
| 1 | A difference was found |
| 2 | Invalid input, unsupported SQL or a runtime error. Check stderr. |

The JavaScript API runs the same check.

~~~js
import { readFileSync } from 'node:fs'
import { checkRewrite } from 'querylab-mcp'

const read = file => readFileSync('querylab-example/' + file, 'utf8')
const result = await checkRewrite(JSON.parse(read('suite.json')), read('rewrite.sql'))
if (!result.valid) {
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

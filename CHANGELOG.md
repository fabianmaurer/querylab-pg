# Changelog

## 0.1.4

- Check rewrites with one level of correlated `EXISTS` or `NOT EXISTS`, including joins inside the subquery. Use `SELECT 1 FROM ... WHERE ...` and distinct aliases across scopes.
- Generate values around key cutoffs and reuse them in related tables to expose pagination and filtering regressions.
- **CI and API change:** When every comparison returns zero rows on both sides with matching columns, `verify` and `check` now exit with code 3. The report has `status: "inconclusive"` and `valid: null`. The one-call verifier also returns `equivalentOnTestedInputs: null`. Require `valid === true` for a pass.

## 0.1.3

- Start `querylab mcp` without a suite. Call `verify_rewrite` with PostgreSQL schema SQL and two SELECTs to compare results in disposable PostgreSQL. Existing suite and lab modes remain available.
- Generate synthetic rows from table definitions and query filters. Inspect the first counterexample, including parameter values and differing results. Agreement covers only the inputs tested.
- Run `querylab verify` from SQL files or save a reusable suite with `querylab generate`. Import supported schema-only dumps, use Prisma or Drizzle from a trusted local project, or supply TypeORM metadata or a read-only PostgreSQL client through TypeScript.

## 0.1.2

- Catch SQL regressions that the sample data misses. QueryLab can generate NULLs, repeated values and values at or near query cutoffs.
- Declare column nullability to enable automatic edits. Existing fixtures with only names and types keep their previous checks. Set `mutations` to `false` to opt out.
- Declare single-column primary keys, unique constraints and foreign keys to reject invalid seed data and skip changes that would violate those constraints.
- See which edit exposed a mismatch and whether the comparison budget limited coverage. The new billing example catches an invoice undercount even when every sample invoice is paid.

## 0.1.1

- Discover the PostgreSQL rewrite checker through a portable MCP server manifest with a required project suite path.
- Use the bundled QueryLab SQL review skill to inspect a baseline, reproduce a counterexample and verify a repair.
- See when to choose fixture checks or taxi benchmarks in MCP tool descriptions. The CLI and existing configurations are unchanged.

## 0.1.0

- Check a proposed SQL rewrite against a project fixture on disposable PostgreSQL 17. Find counterexamples by omitting one input row at a time.
- Run the same check through the CLI, TypeScript API or local stdio MCP server. The starter example demonstrates a missing customer after a join rewrite.
- Compare indexes and supported rewrites on the taxi workload. Review storage, write throughput, read regressions and uncertainty before exporting review-only SQL.

Project checks require Docker, synthetic fixtures and the supported SELECT subset. Performance measurements use the bundled workload.

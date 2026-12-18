# Changelog

## 0.1.0

- Check a proposed SQL rewrite against a project fixture on disposable PostgreSQL 17. Find counterexamples by omitting one input row at a time.
- Run the same check through the CLI, TypeScript API or local stdio MCP server. The starter example demonstrates a missing customer after a join rewrite.
- Compare indexes and supported rewrites on the taxi workload. Review storage, write throughput, read regressions and uncertainty before exporting review-only SQL.

Project checks require Docker, synthetic fixtures and the supported SELECT subset. Performance measurements use the bundled workload.

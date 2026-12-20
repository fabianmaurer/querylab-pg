# QueryLab 0.1.3 on real application bugs

See the [expanded comparison](COMPARISON.md) for the development build and four additional cases. The original cases and results below are frozen.

**Eight of 15 faulty rewrites were detected. Six were rejected before comparison. One passed on empty results.** Of nine equivalent controls, none triggered a false alarm and one matched only on empty results. The release found eight of the nine differences it could execute. That conditional score leaves out the largest obstacle to using the product.

## How to interpret this

I screened [25 upstream fixes](SOURCES.md) and built [15 minimal SQL reproductions](cases.mjs) from Discourse (8), Zulip (3), Immich (2), Mattermost (1) and Synapse (1). The models preserve a changed behavior and simplify schemas, predicates and sometimes application logic. Some bugs followed documented regressions. Others have no established introducing change. This is a deliberately varied diagnostic set, skewed toward Discourse, with no estimate of real-world prevalence. It tests SQL comparison and fixture generation. It cannot establish demand, agent adoption, full application compatibility or a general detection rate.

The independent PostgreSQL 17.12 run first required a concrete difference on hand-written synthetic rows for every pair. It required each available control to match the corrected query on the same rows. The oracle compares ordered output when specified and otherwise preserves duplicate multiplicities. An independent rerun reproduced all of these results.

I ran the published npm package unchanged on Node 24.24.0, using CLI `verify` to exercise the same verification engine as MCP. Each invocation received only DDL, the corrected SELECT as original and one candidate. No witness rows or parameter hints were supplied. Controls cover the nine supported pairs and range from equivalent predicate formulations to alternate counting expressions. Small, simple controls cannot establish a general false-positive rate. No agent runs were involved.

## Results

A check number is the first generated comparison that differed. See [results.json](results.json) for the actual PostgreSQL rows, error messages, coverage, hashes and comparison counts. All six rejections were SQL limitations on the reduced inputs. The simplified schemas do not test production schema coverage.

| Model | Fault | 0.1.3 | Control |
|---|---|---|---|
| stream | Missing non-stream messages | Detected 1 | Agreed |
| groups | Missing empty groups | Detected 1 | Agreed |
| mention | Other user's mention lost | Unsupported correlated EXISTS | — |
| cursor | Skips users without an attribute row | Missed, 7 empty checks | Empty match |
| rooms | Page uses only one of two sort keys | Detected 1 | Agreed |
| checksum | Cursor uses report time instead of asset time | Detected 1 | Agreed |
| albums | Share rows duplicate an owned album | Unsupported correlated EXISTS | — |
| unread | Nullable setting mistaken for missing row | Detected 2 | Agreed |
| voters | Closed-topic voters disappear | Detected 1 | Agreed |
| deleted | Posts from deleted topics included | Detected 1 | Agreed |
| tags | Tag fan-out crowds out a topic | Unsupported correlated EXISTS | — |
| threads | Non-members sorted as unread | Unsupported CASE | — |
| visitors | Repeated hits counted as unique visitors | Unsupported tuple in COUNT DISTINCT | — |
| ballots | Alphabetical order replaces vote order | Unsupported window function | — |
| reviews | Counts all posts instead of the current page | Detected 3 | Agreed |

The independent witness establishes a valid difference even if QueryLab finds another one. Generated data respects modeled constraints only. For example, a generated non-stream target can be negative, and the review model permits page zero. The application-specific validity of every generated row is not guaranteed.

## Ranked experiments

1. **Handle empty comparisons and key cutoffs first.** [Mattermost's cursor fix](SOURCES.md) is the only supported miss. The generated user IDs were b through g and the cursor was m. The existing explanation warned about empty results but the structured equivalence field was true. In a separate saved suite, moving g to z in both related tables let the existing omission probe expose the bug on check seven. Try representative values around text key cutoffs with matching foreign keys. Expose a machine-readable inconclusive signal when all checks remain empty. Acceptance should include a second, unseen cursor case and nonempty agreement for both controls.
2. **Test a limited correlated EXISTS implementation next.** Three rejections across three projects. In [separate diagnostics](diagnostics.json), I generated ordinary rows using a neutral count query and executed the rejected SQL directly in PostgreSQL. Albums and tags differed immediately. Mentions returned nothing on both sides and needs two different users on the same message. Require correct scope handling, all three detections, equivalent controls and retention of existing SQL restrictions. This is the best observed opportunity for increasing coverage.
3. **Defer broad expression support.** Each remaining construct occurred once. Neutral rows exposed the visitor difference, though generated IP/user pairs can violate the application's identity convention. Threads and ballots matched. Collect another independent example of each before investing. For threads, try missing memberships. For ballots, vary the relative order of names and dates.

These post-hoc diagnostics never count as 0.1.3 detections. The neutral tests omit query-specific generation and mutations. They cannot predict how a future parser will perform. Keep this set frozen for regression testing and reserve fresh cases from other projects for evaluating future improvements.

## Reproduce from the repository root

Use a private working directory, local Linux Docker and Node 24. The npm lockfile in the isolated consumer records the resolved dependencies. The runner checks the published tarball integrity and CLI version. Future installs can resolve different transitive dependencies.

~~~sh
npm install --prefix .querylab/research013/consumer --save-exact --ignore-scripts --no-audit --no-fund querylab-mcp@0.1.3
docker pull postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67
node eval/real-world/run.mjs
~~~

The first output line is a unique directory. It contains results.json and raw per-case reports. Run `node eval/real-world/diagnose.mjs PATH_TO_RUN_DIRECTORY` for the separate probes. Use `node eval/real-world/run.mjs .querylab/research013/consumer --oracle-only` for just the independent witnesses. Run only trusted models because the oracle executes their SQL inside a disposable, network-isolated database. Neither runner publishes anything or changes QueryLab.

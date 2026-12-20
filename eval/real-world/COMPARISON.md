# Expanded comparison on PostgreSQL 17.12

20 December 2026 · [Published 0.1.3](expanded-0.1.3.json) vs [local development](expanded-local.json). Both builds identify as 0.1.3 until release. Use the build field to distinguish them. Both ran on Node 24.24.0 with the same case digest and identical PostgreSQL oracle results.

| Faulty pairs | Published detected | Local detected | What changed |
|---|---:|---:|---|
| [Original 15](SOURCES.md) | 8/15 | 12/15 | Cursor miss and three rejected EXISTS pairs now detected |
| Two additional upstream fixes | 0/2 | 2/2 | Both NOT EXISTS pairs previously rejected |
| Two synthetic boundary cases | 0/2 | 2/2 | Two previously empty matches now return differences |
| Total | 8/19 | 16/19 | Unsupported fell from eight to three. Misses fell from three to zero. |

Of 16 equivalent controls, the release rejected five, matched three on empty results and matched eight with data. The local build matched all 16 with at least one nonempty comparison each. No false alarms were observed. CASE, tuple DISTINCT and window-function scenarios remain unsupported. The benchmark has no all-empty local outcomes. Separate CLI and MCP end-to-end checks cover the inconclusive result and exit code 3.

## Additional inputs

[Extended models](extended.mjs) keep all original faulty pairs intact. They add controls for mentions, albums and tags plus these four pairs and their controls.

- **queue** adapts [Discourse's review queue fix](https://github.com/discourse/discourse/commit/01cdbcf4132fa6a3f6762a5ab69dae7a4f2337f4). A deleted post pending review must stay out of an upload cleanup selection. Simplified to a boolean deletion marker and one pending status.
- **hierarchy** adapts [Immich's tag cleanup fix](https://github.com/immich-app/immich/commit/9d639607c79f2179271550f7e2bfb9d1312c07aa). A parent with assets on a descendant must be preserved. Only the read-only selection of affected IDs is modeled. The closure paths include self links.
- **sequence** tests an integer cursor at 100000 with an erroneous inclusive boundary.
- **reverse** tests a descending varchar cursor at AZ-100 with an erroneous inclusive boundary.

## Limits

These are targeted regression scenarios chosen before implementation, visible during development. They are not a blind test or an estimate of adoption. The CLI exercises the verification engine without agents. The independent PostgreSQL check uses synthetic witness rows that the verifier does not see. Detection counts measure semantic differences under the reduced DDL. For instance, generated album shares can repeat an album/viewer pair that the real application may forbid. The separate witness for that case uses distinct viewers. Generated examples still need a business-rule review.

## Replay

Follow the [baseline setup](README.md#reproduce-from-the-repository-root) to install the isolated 0.1.3 consumer and pull the image. Then run from the repository root with Docker running.

~~~sh
npm ci
npm run build
node eval/real-world/run.mjs --expanded
node eval/real-world/run.mjs --expanded --local
~~~

Each invocation prints a new directory containing results.json and raw per-case CLI output. Compare the casesSha256 and oracle fields before comparing scores. Local runs use dist/cli.js. Published runs use the isolated npm installation.

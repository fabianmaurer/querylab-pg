# QueryLab and Postgres MCP Pro · 15 December 2026

All nine sessions submitted. The judge replayed seven distinct measurements exactly. No arm solved the sole primary optimization task. This small comparison cannot establish a winner.

| Task | Standard tools | QueryLab MCP | Postgres MCP Pro available |
|---|---|---|---|
| T2 routes, primary | Inconclusive · 611 s | Inconclusive · 880 s | Kept baseline · 881 s |
| T4 mixed, exploratory | Inconclusive · 820 s | Passed · 893 s | Passed · 863 s |
| T8 correctness control | Passed · 92 s | Passed · 66 s | Passed · 256 s |

The Pro agent used only the shared shell on T4 and T8. Its three Pro calls were all to `explain_query` on T2. QueryLab agents used MCP on every task. T8 used `validate_candidate` twice. Standard tools kept the original SQL and both MCP arms repaired the date boundary. Both repairs were slower than the original in grading. T8 scored correctness alone.

## Independent performance measurements

Each row shows the estimate and 95% bootstrap interval over six paired trials. Confirmation requires a read speedup lower bound above 1.05× and a write throughput lower bound of at least 0.90 relative to baseline, alongside correctness, storage and protected reads.

| Task and arm | Index columns in order | Read speedup | Write throughput ratio |
|---|---|---|---|
| T2 standard | pu, pickup | 23.775 [22.173, 25.608] | 0.9205 [0.8899, 0.9532] |
| T2 QueryLab | pickup, pu | 4.482 [4.425, 4.537] | 0.9050 [0.8599, 0.9449] |
| T4 standard | pu | 2.236 [2.224, 2.248] | 0.9197 [0.8823, 0.9622] |
| T4 QueryLab and Pro | pay | 1.153 [1.148, 1.158] | 1.0124 [0.9745, 1.0468] |

All three inconclusive changes missed the write lower bound despite point estimates above 0.90. The T2 Pro agent kept the baseline after conflicting write estimates, earning no optimization credit and triggering no performance trial. The judge reused one T4 measurement for identical normalized indexes. This is one observation of the pay index.

## Separate operator check

Before the agents ran, Pro's DTA advisor recommended a single-column pu index for the public R2_132W example in 158 ms. Estimated planner cost fell from 79,860 to 33,122. A separate one-pair physical check measured mean latency falling from 161.5 to 66.2 ms across four samples per side. The tool displayed 4.8 kB for the recommendation while the physical index occupied 19.66 MiB. Verify size independently before using this estimate for storage decisions. A separate hypothetical plan for (pu, pickup) cost 30,884. Planner costs are estimates and the one-pair check is exploratory.

## Protocol and usage

Frozen scorer `f043543`, Codex CLI 0.177.4, GPT-6.2 Sol medium, 900 seconds per session after preload. Each agent had the same isolated shell. Order was T8 A/C/D, T2 C/D/A, T4 D/A/C. A used standard tools, C added QueryLab and D added [Postgres MCP Pro 0.3.0](https://github.com/crystaldba/postgres-mcp/tree/03c9b31684c178dff0a4139811626411083cebf6) via restricted stdio. The Pro image download failed so the operator installed pinned upstream source locally. All arms used PostgreSQL 17.12 with HypoPG 1.4.5 and pg_stat_statements, two CPUs and 3 GiB per database container. The preliminary six-pair unchanged control passed.

The operator interrupted T4 A for budget reasons before submission. A fresh T4 A and T4 C ran later with the original CLI installed locally after a desktop update. The frozen configuration matched. Session times are single observations and host conditions may have changed across the pause.

| Completed sessions | Uncached input | Cached input | Output |
|---|---:|---:|---:|
| First seven | 246,632 | 9,570,998 | 119,600 |
| Last two | 98,575 | 5,698,038 | 51,649 |
| Total | 345,207 | 15,269,036 | 171,249 |

Telemetry excludes the abandoned attempt and operator conversation. These counts do not measure subscription charges. The original protocol enforced time only. For future campaigns, introduce per-session and campaign token limits before launching agents and freeze the same limits across arms.

Local evidence is in `campaign-postgres-pro/report.json`, `grades/` and `operator/` under that campaign, plus `.querylab/pro-preflight.json`. Replay the passing T4 measurement offline with `node dist/cli.js compare --experiment ef6fc8d8488b0bf4c71c84e316984054`. The operator scout is `82c3de814768851355dac400d6da3473`.

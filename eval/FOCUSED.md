# Four budgeted agent sessions · 15 December 2026

Standard tools earned the only confirmed optimization. QueryLab agents used the new workflow, with fewer status checks than in the [previous campaign](POSTGRES-MCP-PRO.md). One run per task and interface cannot establish a general advantage.

## Independent results

The judge measured each submitted change on six fresh pairs. Brackets give descriptive 95% paired bootstrap intervals. A qualifying change needed a speedup lower bound above 1.05 and a write throughput lower bound of at least 0.90, plus correctness, storage and protected reads.

| Task | Tools | Index | Read speedup | Write throughput ratio | Grade |
|---|---|---|---|---|---|
| T2 routes | Standard | pu | 9.271 [9.001, 9.510] | 0.958 [0.911, 1.003] | Pass |
| T2 routes | QueryLab MCP | pu, pickup | 17.345 [16.122, 18.661] | 0.901 [0.869, 0.941] | Inconclusive |
| T4 mixed | QueryLab MCP | Kept baseline | — | — | No optimization credit |
| T4 mixed | Standard | pu | 2.266 [2.223, 2.312] | 0.975 [0.877, 1.069] | Inconclusive |

T2 was the sole primary task. T4 remained exploratory. Both inconclusive submissions cleared the write floor on point estimates but missed on the lower bound. No held-out measurement was triggered by keeping the baseline. All three measured changes replayed exactly.

## What the agents did

**T2.** The standard agent chose the smaller 19.66 MiB index. The QueryLab agent went straight to confirmation of an 87.80 MiB composite. Its last observed status was pair five and a comparison attempt returned LAB_BUSY. The public trial was interrupted in pair six when the agent finished. The agent disclosed the missing confirmation and submitted the faster read candidate. The separate judge completed all six pairs.

**T4.** QueryLab ran four two-pair screens with one job check each. Both write ratios fell below the floor for each of the pickup-zone, three-column pickup and dropoff indexes. For the pickup-zone index the screen estimated 0.863 versus the judge's 0.975 on the standard agent's submission. The screen flagged uncertainty worth investigating, but overstated the measured slowdown. The judge could not confirm compliance or establish a regression.

The payment index achieved 1.023× reads (0.979 and 1.070) and a 0.986 write ratio. The agent declined to recommend it and recognized the export as unconfirmed. This index passed in the prior campaign. Its current held-out outcome is unknown. Short read windows can leave a promising smaller gain unresolved.

## Usage

| Session | Seconds | Calls | Job checks | Uncached input | Cached input | Output | Total tokens |
|---|---:|---:|---:|---:|---:|---:|---:|
| T2 standard | 416.1 | 23 | 0 | 26,820 | 686,551 | 16,287 | 729,658 |
| T2 MCP | 448.5 | 19 | 3 | 22,495 | 946,803 | 9,309 | 978,607 |
| T4 MCP | 443.8 | 25 | 4 | 27,020 | 1,035,355 | 9,809 | 1,072,184 |
| T4 standard | 399.6 | 20 | 0 | 27,610 | 692,514 | 15,661 | 735,785 |
| Total | 1,708.0 | 87 | 7 | 103,945 | 3,361,223 | 51,066 | 3,516,234 |

The same four task and interface combinations previously used 10,257,923 tokens and 297 calls. Total tokens declined 65.7%. QueryLab job checks fell from 101 to seven. The shorter time limit, shared guidance to aim for 20 calls and batch commands, different choices and tool changes all affect these figures. The trace records tool names and argument hashes, so it cannot establish which optional flags agents selected.

Within this run MCP used 2,050,791 tokens versus 1,465,443 for standard tools. MCP used 40% more total tokens, mostly cached context, and 40% fewer output tokens. Telemetry does not measure subscription charges.

## Frozen protocol

Local commit `da3ee47`, runner option `--focused`, Codex CLI 0.177.4, GPT-6.2 Sol medium, same matched PostgreSQL image and warmed neutral workspace as the prior comparison. Four ephemeral subscription sessions ran sequentially in table order. Each had 480 seconds after preload, 1,600,000 tokens including cache hits and a shared campaign allowance of 6,400,000. Usage was checked after each turn. No retries, budget overruns or pending grades. This focused run does not qualify as the nine-session smoke prerequisite.

Local evidence is under `campaign-screen-focused/` with freeze digest `9d1986854654e78abf0ccb0b591601e9ed8a02ecc7d817245e34829cd1baffbe`. The public T4 screening experiment is `c2d544c4897a2bda436293c9cc842247`. Replay offline with `node dist/cli.js compare --compact --experiment ID`.

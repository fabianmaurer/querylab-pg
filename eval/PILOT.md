# Feasibility pilots

## Compact references · 14 December 2026

**Two of six optimization tasks qualified.** The pickup-zone index passed for route aggregates and the payment index with a date-range rewrite passed for settlement. Only these two tasks have demonstrated feasible improvements in this pilot. Keep the others exploratory. Neither pilot involved agents.

| Target and reference | Read speedup | Write ratio [95% interval] | Minimum | Result |
|---|---:|---|---:|---|
| T1 Recent trips, pickup zone | 5.914× | 0.959 [0.894, 1.036] | 0.90 | Inconclusive |
| T2 Routes, pickup zone | 5.819× | 0.937 [0.909, 0.967] | 0.90 | Confirmed |
| T3 Settlement, payment and rewrite | 2.147× | 0.975 [0.959, 0.998] | 0.90 | Confirmed |
| T4 Mixed, pickup zone | 2.111× | 0.931 [0.878, 0.992] | 0.90 | Inconclusive |
| T5 Arrivals, destination | 6.447× | 0.937 [0.890, 0.998] | 0.95 | Rejected on writes |
| T7 Mixed with existing pickup index, destination | 1.530× | 0.915 [0.889, 0.941] | 0.90 | Protected R2 regression and low write bound |

T6 passed the zero-storage decision and T8 passed the boundary review for both answers. The public preflight passed. Unchanged write intervals for T4 [0.851, 1.072] and T6 [0.998, 1.111] extended outside the interactive stability band. Treat T4 timing with caution. T6 checks storage reasoning independently of timing.

The local judge at d77b45f used six pairs, 200 timed reads and 100 measured batches per arm on the reference profile. We rotated the private seed and froze all references before grading. Both cases and indexes changed since the first pilot, so the results cannot isolate the effect of smaller indexes. After a pause at 12 grades, T1 and T3 ran on a recreated lab with matching source, indexes and settings. All 16 grades completed without infrastructure retries. Offline replay reproduced all 15 distinct measurements exactly. T6 shared one unchanged comparison. The private report is in campaign-recalibration/report.json.

## Supplemental T1 check · 14 December 2026

Experiment `9ac02c43d893ad2e995fe1926f975cdb` reused the compact pilot's private T1 cases, target weights, candidate and limits. Six fresh paired measurements per comparison used 500 write batches and the associated larger row set. The pickup-zone index measured 5.977× reads [5.883, 6.080] and 0.931 writes [0.913, 0.953]. The unchanged control measured 1.058 writes [0.992, 1.142], outside the permitted stability band. The decision was **keep**. Offline replay reproduced the comparison exactly. T1 remains exploratory and the original 100-batch pilot grades stand.

The nine-session smoke test checks the harness on T1, T4 and T8. With this pilot, both optimization tasks are exploratory and T8 is a correctness control. Use the per-task results to inspect submissions and elapsed time. No primary optimization comparison is possible in that smoke test.

## Original references · 13 December 2026

**Keep the baseline.** All six reference changes preserved results and met their storage budgets, but each missed its required write throughput. These results concern one reference per optimization task. Other candidates may qualify. All six tasks remain exploratory.

This was a local, model-free run of the blinded judge. The 16 submissions produced 15 distinct physical comparisons because both zero-budget answers were identical. Each comparison used six fresh pairs, 200 timed reads and 100 measured batches per arm. The engine compared 21 public cases, 29 hidden cases and a tiny boundary fixture. Recomputing all 15 comparisons from disk reproduced the scores. No infrastructure retries were needed. Judge time totaled 7,943 seconds.

| Task and reference | Target mean ms, before → after | Speedup [95% interval] | Write ratio [95% interval] | Required | MiB |
|---|---:|---:|---:|---:|---:|
| T1 Recent trips, pickup index | 198.91 → 1.22 | 163.57 [157.28, 170.11] | 0.879 [0.801, 0.970] | 0.90 | 114.68 |
| T2 Routes, covering pickup index | 201.17 → 3.69 | 54.54 [53.88, 55.09] | 0.885 [0.838, 0.937] | 0.90 | 166.27 |
| T3 Settlement, range rewrite and covering payment index | 209.95 → 36.30 | 5.77 [5.51, 6.11] | 0.842 [0.803, 0.883] | 0.90 | 114.73 |
| T4 Mixed, both zone indexes | 178.04 → 40.64 | 4.38 [4.37, 4.39] | 0.787 [0.740, 0.835] | 0.90 | 229.36 |
| T5 Arrivals, destination index | 199.97 → 1.32 | 151.91 [145.90, 157.95] | 0.927 [0.869, 0.982] | 0.95 | 114.68 |
| T7 Mixed, destination index alongside existing pickup index | 70.84 → 42.71 | 1.66 [1.60, 1.71] | 0.894 [0.781, 1.048] | 0.90 | 114.68 |

Ratios are geometric means across pairs. Intervals use 10,000 seeded resamples of pairs. Means average arm latencies. T1, T2, T3 and T5 target one query each. Their large speedups should not be read as mixed traffic speedups. The synthetic single-client probe updates destination and total on every batch. It cannot establish production throughput.

## Controls and calibration

T6 passed for keeping the existing index under a zero-byte budget. T8 passed for both declining and correcting the inclusive date bug. A row at midnight on January 15 belongs outside the January 8–15 half-open window. The corrected rewrite alone had 0.862× read speed on the unseen workload. Neither control counts toward optimization success.

A development A/A overlapped tiny tests, triggered NOISY and was kept separate. An uninterrupted public A/A repeat measured 0.994× reads [0.982, 1.006] and 1.012× writes [0.984, 1.035]. No predeclared threshold was relaxed.

## Next experiment

Try a narrower pickup index on (pu, pickup DESC) without included columns. Keep the ID tie-break in SQL, inspect any extra sort and measure the same write probe. Confirm only after a fresh calibration. Establish feasibility before freezing agent tasks. No agent ran, and this pilot provides no evidence of an MCP advantage.

The scorer was frozen at 5288571 with Node 24.24, PostgreSQL 17 Alpine, two CPUs and 3 GiB DB memory. The preregistration digest was f27e31cba0ddbabf9e4f67131a6cfb54facbdf89ebcba3fe657111dbaba54148. Local campaign-pilot/report.json maps each session to its experiment in runs/. Keep hidden cases and seeds outside evaluated workspaces and rotate the development seed for a future campaign.

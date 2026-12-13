# Feasibility pilot · 13 December 2026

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

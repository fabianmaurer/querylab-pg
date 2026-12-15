# Screening write throughput · 15 December 2026

Use `screen` for a promising index when a short write probe could change the choice. Two fresh pairs reverse the order of the baseline and candidate. Each arm has 60 measured reads and the experiment's confirmation write length (100 batches by default). Keep every observation, including slow commits. The compact view shows both ratios and their geometric mean. Use the full report for the individual AB and BA orders.

A split at the write floor is inconclusive unless another constraint rejects the candidate. A screen cannot qualify a change or an unchanged calibration. The confirmation still needs six fresh pairs. The private judge and original scout schedule are unchanged.

## Historical replay

Across 34 saved six-pair TLC confirmations, we compared three early estimates against the geometric mean of pairs 3–6. Errors are absolute differences in baseline throughput percentage points. An early miss falls below 90% when the later mean clears it. An early pass does the reverse.

| Early window | Median error | Mean error | Early misses | Early passes |
|---|---:|---:|---:|---:|
| First 20 measured batches in pair 1 | 5.00 | 6.81 | 9 | 2 |
| All 100 in pair 1 | 6.40 | 6.76 | 7 | 1 |
| All 100 in both pairs | 3.62 | 4.59 | 5 | 1 |

These are retrospective windows from the same runs, including controls and repeated changes. They share the longer confirmation read workload. The last four pairs are a noisy reference. These counts do not estimate the probability of passing the full judge. We used the replay to choose the screen design.

Run `npm run build` then `node scripts/screen-replay.mjs 1797349571824` with the local evidence. The cutoff excludes the later live confirmation. Omit it for all available version 3 TLC confirmations with 100 measured batches.

## Fresh PostgreSQL check

The full-fixture test used 2,964,606 trips and the index from `examples/candidate.json` on pickup zone, descending timestamp and descending ID. Both experiments used seed 42, reference resources and the balanced floor. The official MCP client ran the screen, and the CLI replayed its evidence. A separate local experiment measured the same change on six new pairs.

| Mode | Wall time | Read speedup | Write throughput relative to baseline |
|---|---:|---:|---:|
| Scout | 37 s | 2.074× | 99.46% |
| Screen | 74 s | 2.030× | 87.78% (89.42% and 86.17%) |
| Confirm | 450 s | 2.030× | 86.00% [83.43%, 89.25%] |

Here the screen caught a write regression missed by the scout. This single check followed the scout and screen, so it cannot establish a general accuracy gain or agent benefit. It did not include full unchanged calibration and generated no deployment recommendation.

Replay locally with `node dist/cli.js compare --compact --experiment 993dd7bd76c6cf65f68fcd7859b36cd3` and `node dist/cli.js compare --compact --experiment 030109f762ebe3e387177cec9484d11a`.

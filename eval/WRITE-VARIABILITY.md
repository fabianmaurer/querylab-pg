# Write variability in the first TLC pilot

Replaying the 15 unique pilot trials from their raw records reproduced the decisions. Each row below summarizes six fresh pairs, with 100 measured batches of 100 inserts and 100 updates per arm. The entries are candidate minus baseline in milliseconds per batch. A positive value means the candidate took longer. Overhead includes BEGIN, COMMIT and client work outside the statements. The original trace did not separate those components.

| Reference | Insert | Update | Overhead | Total | Write ratio AB | Write ratio BA |
|---|---:|---:|---:|---:|---:|---:|
| T1 pickup | +0.289 | +0.488 | +0.015 | +0.792 | 0.889 | 0.868 |
| T2 covering pickup | +0.284 | +0.425 | +0.048 | +0.756 | 0.926 | 0.846 |
| T3 payment and settlement | +0.353 | +0.584 | +0.345 | +1.281 | 0.871 | 0.814 |
| T4 both zone and time indexes | +0.565 | +0.936 | +0.099 | +1.600 | 0.776 | 0.798 |
| T5 destination | +0.247 | +0.293 | −0.067 | +0.473 | 0.904 | 0.950 |
| T7 destination on indexed baseline | +0.307 | +0.455 | +0.001 | +0.763 | 0.807 | 0.991 |

AB ran the baseline first. BA ran the candidate first. Each order has only three observations. Ratios are geometric means. Latencies are arithmetic means rounded independently.

Updates accounted for the largest increase for all six references. This happened even on T1 where the updated columns, destination and total, are outside the index. The original trials cannot establish how often PostgreSQL could keep updates on the same heap page or reuse index entries. Inserts also cost more in every case. The results do not isolate updating an indexed column as the sole cause.

Host variation matters. T7's unchanged control ranged from 0.661× to 1.286× throughput across pairs. The uninterrupted public calibration was much steadier at 0.956× to 1.047×. Keep raw samples and intervals, especially for borderline cases. New measurements record transaction phases and table counters. A separate total-only diagnostic tests sensitivity without relaxing the acceptance workload.

For local replay, get the experiment ID from `campaign-pilot/report.json` under each row's trial measurement and run `node dist/cli.js compare --experiment ID`. The new write breakdown is in `runs/ID/writes.json`.

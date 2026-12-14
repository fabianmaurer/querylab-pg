# Reference write study · 14 December 2026

The longer window brought both unchanged controls close to parity. The pickup-zone index still cost write throughput. Its lower interval bound reached the balanced floor only in the warmed 500-batch window, by just 0.001. Keep the prior reference decision. This diagnostic omits the full scored read workload and cannot approve an index.

| Treatment | First 100 | All 500 | Last 100 |
|---|---|---|---|
| Unchanged, no read warm-up | 1.082 [1.003, 1.161] | 1.002 [0.976, 1.029] | 1.001 [0.930, 1.061] |
| Unchanged, warmed | 0.990 [0.946, 1.026] | 0.998 [0.972, 1.025] | 1.009 [0.943, 1.080] |
| Index, no read warm-up | 0.887 [0.823, 0.935] | 0.896 [0.857, 0.922] | 0.899 [0.869, 0.929] |
| Index, warmed | 0.909 [0.854, 0.954] | 0.946 [0.901, 0.997] | 0.938 [0.912, 0.965] |

Each cell gives the geometric mean of six paired throughput ratios (B/A) and a descriptive 95% bootstrap interval. Each pair uses fresh clones. A always has the original indexes. B either matches A or adds the pickup-zone index on pu. The three windows share transactions. The first 100 use the longer probe's update keys, which differ from the standard 100-batch schedule.

## Where time went

Mean client milliseconds across all 500 measured transactions per clone, averaged over six pairs.

| Read warm-up | Arm | BEGIN | INSERT | UPDATE | COMMIT | Batch | WAL MB | Buffer hits | Blocks read |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| None | A | 0.534 | 0.988 | 1.039 | 2.789 | 5.350 | 19.38 | 399719 | 1225 |
| None | B with index | 0.573 | 1.199 | 1.327 | 2.881 | 5.981 | 25.30 | 664149 | 1393 |
| 20 reads | A | 0.584 | 1.066 | 1.110 | 2.877 | 5.636 | 19.38 | 399970 | 1220 |
| 20 reads | B with index | 0.571 | 1.194 | 1.323 | 2.863 | 5.952 | 25.30 | 663928 | 1491 |

COMMIT accounts for roughly half the transaction. Most extra time with the index appeared in INSERT and UPDATE. WAL grew about 31%, while HOT updates stayed near 13,100 per clone. The warmed baseline was slower than the unwarmed baseline. The data cannot isolate a cache effect from run order, host scheduling or storage variability. Buffer reads can hit the OS cache. WAL is cluster-wide. All counters include five warm-up transactions.

## Reproduce

With the TLC fixture prepared, run `npm run study:writes`. Reference resources are two CPUs and 3 GiB. Seed 42 alternates AB/BA and rotates treatment order. The script runs 48 clones serially without flushing host caches. Each clone copies the first 50,500 sorted IDs and updates the next 50,500 in disjoint groups of 100 each. One client commits synchronously. Local evidence lives under `runs/writes-77dddf67bdfd17106e2d0d40692adad1` in protocol.json, trials.ndjson, individual traces and summary.json.

## Scored reference replication

On 14 December 2026, experiment `71d29220ad8736fccb74d82e37bde3ec` confirmed the pickup-zone index under the balanced budget. We fixed the candidate, six control pairs, twelve extended pairs and 500 batches per arm before measurement. All 36 arms completed 50,500 inserts and 50,500 updates including warm-up. The unchanged control measured 1.003× reads and 1.036 writes [1.005, 1.078], inside the 0.90–1.10 write stability band.

| Reference run | Read speedup | Write throughput ratio | Balanced decision |
|---|---|---|---|
| Original 100 batches | 1.747× | 0.849 [0.801, 0.893] | Keep baseline |
| New 500 batches | 1.741× [1.736, 1.748] | 0.928 [0.905, 0.950] | Confirm index |

The index added 19.66 MiB. The lower write bound cleared 90% by 0.47 percentage points. Two of twelve pairs fell below 90%. The intervals are descriptive. The control favored B slightly, and this single-client run gives limited assurance for a production write budget.

Both experiments used the same host, image, two CPUs, 3 GiB, mixed workload, seed 42, read schedules, candidate specs and limits. The longer probe uses 101,000 IDs instead of 21,000 and changes the update range. Timing and rows both varied between runs. Keep 100 as the default for comparability.

Replay in the original workspace with `node dist/cli.js compare --experiment 71d29220ad8736fccb74d82e37bde3ec`. Offline replay reproduced comparison.json byte for byte. The local proposal for `4bf9b027c8c94e1aea6457f0498d05ab` includes forward and rollback SQL for review only.

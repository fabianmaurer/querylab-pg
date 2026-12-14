# Pickup-zone index follow-up · 14 December 2026

**Review one ordinary B-tree on bench.trips(pu).** Keep the original queries, including the ID tie-break. PostgreSQL 17.12 measured a 1.725× mixed read speedup with 19.66 MiB of added index space. The 12-pair write ratio was 0.933 [0.906, 0.964]. The lower bound narrowly cleared the unchanged 0.90 requirement.

These are warm-cache, single-host measurements using the public January TLC workload, seed 42, one CPU and 768 MiB of container memory. They do not establish held-out task feasibility, performance on other machines or an agent advantage. See [the earlier reference pilot](PILOT.md) for a separate experiment under different resource limits.

## What changed

The six-pair unchanged control in the first experiment measured 0.992× reads and 1.003× writes. Single-pair scouts then produced the following results.

| Candidate | Read speedup | Write ratio |
|---|---:|---:|
| Pickup zone | 1.757 | 0.897 |
| Pickup zone and time | 2.014 | 0.721 |
| Pickup and destination zone indexes | 2.053 | 0.831 |
| Range rewrite | 1.007 | 1.074 |
| Lower-bound rewrite | 0.984 | 0.886 |
| Pickup zone and range rewrite | 1.723 | 1.044 |

Only the combination cleared scouting and exceeded 1.05×. On six fresh pairs it achieved 1.725× reads, but writes were 0.919 [0.877, 0.961]. The engine kept the baseline.

To isolate the index, a second experiment specified a fresh six-pair calibration and twelve pairs for pickup zone alone before measuring. No thresholds changed. Read speedup was 1.725 [1.722, 1.729]. All tested digests matched, including edge cases. No protected query breached both regression thresholds.

| Mean client latency | Unchanged ms | With index ms |
|---|---:|---:|
| Mixed | 198.86 | 115.29 |
| Recent trips | 184.47 | 43.83 |
| Recent trips, busy zone 132, month | 213.52 | 92.59 |
| Recent trips, quiet zone 245, month | 195.24 | 1.80 |
| Route aggregation | 188.59 | 27.50 |
| Settlement | 345.48 | 340.62 |
| Arrivals | 182.27 | 174.50 |
| Primary key | 1.44 | 1.49 |

## Why the write result needs caution

Three of twelve individual pairs fell below 90%. The rule applies to the paired aggregate and its lower bound. The unchanged calibration itself measured 1.055× writes [1.021, 1.088]. This drift is larger than the clearance over the write floor. Replicate on a quiet reference host before deploying. There was no adjustment for the control or for candidate selection.

The index added 0.100 ms per insert statement and 0.302 ms per update statement on average. Both arms had 2,725 HOT updates and 7,775 updates moving to a new heap page out of 10,500 including warm-ups. Cluster WAL increased from about 4.03 to 5.35 MB per arm.

Separately, with both zone indexes, updating destination and total eliminated HOT updates. Updating only total restored 2,725 HOT updates and reduced WAL from 7.30 to 6.62 MB. Throughput relative to each matching baseline was 0.856 and 0.843 respectively. Two passes without the preceding read workload provide no clear evidence of a throughput recovery. This diagnostic never entered scoring. See [write variability](WRITE-VARIABILITY.md).

## Replay

Run these commands from the original workspace. Local raw records remain outside Git and npm.

~~~sh
node dist/cli.js compare --experiment 2dedcde000fa1d4fbeeef95b9096a0c8
node dist/cli.js compare --experiment 2023787edc5d881f713d0118f2e8d1ea
node dist/cli.js export --experiment 2023787edc5d881f713d0118f2e8d1ea --candidate 949f2b7b964dfc52710cd7781a22eb70
~~~

For a fresh replication, create a background TLC lab and a mixed experiment with seed 42. Run examples/empty.json in confirm mode followed by examples/pickup-zone.json in extended mode. The proposal requires operational review of locks, deployment and rollback.

# Pickup-zone index follow-up · 14 December 2026

**Keep the baseline.** The pickup-zone index passed in the background profile, but its write throughput failed the full-resource replication. The earlier review SQL remains a record of that first experiment.

## Full-resource replication

| Profile | Mixed mean ms, before → after | Read speedup [95% interval] | Write ratio [95% interval] | Decision |
|---|---:|---:|---:|---|
| Background, 1 CPU and 768 MiB | 198.86 → 115.29 | 1.725 [1.722, 1.729] | 0.933 [0.906, 0.964] | Confirmed |
| Reference, 2 CPUs and 3 GiB | 212.82 → 121.82 | 1.747 [1.725, 1.774] | 0.849 [0.801, 0.893] | Rejected |

Each run used a fresh six-pair unchanged control and 12 paired comparisons of the same B-tree on bench.trips(pu). The pinned PostgreSQL 17.12 image, Node 24.24, source, public cases, baseline indexes, settings, seed 42, expanded schedules and limits matched. Both runs passed correctness and protected-read checks. Each index used 20,611,072 bytes. Statistics fingerprints differed after fresh analysis. All 384 corresponding diagnostic plans in the extended runs matched on node tree, index names and scan directions.

Nine of twelve reference pairs missed the 0.90 write minimum. Both run orders showed the slowdown (AB 0.861, BA 0.838). Mean batch time increased from 5.431 to 6.421 ms, including 0.236 ms more for inserts, 0.467 ms for updates and 0.288 ms for transaction overhead. The reference unchanged control had a write ratio of 1.082 [0.963, 1.192], spanning individual pairs from 0.849 to 1.283. The engine did not flag the control as noisy. The variation warrants caution about the magnitude and cause of the difference between runs. The decision uses the unadjusted paired results.

Replay the reference run with `node dist/cli.js compare --experiment faab4a36fae038b114ff0099ba42ddb0`. The two profiles are scored separately. No migration was exported for the reference run.

## Original background experiment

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

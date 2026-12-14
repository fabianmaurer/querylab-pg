// Operator diagnostic only. Never feed these write-only trials into ranking.
import { createLab, stopLab } from "../dist/index.js";
import {
  id,
  load,
  save,
  hash,
  render,
  candidateSchema,
  check,
} from "../dist/core.js";
import { using, clone, verifyLimits } from "../dist/postgres.js";
import { ready, locked } from "../dist/jobs.js";
import { writeProbe } from "../dist/measure.js";
import { query } from "../dist/checks.js";
import { schedule, interval, mean } from "../dist/stats.js";
import { writeProfile } from "../dist/writes.js";
import { appendFileSync } from "node:fs";

const lab = "writes-" + id(),
  dir = "runs/" + lab;
const seed = 42,
  pairs = 6,
  batches = 500;
const index = candidateSchema.parse(load("examples/pickup-zone.json"))
  .indexes[0];
const treatments = [
  "control-fresh",
  "index-warm",
  "index-fresh",
  "control-warm",
];
let stopped = false;
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, () => (stopped = true));
const guard = () => check(!stopped, "CANCELLED");
async function study() {
  const l = ready(lab);
  verifyLimits(l);
  const keys = await using(l, "base", async (c) =>
    (
      await c.query("SELECT id FROM bench.trips ORDER BY id LIMIT 101000")
    ).rows.map((r) => r.id),
  );
  check(keys.length === 101000);
  const plans = schedule(seed, "confirm");
  const orders = plans.map((p, i) => ({
    order: p.order,
    reads: p.reads.filter((r) => !r.block),
    sequence: [...treatments.slice(i % 4), ...treatments.slice(0, i % 4)],
  }));
  save(dir + "/protocol.json", {
    lab,
    scored: false,
    seed,
    pairs,
    batches,
    orders,
    keys: hash(keys),
    index,
    meta: l.meta,
    windows: [100, 500],
    profile: l.profile,
  });
  console.log(dir);
  const trials = [];
  for (const [pair, p] of orders.entries()) {
    for (const treatment of p.sequence) {
      for (const arm of p.order) {
        guard();
        const row = await clone(l, async () => {
          await using(l, "trial", async (c) => {
            await c.query(
              "ALTER TABLE bench.trips SET (autovacuum_enabled=false)",
            );
            if (arm === "B" && treatment.startsWith("index"))
              await c.query(render(index).sql);
          });
          if (treatment.endsWith("warm"))
            await using(
              l,
              "trial",
              async (c) => {
                await c.query("BEGIN READ ONLY");
                for (const r of p.reads) await query(c, r);
                await c.query("COMMIT");
              },
              "reader",
            );
          const counters = () =>
            using(
              l,
              "trial",
              async (c) =>
                (
                  await c.query(
                    "SELECT blks_hit::float8 AS hits,blks_read::float8 AS reads FROM pg_stat_database WHERE datname=current_database()",
                  )
                ).rows[0],
            );
          const start = await counters(),
            samples = [];
          const { writeCounters } = await writeProbe(
            l,
            keys,
            batches,
            guard,
            (s) => samples.push(s),
            true,
          );
          const end = await counters();
          check(
            writeCounters.inserts === 50500 && writeCounters.updates === 50500,
            "Invalid write counts",
          );
          save(
            dir + "/" + treatment + "/" + pair + "/" + arm + ".json",
            samples,
          );
          return {
            pair,
            treatment,
            arm,
            writeCounters,
            hits: end.hits - start.hits,
            reads: end.reads - start.reads,
            short: writeProfile(samples.slice(5, 105)),
            long: writeProfile(samples.slice(5)),
            tail: writeProfile(samples.slice(405)),
          };
        });
        trials.push(row);
        appendFileSync(dir + "/trials.ndjson", JSON.stringify(row) + "\n");
      }
    }
    console.log("Finished pair", pair + 1);
  }
  const summary = {};
  for (const t of treatments) {
    const arms = ["A", "B"].map((a) =>
      trials.filter((r) => r.treatment === t && r.arm === a),
    );
    const windows = {};
    for (const k of ["short", "long", "tail"]) {
      const [a, b] = arms.map((rows) => rows.map((r) => r[k].batch.mean));
      windows[k] = interval(
        a.map((x, i) => x / b[i]),
        seed,
      );
    }
    summary[t] = {
      windows,
      arms: arms.map((rows) => ({
        ...Object.fromEntries(
          ["insert", "update", "commit", "begin", "batch"].map((k) => [
            k,
            mean(rows.map((r) => r.long[k].mean)),
          ]),
        ),
        commitP95: mean(rows.map((r) => r.long.commit.p95)),
        wal: mean(rows.map((r) => r.writeCounters.clusterWalBytes)),
        hits: mean(rows.map((r) => r.hits)),
        reads: mean(rows.map((r) => r.reads)),
        hot: mean(rows.map((r) => r.writeCounters.hot)),
      })),
    };
  }
  save(dir + "/summary.json", summary);
}
await createLab(lab, "tlc-2024-01", false, "reference");
try {
  await locked(lab, study);
} finally {
  await stopLab(lab);
}

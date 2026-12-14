import { appendFileSync } from "node:fs";
import { sql, check, save, render, type Candidate } from "./core.js";
import { cases, shares, type Case } from "./workload.js";
import { checks, query } from "./checks.js";
import { clone, using, type Lab } from "./postgres.js";
import { stats, mean, type Metrics, type schedule } from "./stats.js";
const now = () => performance.now();
export async function ids(l: Lab, count = 100) {
  return using(l, "base", async (c) =>
    (
      await c.query("SELECT id FROM bench.trips ORDER BY id LIMIT $1", [
        200 * (5 + Math.max(count, 100)),
      ])
    ).rows.map((r) => r.id as string),
  );
}
export async function arm(
  l: Lab,
  dir: string,
  label: string,
  spec: Candidate,
  plan: ReturnType<typeof schedule>[number],
  keys: string[],
  guard: () => void,
  weights = shares,
  extra: Case[] = [],
  maxBytes = Infinity,
) {
  const start = now(),
    reads = { ...sql, ...spec.rewrites };
  return clone(l, async () => {
    const builds = await using(l, "trial", async (c) => {
      await c.query("ALTER TABLE bench.trips SET (autovacuum_enabled=false)");
      let builds = [];
      for (const i of spec.indexes) {
        guard();
        const { sql, n } = render(i),
          s = now();
        await c.query(sql);
        builds.push({
          sql,
          ms: now() - s,
          bytes: Number(
            (await c.query("SELECT pg_relation_size($1) bytes", ["bench." + n]))
              .rows[0].bytes,
          ),
        });
      }
      return builds;
    });
    const footprint = () =>
      using(l, "trial", async (c) =>
        Number(
          (await c.query("SELECT pg_indexes_size('bench.trips') bytes")).rows[0]
            .bytes,
        ),
      );
    const before = await footprint(),
      added = builds.reduce((s, b) => s + b.bytes, 0);
    if (added > maxBytes) {
      save(dir + "/metrics.json", { builds, before, added });
      throw Error("BUDGET storage " + added);
    }
    const setupMs = now() - start;
    const log = (row: object) =>
      appendFileSync(
        dir + "/timings.ndjson",
        JSON.stringify({ arm: label, error: null, ...row }) + "\n",
      );
    const groups: Metrics["groups"] = {};
    await using(
      l,
      "trial",
      async (c) => {
        await c.query("BEGIN READ ONLY");
        const result = await checks(c, reads, [...cases, ...extra]);
        save(dir + "/checks.json", result);
        for (const [k, v] of Object.entries(result)) {
          const expected = l.meta.checks[k];
          check(
            expected?.digest === v.digest,
            "CASE_MISMATCH " +
              k +
              " expected " +
              expected?.count +
              " received " +
              v.count,
          );
        }
        const plans: Record<string, unknown> = {};
        for (const t of cases) {
          guard();
          if (!t.timed) continue;
          plans[t.key] = (
            await c.query(
              "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON, TIMING OFF) " +
                reads[t.q],
              t.values,
            )
          ).rows[0]["QUERY PLAN"][0];
        }
        save(dir + "/plans.json", plans);
        const samples: Record<string, number[]> = {};
        for (const t of plan.reads) {
          guard();
          let us;
          try {
            const s = now();
            await query(c, t, reads);
            us = (now() - s) * 1000;
          } catch (e) {
            log({ ...t, error: "read failed" });
            throw e;
          }
          log({ query: t.q, case: t.key, block: t.block, us });
          if (t.block)
            for (const k of [t.q, t.key]) (samples[k] ??= []).push(us / 1000);
        }
        for (const [k, a] of Object.entries(samples)) groups[k] = stats(a);
        await c.query("COMMIT");
      },
      "reader",
    );
    const setupAndReadsMs = now() - start;
    const { batches, writeCounters } = await writeProbe(
      l,
      keys,
      plan.writes,
      guard,
      log,
      true,
    );
    const metrics = {
      writeCounters,
      setupMs,
      builds,
      added,
      before,
      after: await footprint(),
      groups,
      weightedMs:
        Object.entries(weights).reduce(
          (s, [q, w]) => s + w * groups[q].mean,
          0,
        ) / Object.values(weights).reduce((s, w) => s + w, 0),
      rowsSec: 200000 / mean(batches),
      batchMs: stats(batches),
      setupAndReadsMs,
      totalMs: now() - start,
    };
    save(dir + "/metrics.json", metrics);
    return metrics;
  });
}

export async function writeProbe(
  l: Lab,
  keys: string[],
  count: number,
  guard: () => void,
  log: (row: object) => void,
  touchDest: boolean,
) {
  const batches: number[] = [];

  // Sample after reads, outside all timed transactions. Clone-local table
  // counters reset when cloned. WAL is cluster-wide and diagnostic only.
  const walStart = await using(
    l,
    "trial",
    async (c) =>
      (await c.query("SELECT pg_current_wal_insert_lsn() AS lsn")).rows[0].lsn,
  );
  await using(
    l,
    "trial",
    async (c) => {
      check(keys.length >= 200 * (5 + count), "BUDGET insufficient rows");
      for (let i = 0; i < 5 + count; i++) {
        guard();
        const a = i * 100,
          b = a + Math.floor(keys.length / 2),
          insert = [keys.slice(a, a + 100)],
          update = [keys.slice(b, b + 100)];
        try {
          const s = now();
          await c.query("BEGIN");
          const x = now(),
            ins = await c.query(
              "INSERT INTO bench.trips SELECT id+10000000,pickup,dropoff,pu,dest,pay,total FROM bench.trips WHERE id=ANY($1::bigint[]) ORDER BY id",
              insert,
            ),
            y = now(),
            upd = await c.query(
              touchDest
                ? "UPDATE bench.trips SET total=total+0.01,dest=dest%260+1 WHERE id=ANY($1::bigint[])"
                : "UPDATE bench.trips SET total=total+0.01 WHERE id=ANY($1::bigint[])",
              update,
            ),
            z = now();
          check(ins.rowCount === 100 && upd.rowCount === 100, "write count");
          await c.query("COMMIT");
          const end = now(),
            ms = end - s;
          log({
            batch: i,
            warm: i < 5,
            beginMs: x - s,
            commitMs: end - z,
            insertMs: y - x,
            updateMs: z - y,
            ms,
          });
          if (i >= 5) batches.push(ms);
        } catch (e) {
          log({ batch: i, error: "write failed" });
          throw e;
        }
      }
    },
    "writer",
  );
  const writeCounters = await using(
    l,
    "trial",
    async (c) =>
      (
        await c.query(
          `SELECT n_tup_ins::int AS inserts,n_tup_upd::int AS updates,
      n_tup_hot_upd::int AS hot,n_tup_newpage_upd::int AS "newPage",
      pg_wal_lsn_diff(pg_current_wal_insert_lsn(),$1::pg_lsn)::float8 AS "clusterWalBytes"
      FROM pg_stat_user_tables WHERE schemaname='bench' AND relname='trips'`,
          [walStart],
        )
      ).rows[0],
  );
  return { batches, writeCounters };
}

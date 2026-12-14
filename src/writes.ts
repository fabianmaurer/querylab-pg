import { check } from "./core.js";
import { geo, mean, stats } from "./stats.js";

type Batch = {
  ms: number;
  insertMs: number;
  updateMs: number;
  beginMs?: number;
  commitMs?: number;
};

// Older traces recorded both statements but only the combined transaction cost.
export function writeProfile(rows: Batch[]) {
  const overhead = rows.map((r) => r.ms - r.insertMs - r.updateMs);
  const split = rows[0].commitMs !== undefined;
  for (const [i, r] of rows.entries()) {
    check(
      r.insertMs > 0 && r.updateMs > 0 && overhead[i] >= 0,
      "SOURCE_MISMATCH",
    );
    check(
      split
        ? r.beginMs! >= 0 &&
            r.commitMs! >= 0 &&
            Math.abs(r.beginMs! + r.commitMs! - overhead[i]) < 1e-5
        : r.beginMs === undefined && r.commitMs === undefined,
      "SOURCE_MISMATCH",
    );
  }
  return {
    insert: stats(rows.map((r) => r.insertMs)),
    update: stats(rows.map((r) => r.updateMs)),
    overhead: stats(overhead),
    ...(split
      ? {
          begin: stats(rows.map((r) => r.beginMs!)),
          commit: stats(rows.map((r) => r.commitMs!)),
        }
      : {}),
    batch: stats(rows.map((r) => r.ms)),
    worst: Math.max(...rows.map((r) => r.ms)),
  };
}
type Arm = {
  rowsSec: number;
  profile: ReturnType<typeof writeProfile>;
  writeCounters?: Record<string, number>;
};
export function writeDiagnostics(
  pairs: Record<string, Arm>[],
  orders: string[],
) {
  const ratios = pairs.map(({ A, B }) => B.rowsSec / A.rowsSec);
  function byOrder(order: string) {
    const values = ratios.filter((_, i) => orders[i] === order);
    return values.length ? geo(values) : null;
  }
  function average(arm: string) {
    return Object.fromEntries(
      (
        ["insert", "update", "overhead", "begin", "commit", "batch"] as const
      ).map((k) => [
        k,
        pairs.every((p) => p[arm].profile[k])
          ? mean(pairs.map((p) => p[arm].profile[k]!.mean))
          : null,
      ]),
    );
  }
  return {
    baselineMs: average("A"),
    candidateMs: average("B"),
    ab: byOrder("AB"),
    ba: byOrder("BA"),
    min: Math.min(...ratios),
    max: Math.max(...ratios),
    pairs: pairs.map(({ A, B }, i) => ({
      order: orders[i],
      ratio: ratios[i],
      A: A.profile,
      B: B.profile,
      baselineCounters: A.writeCounters,
      candidateCounters: B.writeCounters,
    })),
  };
}

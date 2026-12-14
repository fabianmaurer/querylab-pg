import { calibrationBand, writeFloors } from "./stats.js";

type Interval = {
  estimate: number;
  low: number;
  high: number;
  pairs: number[];
};
type Result = {
  candidateId: string;
  mode: string;
  outcome: string;
  reasons: string[];
  speed?: Interval;
  write?: Interval;
  changes?: number;
  added?: number;
};

export function reliability(all: Result[], enforce: boolean) {
  const controls = all.filter(
    (r) => r.changes === 0 && r.write && r.write.pairs.length >= 6,
  );
  const readOrBudgetNoise = controls.some((r) => r.reasons.includes("NOISY"));
  const unstable = controls.filter(
    (r) =>
      r.write!.low < calibrationBand.low ||
      r.write!.high > calibrationBand.high,
  );
  const reasons: string[] = [];
  if (!controls.length) reasons.push("Full A/A calibration pending");
  if (readOrBudgetNoise)
    reasons.push(
      "Unchanged control tripped the original noise or budget check",
    );
  if (unstable.length)
    reasons.push("A/A write interval extends outside 0.90–1.10");
  return {
    status: !controls.length
      ? "pending"
      : reasons.length
        ? "unstable"
        : "stable",
    reasons,
    writeBand: calibrationBand,
    writeGuard: enforce ? "enforced" : "advisory",
    controls: controls.map((r) => ({
      candidateId: r.candidateId,
      writeLow: r.write!.low,
      writeHigh: r.write!.high,
    })),
    blocks: readOrBudgetNoise || (enforce && unstable.length > 0),
  };
}

type Point = {
  id: string;
  speed: number;
  write: number;
  bytes: number;
  outcome: string;
};
function dominates(a: Point, b: Point) {
  return (
    a.speed >= b.speed &&
    a.write >= b.write &&
    a.bytes <= b.bytes &&
    (a.speed > b.speed || a.write > b.write || a.bytes < b.bytes)
  );
}

// Each protocol has its own sample size. Do not rank scouts against confirmations.
export function tradeoffs(rows: Result[]) {
  const modes = new Map<string, Point[]>();
  for (const r of rows) {
    if (
      !r.changes ||
      !r.speed ||
      !r.write ||
      r.added === undefined ||
      r.outcome === "failed"
    )
      continue;
    if (!modes.has(r.mode))
      modes.set(r.mode, [
        { id: "keep", speed: 1, write: 1, bytes: 0, outcome: "baseline" },
      ]);
    modes.get(r.mode)!.push({
      id: r.candidateId,
      speed: r.speed.estimate,
      write: r.write.estimate,
      bytes: r.added,
      outcome: r.outcome,
    });
  }
  return Array.from(modes, ([mode, points]) => {
    const frontier = points.filter((p) => !points.some((q) => dominates(q, p)));
    const dominated = points
      .filter((p) => !frontier.includes(p))
      .map((p) => ({
        id: p.id,
        by: frontier.filter((q) => dominates(q, p)).map((q) => q.id),
      }));
    return { mode, frontier, dominated };
  });
}

// Hypothetical write checks only. Avoid changing the frozen outcome or export.
export function floorChecks(rows: Result[]) {
  return rows.flatMap((r) => {
    if (!r.changes || !r.write || r.write.pairs.length < 6) return [];
    const low = r.write.low;
    return [
      {
        id: r.candidateId,
        low,
        clears: Object.entries(writeFloors)
          .filter(([, v]) => low >= v)
          .map(([k]) => k),
      },
    ];
  });
}

export function tradeoffMarkdown(
  groups: ReturnType<typeof tradeoffs>,
  checks: ReturnType<typeof floorChecks>,
) {
  if (!groups.length) return [];
  return [
    "",
    "## Trade-off frontier",
    "",
    "Each group compares point estimates from one mode. A point stays on the frontier when no other option is at least as good on all three measures and better on one. Higher ratios and fewer bytes are better. Rejected options are shown for context. Only the calibrated decision above determines the recommendation.",
    ...groups.flatMap((g) => [
      "",
      "### " + g.mode,
      "",
      "| Option | Outcome | Read speedup | Write ratio | Added MiB |",
      "|---|---|---:|---:|---:|",
      ...g.frontier.map((p) =>
        [
          "",
          p.id,
          p.outcome,
          p.speed.toFixed(3),
          p.write.toFixed(3),
          (p.bytes / 2 ** 20).toFixed(2),
          "",
        ].join("|"),
      ),
      "",
      ...g.dominated.map(
        (d) => "- " + d.id + " is dominated by " + d.by.join(", ") + ".",
      ),
    ]),
    ...(checks.length
      ? [
          "",
          "### Write floors only",
          "",
          "These hypothetical checks use the lower interval bound. They do not change the recorded budget or account for other constraints or calibration.",
          "",
          ...checks.map(
            (r) =>
              "- " +
              r.id +
              " (" +
              r.low.toFixed(4) +
              ") clears " +
              (r.clears.join(", ") || "no named floor") +
              ".",
          ),
        ]
      : []),
  ];
}

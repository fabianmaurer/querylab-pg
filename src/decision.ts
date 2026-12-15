import type { compare } from "./report.js";
import { speedupFloor } from "./stats.js";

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
  changes?: number;
  reasons: string[];
  added?: number;
  speed?: Interval;
  write?: Interval;
};

function interval(value?: Interval) {
  if (!value) return;
  const { estimate, low, high, pairs } = value;
  return pairs.length === 1 ? { estimate } : { estimate, low, high };
}

// Project the verified report. Never infer a winner from a point estimate.
export function decisionSummary(
  report: ReturnType<typeof compare>,
  filtered: boolean,
) {
  const {
    decision,
    experimentId,
    calibration,
    minWriteRatio,
    workloadProfile,
  } = report;
  const rows: Result[] = report.alternatives.slice(1);
  const candidates = rows.map((r) => {
    const pairs = r.speed?.pairs.length ?? 0;
    const reasons = [...r.reasons];
    if (r.changes && pairs >= 6 && r.outcome === "inconclusive") {
      if (r.speed && r.speed.low <= speedupFloor)
        reasons.push(`Read speedup lower bound must exceed ${speedupFloor}`);
      if (r.write && r.write.low < minWriteRatio)
        reasons.push("Write throughput lower bound below floor");
    }
    return {
      candidateId: r.candidateId,
      mode: r.mode,
      outcome: r.outcome,
      control: r.changes === 0,
      pairs,
      reasons,
      speedup: interval(r.speed),
      writeRatio: interval(r.write),
      addedBytes: r.added,
    };
  });
  const reason =
    decision !== "keep"
      ? "Confirmed candidate selected for review."
      : calibration.blocks || calibration.status === "pending"
        ? calibration.reasons.join(". ")
        : "No confirmed change in this comparison.";
  return {
    experimentId,
    decision,
    reason,
    filtered,
    workloadProfile,
    minWriteRatio,
    speedupMustExceed: speedupFloor,
    calibration: calibration.status,
    ...(calibration.status === "pending" &&
    rows.some((r) => r.outcome === "confirmed")
      ? {
          nextStep:
            "Run an unchanged candidate (empty indexes and rewrites) in confirm mode in this experiment, then compare again.",
        }
      : {}),
    ...(rows.some((r) => r.speed?.pairs.length === 1)
      ? {
          warning:
            "One-pair results are exploratory. Confirm promising changes before deciding.",
        }
      : {}),
    candidates,
  };
}

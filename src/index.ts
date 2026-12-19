import { id, one, load, labInfo, check, home, hash } from "./core.js";
import { create, stop, verify, type Lab, type resources } from "./postgres.js";
import { experiment, submit, execute, locked, run } from "./jobs.js";
import { compare, directory } from "./report.js";
import { existsSync, readdirSync } from "node:fs";
import { workload } from "./workload.js";
export { doctor } from "./postgres.js";
export { parseSchema } from "./schema.js";
export {
  schemaFromFile,
  schemaFromTypeOrm,
  introspectSchema,
} from "./sources.js";
export {
  generateSuite,
  verifyRewrite,
  type VerificationInput,
} from "./generate.js";
export {
  checkRewrite,
  prepareSuite,
  describeSuite,
  suiteSchema,
  type Suite,
} from "./suite.js";
import { call as dispatch, schemas, type Operation } from "./api.js";
import type { z } from "zod";
export { schemas, type Operation };
export type Input<K extends Operation> = z.input<(typeof schemas)[K]>;
export type Outcome =
  "confirmed" | "provisional" | "rejected" | "inconclusive" | "failed";
export interface Job {
  jobId: string;
  candidateId: string;
  experimentId: string;
  state:
    | "queued"
    | "preparing"
    | "validating"
    | "measuring"
    | "complete"
    | "failed"
    | "cancelled"
    | "interrupted";
  elapsedMs?: number;
  mode?: import("./stats.js").Mode;
  pair?: number;
  pairs?: number;
  arm?: string;
  remaining?: number;
  outcome?: Outcome;
  error?: string;
  artifact?: string;
}
type Outputs = {
  validate_candidate: Awaited<
    ReturnType<typeof import("./rewrite.js").validateCandidate>
  >;
  inspect_lab: {
    lab: string;
    fixture: string;
    source: string;
    table: string;
    columns: string[];
    indexes: { indexdef: string }[];
    counts: Record<string, number>;
    cap: typeof import("./core.js").cap;
    writeFloors: typeof import("./stats.js").writeFloors;
    resources: ReturnType<typeof resources>;
    expires: number;
  };
  inspect_workload: typeof workload & { diagnostics?: Record<string, unknown> };
  create_experiment: ReturnType<typeof experiment>;
  submit_candidate: Job;
  get_job: Job;
  cancel_job: Job & { cancelRequested: boolean };
  compare_candidates: ReturnType<typeof compare>;
  export_proposal: ReturnType<typeof import("./report.js").proposal>;
  read_page: { jsonFragment: string; pageId?: string };
};
type Summary = ReturnType<typeof import("./decision.js").decisionSummary>;
export function call<K extends Operation, const I extends Input<K> = Input<K>>(
  op: K,
  input: I,
  signal?: AbortSignal,
): Promise<
  K extends "compare_candidates"
    ? I extends { compact: true }
      ? Summary
      : true extends I["compact" & keyof I]
        ? Summary | Outputs[K]
        : Outputs[K]
    : Outputs[K]
> {
  return dispatch(op, input, undefined, false, signal);
}
export { candidateSchema, indexSchema, type Candidate } from "./core.js";
export {
  defaults,
  writeFloors,
  type WorkloadProfile,
  type Limits,
  type Mode,
} from "./stats.js";
export { prepare } from "./source.js";

export async function createLab(
  lab: string,
  fixture = "tiny",
  indexed = false,
  profile?: Lab["profile"],
) {
  return locked(lab, async () => {
    const l = await create(lab, fixture, indexed, profile);
    return { lab, fixture, indexed, meta: l.meta };
  });
}
export async function stopLab(lab: string) {
  return locked(lab, async () => {
    const l = labInfo(lab);
    check(l.status !== "stopped");
    stop(l);
    return { lab, status: l.status };
  });
}
export function cleanupPreview() {
  if (!existsSync(home + "/labs")) return [];
  return readdirSync(home + "/labs")
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => {
      const l = labInfo(f.slice(0, -5));
      if (l.status === "stopped") return [];
      try {
        verify(l);
        return [
          {
            lab: l.lab,
            status: l.status,
            container: l.container,
            expired: Date.now() - l.created >= 86400000,
          },
        ];
      } catch {
        return [];
      }
    });
}
export async function recreate(e: string) {
  const m = load(run(e) + "/manifest.json");
  check(hash(workload) === m.workload, "SOURCE_MISMATCH");
  const l = labInfo(m.lab);
  check(l.created === m.created, "SOURCE_MISMATCH");
  if (l.status !== "stopped") {
    check(Date.now() - l.created >= 86400000, "LAB_BUSY");
    await stopLab(m.lab);
  }
  const fresh = await createLab(
    m.lab,
    m.fixture,
    m.indexed,
    m.profile ?? "reference",
  );
  check(
    fresh.meta.source === m.meta.source &&
      hash(fresh.meta.checks) === hash(m.meta.checks),
    "SOURCE_MISMATCH",
  );
  return experiment(
    m.lab,
    m.seed,
    m.limits,
    m.weights,
    m.hidden,
    m.workloadProfile,
    m.confirmationWrites ?? 100,
  );
}
export async function demo() {
  const lab = "tiny-" + id();
  return locked(lab, async () => {
    const l = await create(lab);
    try {
      const { experimentId: e } = experiment(lab);
      const summary = await execute(await submit(e, one, "smoke"));
      check("speed" in summary, summary.reasons.join(","));
      const path = directory(e, summary.candidateId) + "/trials/0/";
      const arms = ["A", "B"].map((a) => ({
        ...load(path + a + "/checks.json").R1_132M,
        ms: load(path + a + "/metrics.json").groups.R1.mean,
      }));
      return {
        experimentId: e,
        arms,
        decision: compare(e).decision,
        outcome: summary.outcome,
        report: run(e) + "/report.md",
      };
    } finally {
      stop(l);
    }
  });
}

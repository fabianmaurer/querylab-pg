import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import { decisionSummary } from "./decision.js";
import { existsSync, readdirSync } from "node:fs";
import {
  candidateSchema,
  cap,
  check,
  home,
  id,
  load,
  name,
  save,
} from "./core.js";
import { workload } from "./workload.js";
import { validateCandidate } from "./rewrite.js";
import {
  profileSchema,
  writeFloors,
  limitsSchema,
  modeSchema,
} from "./stats.js";
import {
  alive,
  execute,
  experiment,
  jobPath,
  locked,
  ready,
  run,
  submit,
} from "./jobs.js";
import { compare, directory, planSummary, proposal } from "./report.js";
import { using, resources } from "./postgres.js";
const key = z.string().regex(/^[a-f0-9]{32}$/);
const labId = name.describe("Owned local lab name"),
  experimentId = key.describe("Experiment identifier"),
  candidateId = key.describe("Submitted candidate identifier"),
  jobId = key.describe("Measurement job identifier");
export const schemas = {
  validate_candidate: z.strictObject({ labId, candidate: candidateSchema }),
  inspect_lab: z.strictObject({ labId }),
  inspect_workload: z.strictObject({
    labId,
    queryId: z
      .string()
      .regex(/^R[1-5]$/)
      .optional(),
    caseId: name.optional(),
    experimentId: experimentId.optional(),
    candidateId: candidateId.optional(),
  }),
  create_experiment: z.strictObject({
    labId,
    workloadId: z.literal("mixed"),
    workloadProfile: profileSchema
      .optional()
      .describe(
        "Write floor preset. Custom requires limits. Default balanced.",
      ),
    limits: limitsSchema.optional(),
    seed: z.number().int().min(0).max(4294967295).default(42),
  }),
  submit_candidate: z.strictObject({
    experimentId,
    candidate: candidateSchema.describe(
      "Structured indexes and named replacements",
    ),
    mode: modeSchema,
  }),
  get_job: z.strictObject({
    jobId,
    waitMs: z
      .number()
      .int()
      .min(0)
      .max(300000)
      .optional()
      .describe(
        "Return at completion or after this many milliseconds. Default 0. Use 45000 for a 60s client timeout.",
      ),
    compact: z
      .boolean()
      .optional()
      .describe("Omit phase history and internal metadata."),
  }),
  cancel_job: z.strictObject({ jobId }),
  compare_candidates: z.strictObject({
    experimentId,
    candidateIds: z.array(candidateId).min(1).max(32).optional(),
    compact: z
      .boolean()
      .optional()
      .describe(
        "Return decision, reasons, estimates and bounds without raw samples or diagnostics.",
      ),
  }),
  export_proposal: z.strictObject({ experimentId, candidateId }),
  read_page: z.strictObject({
    pageId: key.describe("Opaque continuation identifier"),
  }),
};
export type Operation = keyof typeof schemas;
export const descriptions: Record<Operation, string> = {
  validate_candidate:
    "Check a rewrite of a bundled taxi query against ordered, typed results on edge and public cases before benchmarking. For a project's own SELECT, use check_rewrite in suite mode. No timing or write trials.",
  inspect_lab:
    "Inspect the taxi benchmark fixture, catalog and operator limits before choosing an experiment.",
  inspect_workload:
    "Inspect SQL and cases. Supply experiment and candidate IDs for first-pair diagnostics",
  create_experiment:
    "Freeze a mixed workload and budget. Choose a workloadProfile from inspect_lab writeFloors or supply custom limits.",
  submit_candidate:
    "Measure read performance, storage and write overhead for a taxi index or rewrite on disposable clones after create_experiment. For a quick taxi SQL correctness check, use validate_candidate.",
  get_job:
    "Wait for a job with waitMs and compact=true. A wait timeout returns current progress. Only cancel_job stops work.",
  cancel_job: "Request cancellation and poll until cleanup finishes",
  compare_candidates:
    "Use compact=true first for the calibrated decision and thresholds. Omit compact for full diagnostics.",
  export_proposal: "Write review-only SQL files locally",
  read_page: "Continue reading a large JSON response",
};
export function safe(e: any) {
  const code = String(e?.message || "").split(" ")[0];
  return [
    "SOURCE_MISMATCH",
    "UNSUPPORTED_SQL",
    "INVALID_SPEC",
    "LAB_BUSY",
    "CASE_MISMATCH",
    "TIMEOUT",
    "BUDGET",
    "NOISY",
    "CANCELLED",
    "CLEANUP_PENDING",
    "LAB_MISSING",
    "LAB_EXPIRED",
    "LAB_SCOPE",
    "INTERRUPTED",
  ].includes(code)
    ? code
    : "INVALID_SPEC";
}
const terminal = (state: string) =>
  ["complete", "failed", "cancelled", "interrupted"].includes(state);
export function status(j: string) {
  const f = jobPath(j),
    job = load(f);
  if (!terminal(job.state) && !alive(job.pid)) {
    Object.assign(job, {
      state: "interrupted",
      error: "INTERRUPTED",
      outcome: "failed",
    });
    save(f, job);
  }
  const path = directory(job.experimentId, job.candidateId);
  if (existsSync(path + "/summary.json")) job.artifact = path + "/summary.json";
  else if (job.state === "interrupted")
    save(path + "/summary.json", {
      candidateId: job.candidateId,
      mode: job.mode,
      outcome: "failed",
      reasons: ["INTERRUPTED"],
    });
  job.elapsedMs = terminal(job.state)
    ? job.elapsedMs
    : Date.now() - job.started;
  return job;
}
export async function recover(lab: string) {
  if (existsSync(home + "/jobs"))
    for (const f of readdirSync(home + "/jobs").filter((f) =>
      /^[a-f0-9]{32}\.json$/.test(f),
    ))
      status(f.slice(0, -5));
  const l = ready(lab);
  await using(l, "postgres", async (c) => {
    await c.query("DROP DATABASE IF EXISTS trial WITH (FORCE)");
  });
}
export async function call(
  op: Operation,
  input: unknown,
  scope?: string,
  background = false,
  signal?: AbortSignal,
): Promise<any> {
  const a: any = schemas[op].parse(input);
  if (op === "read_page") {
    const p = load(home + "/pages/" + a.pageId + ".json");
    check(p.scope === scope, "LAB_SCOPE");
    return p.data;
  }
  const job = a.jobId && status(a.jobId),
    e = a.experimentId || job?.experimentId,
    m = e && load(run(e) + "/manifest.json"),
    lab = a.labId || m.lab;
  check((!scope || scope === lab) && (!m || m.lab === lab), "LAB_SCOPE");
  switch (op) {
    case "validate_candidate":
      return locked(lab, async () =>
        validateCandidate(ready(lab), a.candidate, signal),
      );
    case "inspect_lab": {
      const l = ready(lab);
      return {
        lab,
        fixture: l.fixture,
        source: l.meta.source,
        indexed: l.indexed,
        table: "bench.trips",
        columns: ["id", "pickup", "dropoff", "pu", "dest", "pay", "total"],
        indexes: l.meta.indexes,
        counts: Object.fromEntries(
          Object.entries(l.meta.checks).map(([k, v]: [string, any]) => [
            k,
            v.count,
          ]),
        ),
        cap,
        writeFloors,
        resources: resources(l.profile),
        expires: l.created + 86400000,
      };
    }
    case "inspect_workload": {
      ready(lab);
      const cases = workload.cases.filter(
        (t) =>
          (!a.queryId || a.queryId === t.q) &&
          (!a.caseId || a.caseId === t.key),
      );
      check(cases.length);
      let diagnostics;
      if (a.candidateId) {
        check(e);
        const dir = directory(e, a.candidateId) + "/trials/0/";
        diagnostics = Object.fromEntries(
          ["A", "B"].map((arm) => {
            const plans = load(dir + arm + "/plans.json"),
              groups = load(dir + arm + "/metrics.json").groups;
            return [
              arm,
              Object.fromEntries(
                cases.map((t) => [
                  t.key,
                  {
                    stats: groups[t.key],
                    plan: plans[t.key] && planSummary(plans[t.key]),
                  },
                ]),
              ),
            ];
          }),
        );
      }
      return {
        ...workload,
        sql: Object.fromEntries(cases.map((t) => [t.q, workload.sql[t.q]])),
        cases,
        diagnostics,
      };
    }
    case "create_experiment":
      return locked(lab, async () =>
        experiment(lab, a.seed, a.limits, undefined, [], a.workloadProfile),
      );
    case "get_job": {
      const deadline = performance.now() + (a.waitMs ?? 0);
      let current = job;
      while (!terminal(current.state)) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) break;
        await delay(Math.min(250, remaining), undefined, { signal });
        current = status(a.jobId);
      }
      if (!a.compact) return current;
      const {
        jobId,
        experimentId,
        candidateId,
        mode,
        state,
        pair,
        pairs,
        arm,
        elapsedMs,
        outcome,
        error,
        artifact,
        remaining,
      } = current;
      return {
        jobId,
        experimentId,
        candidateId,
        mode,
        state,
        pair,
        pairs,
        arm,
        elapsedMs,
        outcome,
        error,
        artifact,
        remaining,
      };
    }
    case "cancel_job":
      if (!terminal(job.state)) save(jobPath(a.jobId) + ".cancel", "1");
      return {
        ...status(a.jobId),
        cancelRequested: existsSync(jobPath(a.jobId) + ".cancel"),
      };
    case "submit_candidate": {
      let resolve!: (r: any) => void, reject!: (e: any) => void;
      const queued = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      });
      const result = locked(lab, async () => {
        await recover(lab);
        const queuedJob = await submit(e, a.candidate, a.mode);
        resolve(queuedJob);
        if (!queuedJob.duplicate) {
          await execute(queuedJob, signal);
          compare(e);
        }
        return status(queuedJob.jobId);
      });
      if (background) {
        result.catch(reject);
        return queued;
      }
      return result;
    }
    case "compare_candidates":
      return locked(lab, async () => {
        const report = compare(e, a.candidateIds);
        return a.compact ? decisionSummary(report, !!a.candidateIds) : report;
      });
    case "export_proposal":
      return locked(lab, async () => proposal(e, a.candidateId));
  }
}
export function bounded(result: any, scope?: string) {
  const data = JSON.stringify(result);
  if (Buffer.byteLength(data) < 6000) return result;
  let pageId;
  for (let end = data.length; end > 0; end -= 950) {
    const page = {
      jsonFragment: data.slice(Math.max(0, end - 950), end),
      pageId,
    };
    if (end <= 950) return page;
    pageId = id();
    save(home + "/pages/" + pageId + ".json", { scope, data: page });
  }
}

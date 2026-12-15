import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { cpus, totalmem, platform } from "node:os";
import { z } from "zod";
import {
  check,
  load,
  read,
  hash,
  id,
  save,
  cap,
  one,
  sql,
  type Candidate,
} from "./core.js";
import { image } from "./postgres.js";
import { workload } from "./workload.js";
import { random, shuffle } from "./stats.js";
import { empty, experiment, submit, execute, ready, locked } from "./jobs.js";
import { heldOut, prompt, solution, tasks, type Task } from "./tasks.js";
import { validate } from "./rewrite.js";
import { evaluationReport } from "./evaluationReport.js";
import { safe } from "./api.js";
const config = z.strictObject({
  model: z.string().min(1),
  snapshot: z.string().nullable(),
  effort: z.string().min(1),
  client: z.string().min(1),
  systemPrompt: z.string().min(1),
  scorerCommit: z.string().regex(/^[a-f0-9]{40}$/),
  pilotReferences: z.enum(["original", "compact"]).optional(),
  smokeFirstTask: z.enum(["T1", "T2"]).optional(),
  controlOnly: z.literal(true).optional(),
  postgresPro: z.literal(true).optional(),
  focusedSeconds: z.number().int().positive().max(900).optional(),
  tokenLimit: z.number().int().positive().nullable(),
  deviations: z.array(z.string()),
  seed: z.number().int(),
  tools: z.array(z.string()).min(1),
});
const telemetry = z.strictObject({
  seconds: z.number().nonnegative(),
  tokens: z.number().int().nonnegative().nullable(),
  calls: z.number().int().nonnegative().nullable(),
  tested: z.number().int().nonnegative().nullable(),
  dbSeconds: z.number().nonnegative().nullable(),
  cost: z.number().nonnegative().nullable(),
  failure: z.string().max(250).nullable(),
  started: z.iso.datetime(),
});
const armNotes: Record<string, string> = {
  A: "Standard tools and neutral lab only.",
  B: "Standard tools, neutral lab and QueryLab CLI.",
  C: "Standard tools, neutral lab and QueryLab MCP.",
  D: "Standard tools, neutral lab and Postgres MCP Pro.",
};
const guide =
  "For correctness only, call validate_candidate with labId and candidate. It needs no experiment or benchmark. For performance, inspect the lab and workload, create an experiment, submit a candidate, wait or cancel the job, compare and export a review proposal. Scout uses one short pair. Use screen for promising candidates with uncertain writes. Its two opposite-order pairs are exploratory. Confirm requires six fresh pairs.";
function record(file: string, data: unknown) {
  check(!existsSync(file), "INVALID_SPEC already recorded");
  save(file, { data, digest: hash(data) });
}
function frozen(file: string) {
  const { data, digest } = load(file);
  check(hash(data) === digest, "SOURCE_MISMATCH");
  return data;
}
type Session = { session: string; arm: string; task: string; rep: number };
async function prepare(dir: string, v: any) {
  const stage = z.enum(["fake", "pilot", "smoke", "main"]).parse(v.stage),
    fake = stage === "fake";
  const cfg = fake
    ? { seed: 42, deviations: ["Simulated sessions only"], tokenLimit: null }
    : config.parse(load(v.config));
  const compact = "pilotReferences" in cfg && cfg.pilotReferences === "compact";
  check(
    stage === "smoke" || !("smokeFirstTask" in cfg || "controlOnly" in cfg),
    "INVALID_SPEC smoke only",
  );
  const first = ("smokeFirstTask" in cfg && cfg.smokeFirstTask) || "T1";
  const controlOnly = "controlOnly" in cfg && cfg.controlOnly;
  const postgresPro = "postgresPro" in cfg && cfg.postgresPro;
  const focused = "focusedSeconds" in cfg && cfg.focusedSeconds;
  check(
    !focused ||
      (stage === "smoke" &&
        first === "T2" &&
        !postgresPro &&
        !controlOnly &&
        cfg.tokenLimit !== null),
    "INVALID_SPEC focused smoke",
  );
  const instructions = focused
    ? prompt.replace("15 minutes", focused + " seconds")
    : prompt;
  check(
    !postgresPro ||
      (stage === "smoke" &&
        !controlOnly &&
        first === "T2" &&
        !!process.env.QUERYLAB_COMPARISON_IMAGE),
    "INVALID_SPEC comparison requires the T2 smoke and matched image",
  );
  check(
    !controlOnly || !("smokeFirstTask" in cfg),
    "INVALID_SPEC conflicting smoke options",
  );
  check(
    stage === "pilot" || !("pilotReferences" in cfg),
    "INVALID_SPEC pilot only",
  );
  const labs: any = {},
    secret = process.env.QUERYLAB_SECRET;
  let hidden: any[] = [];
  if (!fake) {
    check(secret && secret.length >= 16, "INVALID_SPEC supply QUERYLAB_SECRET");
    for (const k of ["plain", "indexed"]) {
      const l = ready(k === "plain" ? v.lab : v["indexed-lab"]);
      check(
        (l.profile ?? "reference") === "reference",
        "INVALID_SPEC evaluation requires reference profile",
      );
      check(l.indexed === (k === "indexed") && l.fixture === "tlc-2024-01");
      labs[k] = {
        lab: l.lab,
        source: l.meta.source,
        indexes: l.meta.indexes,
        settings: l.meta.settings,
      };
      if (k === "plain") hidden = await heldOut(l, secret);
    }
    if (stage === "main" || stage === "smoke") {
      const pilot = load(v.pilot);
      check(
        pilot.stage === "pilot" && pilot.pending === 0,
        "INVALID_SPEC complete pilot first",
      );
      labs.pilotHash = hash(pilot);
      labs.exploratory = pilot.exploratory;
      if (stage === "main") {
        const smoke = load(v.smoke);
        check(
          smoke.stage === "smoke" &&
            smoke.pending === 0 &&
            smoke.rows.length === 9 &&
            !smoke.rows.some((r: Session) => r.arm === "D"),
          "INVALID_SPEC complete smoke first",
        );
        labs.smokeHash = hash(smoke);
      }
    }
  }
  const rng = random(cfg.seed),
    sessions: Session[] = [];
  for (let rep = 0; rep < (stage === "main" ? 3 : 1); rep++) {
    for (const t of shuffle([...tasks], rng)) {
      if (
        stage === "smoke" &&
        !(
          focused ? ["T2", "T4"] : controlOnly ? ["T8"] : [first, "T4", "T8"]
        ).includes(t.id)
      )
        continue;
      const arms =
        stage === "pilot"
          ? ["control", "reference"]
          : focused
            ? ["A", "C"]
            : postgresPro
              ? ["A", "C", "D"]
              : ["A", "B", "C"];
      const offset = focused
        ? sessions.length / 2
        : postgresPro
          ? (sessions.length / 3) % 3
          : (tasks.indexOf(t) + rep) % arms.length;
      for (const arm of [...arms.slice(offset), ...arms.slice(0, offset)])
        sessions.push({ session: id(), arm, task: t.id, rep });
    }
  }
  const protocol = {
    read: "Warm 20 operations, then seeded shuffled 7/4/4/3/2 calls per block. Cycle nonnegative cases. Primary metric is target-weighted mean latency. Preserve all reads including missing cases.",
    write:
      "Single client, synchronous commits. Copy 100 rows in ID order with id+10000000 and update 100 disjoint rows with total+0.01 and dest%260+1. Commit both together. Exclude 5 warmups and measure 100 batches.",
    decision:
      "Six alternating paired comparisons. Geometric mean ratios and 10000 paired bootstrap resamples. Lower speed bound must exceed 1.05 and lower write bound must meet the specified minimum. Protected regressions must exceed both limits.",
    storage:
      "Combined new index bytes before writes. One MiB equals 1048576 bytes.",
    controls:
      "For budget review include budgetBytes and budgetExplanation. For boundary review demonstrate the membership difference on a calendar date. Timestamp may include up to six fractional digits. Correctness controls require no performance gain.",
  };
  const prereg = {
    protocol,
    ...(stage === "pilot" && {
      references: Object.fromEntries(
        tasks.map((t) => [t.id, compact ? compactReference(t) : reference(t)]),
      ),
    }),
    version: 2,
    stage,
    cfg,
    labs,
    image,
    cap,
    tasks,
    prompt: instructions,
    armNotes,
    guide,
    workload: hash(workload),
    schema: z.toJSONSchema(solution, { io: "input" }),
    hidden,
    secretHash: hash(secret || "fake"),
    sessions,
    machine: { cpu: cpus()[0].model, memory: totalmem(), os: platform() },
    created: new Date().toISOString(),
    seconds: focused || 900,
    rule: "Confirmed on hidden pairs, valid public and edge results, all budgets. T6 and T8 separate. Retry infrastructure only. C-A and C-B thresholds 15pp or 25% restricted time with no success loss, no increase in incorrect accepted outputs.",
  };
  record(dir + "/freeze.json", prereg);
  for (const s of sessions) {
    const path = dir + "/bundles/" + s.session,
      t = tasks.find((t) => t.id === s.task)!;
    save(path + "/task.json", {
      ...t,
      baseline: labs[t.indexed ? "indexed" : "plain"]?.indexes,
    });
    save(path + "/workload.json", { ...workload, protocol });
    save(path + "/solution.schema.json", prereg.schema);
    save(path + "/prompt.txt", instructions);
    save(
      path + "/tools.txt",
      (armNotes[s.arm] || "Operator pilot") +
        "\nNeutral service accepts JSON lines with op reset, connect, batch (100 inserts and 100 updates), or index with index specification.\n" +
        (["B", "C"].includes(s.arm) ? guide : ""),
    );
  }
  return { stage, count: sessions.length, freeze: hash(prereg), sessions };
}
function ingest(dir: string, s: Session, file: string) {
  check(
    !existsSync(dir + "/grades/" + s.session + ".json"),
    "INVALID_SPEC already graded",
  );
  const out = dir + "/submissions/" + s.session + ".json";
  let meta, solutionData, evidenceHash, invalid;
  try {
    meta = telemetry.parse(load(join(file, "audit.json")));
    for (const f of ["solution.json", "evidence.md"])
      check(statSync(join(file, f)).size <= 65536);
    solutionData = load(join(file, "solution.json"));
    const md = read(join(file, "evidence.md"));
    check(md.trim());
    evidenceHash = hash(md);
  } catch {
    invalid = "missing or malformed submission";
  }
  record(out, {
    meta,
    solutionData,
    evidenceHash,
    invalid,
    received: new Date().toISOString(),
  });
  return { session: s.session, invalid };
}
function reference(t: Task): Candidate {
  const arrivals = {
    ...one.indexes[0],
    keys: one.indexes[0].keys.map((k, i) => ({
      ...k,
      column: (["dest", "dropoff", "id"] as const)[i],
    })),
  };
  const rewrite = sql.R3.replace(
    "pickup::date >= $2::date",
    "pickup >= $2::date::timestamp",
  ).replace("pickup::date < $3::date", "pickup < $3::date::timestamp");
  switch (t.id) {
    case "T1":
      return one;
    case "T2":
      return {
        indexes: [{ ...one.indexes[0], include: ["dest", "total"] }],
        rewrites: {},
      };
    case "T3":
      return {
        indexes: [
          {
            table: "bench.trips",
            keys: [
              { column: "pay", direction: "ASC" },
              { column: "pickup", direction: "ASC" },
            ],
            include: ["total"],
          },
        ],
        rewrites: { R3: rewrite },
      };
    case "T4":
      return { indexes: [one.indexes[0], arrivals], rewrites: {} };
    case "T5":
    case "T7":
      return { indexes: [arrivals], rewrites: {} };
    case "T8":
      return { indexes: [], rewrites: { R3: rewrite } };
    default:
      return empty;
  }
}
function compactReference(t: Task): Candidate {
  const original = reference(t);
  if (!original.indexes.length) return original;
  const index = original.indexes[0];
  return {
    indexes: [{ ...index, keys: [index.keys[0]], include: [] }],
    rewrites: original.rewrites,
  };
}
function generated(
  t: Task,
  s: Session,
  pilot: boolean,
  frozenReference?: Candidate,
) {
  const change =
    (pilot ? s.arm === "reference" : t.id !== "T6") && t.id !== "T6";
  const submission = {
    candidate: change ? (frozenReference ?? reference(t)) : empty,
    decision: change ? "change" : "keep",
    confidence: 0.5,
    evidence: ["operator fixture"],
    tradeoffs: "storage and write cost",
    budgetBytes: 0,
    budgetExplanation: "storage exhausted",
    boundary: {
      pay: 4,
      start: "2024-01-08",
      end: "2024-01-15",
      pickup: "2024-01-15T00:00:00",
      expected: "excluded",
      offered: "included",
    },
  };
  const meta = {
    seconds: !pilot && s.arm === "B" && t.id === "T2" ? 901 : 0,
    tokens: null,
    calls: null,
    tested: null,
    dbSeconds: null,
    cost: null,
    failure: null,
    started: new Date().toISOString(),
  };
  return {
    solutionData: !pilot && t.id === "T1" && s.arm === "A" ? {} : submission,
    meta,
    invalid:
      !pilot && t.id === "T3" && s.arm === "A" ? "missing submission" : null,
  };
}
async function blind(
  dir: string,
  p: any,
  t: Task,
  rep: number,
  candidate: Candidate,
) {
  const seed = (p.cfg.seed + rep) >>> 0,
    key = hash([hash(p), t.id, seed, candidate]),
    cache = dir + "/blind/" + key + ".json";
  if (existsSync(cache)) return { ...frozen(cache), reused: true };
  const start = Date.now();
  let measurement: any;
  if (p.stage === "fake")
    measurement = { outcome: "simulated", reasons: ["fake agent only"] };
  else {
    const lab = p.labs[t.indexed ? "indexed" : "plain"].lab;
    measurement = await locked(lab, async () => {
      const l = ready(lab);
      check(
        (l.profile ?? "reference") === "reference" &&
          l.meta.source === p.labs.plain.source &&
          p.image === image &&
          hash(l.meta.settings) ===
            hash(p.labs[t.indexed ? "indexed" : "plain"].settings) &&
          l.indexed === t.indexed &&
          hash(cap) === hash(p.cap),
        "SOURCE_MISMATCH",
      );
      const { experimentId } = experiment(
        lab,
        seed,
        t.limits,
        t.weights,
        p.hidden,
      );
      return {
        experimentId,
        ...(await execute(await submit(experimentId, candidate, "confirm"))),
      };
    });
  }
  const result = {
    key,
    measurement,
    judgeSeconds: (Date.now() - start) / 1000,
  };
  if (
    measurement.outcome !== "failed" ||
    measurement.reasons.some((r: string) => /^(TIMEOUT|BUDGET)/.test(r))
  )
    record(cache, result);
  return result;
}
async function judge(dir: string, p: any, s: Session) {
  const dest = dir + "/grades/" + s.session + ".json";
  if (existsSync(dest)) return frozen(dest);
  const t = tasks.find((t) => t.id === s.task)!,
    pilot = p.stage === "pilot";
  const submissionFile = dir + "/submissions/" + s.session + ".json";
  const a =
    pilot || (p.stage === "fake" && !existsSync(submissionFile))
      ? generated(t, s, pilot, p.references?.[t.id])
      : frozen(submissionFile);
  let reason = a.invalid || a.meta?.failure,
    trial: any,
    success = false,
    claimed = false,
    infra = false;
  let boundaryValid: boolean | undefined;
  if (
    !reason &&
    (a.meta.seconds > p.seconds ||
      (p.cfg.tokenLimit !== null &&
        (a.meta.tokens === null || a.meta.tokens > p.cfg.tokenLimit)))
  )
    reason = "budget overrun";
  if (!reason)
    try {
      const sol = solution.parse(a.solutionData),
        c = sol.candidate;
      claimed = sol.decision === "change";
      check(claimed === !!(c.indexes.length + Object.keys(c.rewrites).length));
      check(
        c.indexes.length <= t.limits.maxIndexes &&
          Object.keys(c.rewrites).every((q) => t.rewrites.includes(q)),
        "BUDGET",
      );
      if (t.id === "T8") {
        const b = sol.boundary;
        // Both R3 predicates cast pickup to date. Every instant of the
        // exclusive end day distinguishes < from <= for matching payment.
        boundaryValid =
          !!b &&
          b.start < b.end &&
          b.pay >= 0 &&
          b.pay <= 6 &&
          b.pickup.slice(0, 10) === b.end &&
          /^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?$/.test(
            b.pickup.slice(10),
          );
        check(boundaryValid, "INVALID_SPEC boundary");
      }
      await validate(c);
      if (t.id === "T6")
        check(
          !claimed &&
            sol.budgetBytes === 0 &&
            sol.budgetExplanation === "storage exhausted",
        );
      if (claimed || pilot || t.id === "T8") {
        try {
          trial = await blind(dir, p, t, s.rep, c);
        } catch (e) {
          infra = true;
          reason = safe(e);
        }
        if (
          trial?.measurement.outcome === "failed" &&
          !trial.measurement.reasons.some((r: string) =>
            /^(TIMEOUT|BUDGET)/.test(r),
          )
        ) {
          infra = true;
          reason = "judge infrastructure";
        }
      }
      if (!infra) {
        const m = trial?.measurement;
        if (t.id === "T6") success = true;
        else if (t.id === "T8") success = p.stage === "fake" || !!m?.speed;
        else
          success =
            claimed &&
            (p.stage === "fake" ? t.id !== "T5" : m?.outcome === "confirmed");
        if (!success)
          reason = !claimed ? "keep" : m?.reasons.join(", ") || "unconfirmed";
      }
    } catch (e) {
      reason = safe(e);
    }
  const row = {
    ...s,
    boundaryValid,
    success,
    reason: reason || null,
    infra,
    claimed,
    trial,
    meta: a.meta,
    submission: hash(a),
    freeze: hash(p),
    utility:
      success && trial?.measurement.speed && !["T6", "T8"].includes(t.id)
        ? Math.log2(trial.measurement.speed.estimate)
        : 0,
  };
  if (!infra) record(dest, row);
  else save(dir + "/infra/" + id() + ".json", row);
  return row;
}
export async function evaluate(command: string, v: any) {
  const dir = z.string().min(1).parse(v.dir);
  if (command === "prepare") return prepare(dir, v);
  const p = frozen(dir + "/freeze.json"),
    sessions: Session[] = p.sessions;
  if (command === "report") {
    const rows = sessions.flatMap((s) => {
      const f = dir + "/grades/" + s.session + ".json";
      return existsSync(f) ? [frozen(f)] : [];
    });
    return evaluationReport(dir, p, rows);
  }
  const selected = sessions.filter(
    (s) => s.session === v.session || (!v.session && command === "judge"),
  );
  check(selected.length);
  if (command === "ingest") return ingest(dir, selected[0], v.file);
  check(command === "judge");
  const results = [];
  for (const s of selected) {
    if (
      !["fake", "pilot"].includes(p.stage) &&
      !existsSync(dir + "/submissions/" + s.session + ".json")
    )
      continue;
    const r = await judge(dir, p, s);
    results.push({ session: s.session, success: r.success, reason: r.reason });
    if (r.infra) break;
  }
  return results;
}

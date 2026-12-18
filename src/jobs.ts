import { checks } from "./checks.js";
import { validate, edges } from "./rewrite.js";
import {
  existsSync,
  readdirSync,
  mkdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, cpus, totalmem } from "node:os";
import {
  id,
  hash,
  armDigest,
  load,
  save,
  labInfo,
  home,
  name,
  cap,
  fixture,
  check,
  candidateSchema,
  version,
  sql,
  type Candidate,
} from "./core.js";
import {
  schedule,
  score,
  resolvePolicy,
  writeLength,
  calibrationBand,
  type Limits,
  type WorkloadProfile,
  modeSchema,
  type Mode,
  type Metrics,
} from "./stats.js";
import {
  image,
  verify,
  using,
  type Lab,
  resources,
  verifyLimits,
} from "./postgres.js";
import { arm, ids } from "./measure.js";
import { workload, shares, type Case } from "./workload.js";
export const run = (e: string) => "runs/" + name.parse(e),
  jobPath = (j: string) => home + "/jobs/" + name.parse(j) + ".json";
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
export async function locked<T>(lab: string, fn: () => Promise<T>) {
  const path = home + "/" + name.parse(lab) + ".lock";
  mkdirSync(home, { recursive: true });
  if (existsSync(path)) {
    let owner;
    try {
      owner = Number(load(path));
    } catch {
      throw Error("LAB_BUSY");
    }
    if (owner && !alive(owner)) {
      // Never remove a successor's lock following stale-owner recovery.
      const tomb = path + "." + owner;
      try {
        writeFileSync(tomb, String(process.pid), { flag: "wx" });
      } catch {
        throw Error("LAB_BUSY");
      }
      try {
        if (existsSync(path) && Number(load(path)) === owner) unlinkSync(path);
      } finally {
        unlinkSync(tomb);
      }
    }
  }
  try {
    writeFileSync(path, String(process.pid), { flag: "wx" });
  } catch {
    throw Error("LAB_BUSY");
  }
  try {
    return await fn();
  } finally {
    unlinkSync(path);
  }
}
export function ready(lab: string): Lab {
  const l = labInfo(lab);
  check(
    l.status === "ready" && Date.now() - l.created < 86400000,
    "LAB_EXPIRED",
  );
  verify(l);
  return l;
}
export function experiment(
  lab: string,
  seed = 42,
  limits?: Limits,
  weights = shares,
  hidden: Case[] = [],
  profile?: WorkloadProfile,
  confirmationWrites = hidden.length ? 100 : writeLength(),
) {
  const policy = resolvePolicy(profile, limits);
  check(
    confirmationWrites === 100 || confirmationWrites === 500,
    "INVALID_SPEC",
  );
  const l = ready(lab),
    experimentId = id(),
    dir = run(experimentId);
  verifyLimits(l);
  const manifest = {
    host: { model: cpus()[0]?.model, cpus: cpus().length, memory: totalmem() },
    version: 3,
    tool: version,
    lab,
    created: l.created,
    sourceManifest:
      l.fixture === "tlc-2024-01"
        ? JSON.parse(fixture("tlc-2024-01/manifest.json"))
        : null,
    schema: hash(fixture("schema.sql")),
    edgeSource: hash(fixture("tiny/load.sql")),
    fixture: l.fixture,
    indexed: l.indexed,
    meta: l.meta,
    seed,
    ...policy,
    confirmationWrites,
    calibrationBand,
    weights,
    hidden,
    cap,
    image,
    arch: arch(),
    os: platform(),
    node: process.version,
    ...resources(l.profile),
    workload: hash(workload),
    sql: hash(sql),
  };
  save(dir + "/manifest.json", manifest);
  save(dir + "/workload.json", workload);
  mkdirSync(dir + "/candidates");
  return {
    experimentId,
    baseline: hash(manifest),
    remaining: cap.candidates,
    ...policy,
    confirmationWrites,
  };
}
export async function submit(experimentId: string, input: unknown, mode: Mode) {
  const dir = run(experimentId),
    m = load(dir + "/manifest.json"),
    l = ready(m.lab),
    spec = candidateSchema.parse(input);
  modeSchema.parse(mode);
  verifyLimits(l);
  await validate(spec);
  check(
    m.version === 3 &&
      [100, 500].includes(m.confirmationWrites) &&
      hash(m.calibrationBand) === hash(calibrationBand) &&
      m.profile === resources(l.profile).profile &&
      m.cpu === resources(l.profile).cpu &&
      m.memory === resources(l.profile).memory &&
      m.arch === arch() &&
      m.os === platform() &&
      l.created === m.created &&
      hash(l.meta) === hash(m.meta) &&
      m.workload === hash(workload) &&
      hash(cap) === hash(m.cap) &&
      m.node === process.version &&
      m.image === image &&
      m.schema === hash(fixture("schema.sql")) &&
      m.edgeSource === hash(fixture("tiny/load.sql")),
    "SOURCE_MISMATCH",
  );
  check(
    (mode === "smoke") === (l.fixture !== "tlc-2024-01"),
    "INVALID_SPEC fixture mode",
  );
  check(spec.indexes.length <= m.limits.maxIndexes, "BUDGET");
  spec.indexes.sort((a, b) => hash(a).localeCompare(hash(b)));
  const prior = readdirSync(dir + "/candidates").map((k) =>
    load(dir + "/candidates/" + k + "/job.json"),
  );
  const fingerprint = hash(spec),
    old = prior.find((p) => p.fingerprint === fingerprint && p.mode === mode);
  if (
    old &&
    ["smoke", "scout"].includes(mode) &&
    ["complete", "queued", "preparing", "validating", "measuring"].includes(
      load(jobPath(old.jobId)).state,
    )
  )
    return { ...old, duplicate: true };
  check(
    new Set([...prior.map((p) => p.fingerprint), fingerprint]).size <=
      cap.candidates,
    "BUDGET",
  );
  const jobId = id(),
    candidateId = id(),
    path = dir + "/candidates/" + candidateId;
  const job = {
    jobId,
    experimentId,
    candidateId,
    remaining:
      cap.candidates -
      new Set([...prior.map((p) => p.fingerprint), fingerprint]).size,
    mode,
    fingerprint,
    manifest: hash(m),
    state: "queued",
    started: Date.now(),
    pid: process.pid,
  };
  save(path + "/spec.json", spec);
  save(path + "/job.json", job);
  save(jobPath(jobId), job);
  return job;
}
export const empty: Candidate = { indexes: [], rewrites: {} };
export async function execute(job: any, signal?: AbortSignal) {
  const { experimentId: e, candidateId, jobId, mode } = job,
    dir = run(e),
    path = dir + "/candidates/" + candidateId,
    m = load(dir + "/manifest.json"),
    spec: Candidate = load(path + "/spec.json");
  const phase = (state: string, detail = {}) => {
    const elapsedMs = Date.now() - job.started;
    job.history ??= [{ state: "queued", elapsedMs: 0 }];
    job.history.push({ state, elapsedMs, ...detail });
    Object.assign(job, { state, elapsedMs, ...detail });
    save(jobPath(jobId), job);
    save(path + "/job.json", job);
  };
  function guard() {
    check(
      !signal?.aborted && !existsSync(jobPath(jobId) + ".cancel"),
      "CANCELLED",
    );
    check(Date.now() - job.started < cap.wall, "TIMEOUT");
  }
  let watchdog: ReturnType<typeof setInterval> | undefined;
  try {
    phase("preparing");
    const l = ready(m.lab);
    guard();
    check(
      hash(m) === job.manifest && hash(spec) === job.fingerprint,
      "SOURCE_MISMATCH",
    );
    watchdog = setInterval(() => {
      try {
        guard();
      } catch {
        void using(l, "postgres", async (c) => {
          await c.query(
            "SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname='trial' AND state='active'",
          );
        }).catch(() => {});
      }
    }, 500);
    if (m.hidden.length)
      Object.assign(
        l.meta.checks,
        await using(l, "base", (c) => checks(c, sql, m.hidden)),
      );
    const plans = schedule(
      m.seed,
      mode,
      m.hidden.length ? m.hidden : undefined,
      m.confirmationWrites,
    );
    const keys = await ids(l, plans[0].writes);
    save(path + "/schedule.json", { plans, keys });
    save(path + "/manifest.json", {
      experiment: job.manifest,
      candidate: job.fingerprint,
      schedule: hash({ plans, keys }),
      mode,
    });
    save(dir + "/schedule.json", { latest: candidateId, plans });
    phase("validating");
    await validate(spec);
    await edges(l, spec, path);
    save(path + "/checks.expected.json", l.meta.checks);
    const pairs: Record<string, Metrics>[] = [];
    for (const [i, p] of plans.entries()) {
      const pair: Record<string, Metrics> = {};
      for (const label of p.order) {
        guard();
        phase("measuring", { pair: i + 1, arm: label, pairs: plans.length });
        pair[label] = await arm(
          l,
          path + "/trials/" + i + "/" + label,
          label,
          label === "A" ? empty : spec,
          p,
          keys,
          guard,
          m.weights,
          m.hidden,
          m.limits.maxAddedBytes,
        );
      }
      pairs.push(pair);
    }
    guard();
    const evidence = {
      edges: hash(load(path + "/edges.json")),
      checks: hash(l.meta.checks),
      arms: plans.map((p, i) =>
        Object.fromEntries(
          [...p.order].map((label) => {
            return [label, armDigest(path + "/trials/" + i + "/" + label)];
          }),
        ),
      ),
    };
    save(path + "/evidence.json", evidence);
    job.evidence = hash(evidence);
    const summary = {
      candidateId,
      mode,
      ...score(pairs, m.limits, m.seed, spec),
    };
    save(path + "/summary.json", summary);
    phase("complete", { outcome: summary.outcome });
    return summary;
  } catch (err: any) {
    let error = String(err.message);
    if (err.code === "57014") error = "TIMEOUT";
    try {
      guard();
    } catch (x: any) {
      error = x.message;
    }
    if (
      !/^(CASE_MISMATCH|CANCELLED|BUDGET|TIMEOUT|SOURCE_MISMATCH|CLEANUP_PENDING|LAB_EXPIRED|UNSUPPORTED_SQL)/.test(
        error,
      )
    )
      error = "FAILED " + (err.code || "infrastructure");
    const summary = {
      candidateId,
      mode,
      outcome: /^(CASE_MISMATCH|BUDGET storage)/.test(error)
        ? "rejected"
        : "failed",
      reasons: [error],
    };
    save(path + "/summary.json", summary);
    phase(error === "CANCELLED" ? "cancelled" : "failed", {
      error,
      outcome: summary.outcome,
    });
    return summary;
  } finally {
    clearInterval(watchdog);
  }
}

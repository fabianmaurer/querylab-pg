import { existsSync, readdirSync } from "node:fs";
import {
  read,
  armDigest,
  check,
  hash,
  name,
  load,
  save,
  render,
  sql,
  type Candidate,
} from "./core.js";
import { run } from "./jobs.js";
import { score, stats, mean, schedule } from "./stats.js";
import { writeDiagnostics, writeProfile } from "./writes.js";
import {
  reliability,
  tradeoffs,
  floorChecks,
  tradeoffMarkdown,
} from "./tradeoffs.js";
export function directory(e: string, k: string) {
  return run(e) + "/candidates/" + name.parse(k);
}
function verifyMetrics(
  path: string,
  label: string,
  plan: any,
  target: Record<string, number>,
) {
  const metrics = load(path + "/metrics.json");
  const observations = read(path + "/timings.ndjson")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  check(
    observations.length === plan.reads.length + 5 + plan.writes,
    "SOURCE_MISMATCH",
  );
  const samples: Record<string, number[]> = {},
    batches: number[] = [];
  for (const [i, row] of observations.entries()) {
    check(row.arm === label && row.error === null, "SOURCE_MISMATCH");
    if (i < plan.reads.length) {
      const t = plan.reads[i];
      check(
        t.key === row.case &&
          t.q === row.query &&
          t.block === row.block &&
          row.us > 0,
        "SOURCE_MISMATCH",
      );
      if (t.block)
        for (const k of [t.q, t.key]) (samples[k] ??= []).push(row.us / 1000);
    } else {
      check(
        row.batch === i - plan.reads.length &&
          row.ms > 0 &&
          row.warm === row.batch < 5,
        "SOURCE_MISMATCH",
      );
      if (!row.warm) batches.push(row.ms);
    }
  }
  const groups = Object.fromEntries(
    Object.entries(samples).map(([k, a]) => [k, stats(a)]),
  );
  const weighted =
    Object.entries(target).reduce((s, [q, w]) => s + w * groups[q].mean, 0) /
    Object.values(target).reduce((s, w) => s + w, 0);
  check(
    hash(groups) === hash(metrics.groups) &&
      hash(stats(batches)) === hash(metrics.batchMs) &&
      weighted === metrics.weightedMs &&
      200000 / mean(batches) === metrics.rowsSec &&
      metrics.added ===
        metrics.builds.reduce((s: number, b: any) => s + b.bytes, 0),
    "SOURCE_MISMATCH",
  );
  return {
    ...metrics,
    profile: writeProfile(observations.slice(plan.reads.length + 5)),
  };
}
function summary(e: string, k: string) {
  const path = directory(e, k),
    m = load(run(e) + "/manifest.json"),
    job = load(path + "/job.json"),
    spec = load(path + "/spec.json");
  check(
    hash(m) === job.manifest && hash(spec) === job.fingerprint,
    "SOURCE_MISMATCH",
  );
  const stored = load(path + "/summary.json");
  check(
    stored.speed ||
      (!job.evidence && ["failed", "rejected"].includes(stored.outcome)),
    "SOURCE_MISMATCH",
  );
  if (existsSync(path + "/manifest.json")) {
    const fm = load(path + "/manifest.json");
    check(
      fm.experiment === hash(m) &&
        fm.candidate === hash(spec) &&
        fm.mode === stored.mode &&
        fm.schedule === hash(load(path + "/schedule.json")),
      "SOURCE_MISMATCH",
    );
  }
  if (stored.speed) {
    const expected = load(path + "/schedule.json").plans;
    check(
      expected.length === stored.speed.pairs.length &&
        job.mode === stored.mode &&
        k === stored.candidateId,
      "SOURCE_MISMATCH",
    );
    const evidence = m.version >= 2 ? load(path + "/evidence.json") : null;
    if (m.version >= 2) {
      const edges = load(path + "/edges.json"),
        checks = load(path + "/checks.expected.json");
      check(
        existsSync(path + "/manifest.json") &&
          job.state === "complete" &&
          hash(evidence) === job.evidence &&
          hash(expected) ===
            hash(
              schedule(
                m.seed,
                job.mode,
                m.hidden.length ? m.hidden : undefined,
                m.confirmationWrites,
              ),
            ) &&
          hash(load(run(e) + "/workload.json")) === m.workload &&
          hash(edges) === evidence.edges &&
          hash(edges.actual) === hash(edges.expected) &&
          hash(checks) === evidence.checks,
        "SOURCE_MISMATCH",
      );
    }
    for (const [i] of expected.entries()) {
      const a = load(path + "/trials/" + i + "/A/checks.json"),
        b = load(path + "/trials/" + i + "/B/checks.json");
      if (evidence) {
        for (const label of ["A", "B"]) {
          check(
            armDigest(path + "/trials/" + i + "/" + label) ===
              evidence.arms[i][label],
            "SOURCE_MISMATCH",
          );
        }
        check(hash(a) === evidence.checks, "CASE_MISMATCH");
      }
      check(
        hash(a) === hash(b) &&
          Object.keys(m.meta.checks).every(
            (k) => hash(a[k]) === hash(m.meta.checks[k]),
          ),
        "CASE_MISMATCH",
      );
    }
    const pairs = expected.map((_: unknown, i: number) =>
      Object.fromEntries(
        ["A", "B"].map((a) => [
          a,
          verifyMetrics(
            path + "/trials/" + i + "/" + a,
            a,
            expected[i],
            m.weights,
          ),
        ]),
      ),
    );
    check(
      hash({
        ...score(pairs, m.limits, m.seed, spec),
        mode: job.mode,
        candidateId: k,
      }) === hash(stored),
      "SOURCE_MISMATCH",
    );
    stored.writes = writeDiagnostics(
      pairs,
      expected.map((p: { order: string }) => p.order),
    );
  }
  return stored;
}
export function compare(e: string, selected?: string[]) {
  const dir = run(e),
    m = load(dir + "/manifest.json");
  const all = readdirSync(dir + "/candidates")
    .filter((k) => existsSync(directory(e, k) + "/summary.json"))
    .map((k) => summary(e, k));
  if (selected)
    check(
      selected.every((k) => all.some((r) => r.candidateId === k)),
      "INVALID_SPEC",
    );
  const calibration = reliability(all, m.version >= 3);
  const noise = calibration.blocks;
  const rows = all
    .filter((r) => !selected || selected.includes(r.candidateId))
    .sort(
      (a, b) =>
        Number(b.outcome === "confirmed") - Number(a.outcome === "confirmed") ||
        (b.speed?.estimate || 0) - (a.speed?.estimate || 0) ||
        a.added - b.added ||
        a.changes - b.changes ||
        a.candidateId.localeCompare(b.candidateId),
    );
  const calibrated = calibration.status !== "pending";
  // Match measured follow-ups by the normalized change, even in a filtered view.
  const followUps: Record<string, string[]> = {};
  if (rows.some((r) => r.mode === "scout")) {
    const fingerprint = (r: { candidateId: string }) =>
      load(directory(e, r.candidateId) + "/job.json").fingerprint;
    const measured = all
      .filter(
        (r) => r.speed && ["screen", "confirm", "extended"].includes(r.mode),
      )
      .map((r) => ({ id: r.candidateId, key: fingerprint(r) }));
    for (const scout of rows.filter((r) => r.mode === "scout")) {
      const key = fingerprint(scout);
      const ids = measured.filter((v) => v.key === key).map((v) => v.id);
      if (ids.length) followUps[scout.candidateId] = ids;
    }
  }
  const winner =
    calibrated && !noise && rows.find((r) => r.outcome === "confirmed");
  const decision = winner ? winner.candidateId : "keep";
  const frontiers = tradeoffs(rows),
    writeFloorChecks = floorChecks(rows);
  const workloadProfile =
    m.workloadProfile ??
    (m.limits.minWriteRatio === 0.9 ? "balanced" : "custom");
  const comparison = {
    version: 2,
    workloadProfile,
    minWriteRatio: m.limits.minWriteRatio,
    confirmationWrites: m.confirmationWrites ?? 100,
    ...(Object.keys(followUps).length ? { followUps } : {}),
    calibration,
    frontiers,
    writeFloorChecks,
    experimentId: e,
    decision,
    noise,
    calibrated,
    alternatives: ["keep", ...rows.map(({ writes: _, ...row }) => row)],
  };
  const fmt = (x: any) =>
    x?.pairs.length === 2
      ? x.estimate.toFixed(3) +
        " (screen pairs " +
        x.pairs.map((v: number) => v.toFixed(3)).join(", ") +
        ")"
      : x?.pairs.length === 1
        ? x.estimate.toFixed(3) + " (one pair)"
        : x
          ? x.estimate.toFixed(3) +
            " [" +
            x.low.toFixed(3) +
            ", " +
            x.high.toFixed(3) +
            "]"
          : "—";
  if (!selected) {
    save(
      dir + "/writes.json",
      Object.fromEntries(
        rows.filter((r) => r.writes).map((r) => [r.candidateId, r.writes]),
      ),
    );
    save(dir + "/comparison.json", comparison);
    save(
      dir + "/report.md",
      [
        "# QueryLab comparison",
        "",
        "Recommended option **" +
          decision +
          "**." +
          (noise ? " Noisy unchanged control. Repeat on a quiet host." : ""),
        "",
        "Workload profile **" +
          workloadProfile +
          "** requires at least " +
          Number((m.limits.minWriteRatio * 100).toFixed(4)) +
          "% of baseline writes. Screening and confirmation use " +
          (m.confirmationWrites ?? 100) +
          " measured batches per arm. A scout uses only 20. Recheck promising write-only misses with screen. Two opposite-order pairs are exploratory and cannot qualify a change.",
        "",
        "Calibration **" +
          calibration.status +
          "**. A/A write guard " +
          calibration.writeGuard +
          "." +
          (calibration.reasons.length
            ? " " + calibration.reasons.join(". ") + "."
            : "") +
          (m.version < 3 ? " Historical decision rules retained." : ""),
        "",
        "Fixture " +
          m.fixture +
          ", profile " +
          (m.profile ?? "reference") +
          " (" +
          m.cpu +
          " CPU, " +
          m.memory / 2 ** 20 +
          " MiB)" +
          ", seed " +
          m.seed +
          ". Lower latency is better. Ratios show paired geometric means and descriptive 95% intervals.",
        "",
        "| Candidate | Mode | Outcome | Read speedup | Write ratio | Added bytes | Reason |",
        "|---|---|---|---|---|---:|---|",
        ...rows.map((r) =>
          [
            "",
            r.candidateId,
            r.mode,
            r.outcome,
            fmt(r.speed),
            fmt(r.write),
            r.added ?? "—",
            r.reasons.join(", ") ||
              (decision === r.candidateId
                ? "selected"
                : noise
                  ? "noisy control"
                  : !calibrated
                    ? "full calibration pending"
                    : "ranked lower"),
            "",
          ].join("|"),
        ),
        "",
        "Warm cache, serial pairs on one host. No global cache flush. Confirmation uses six pairs and extended runs use twelve. Intervals are descriptive. p95 below 100 samples is exploratory. Results cover these cases only. Writes use a single synchronous client. Check raw timings and plans before deployment. Index builds may block writes. Review locks, storage, rollback and deployment strategy separately.",
        "",
        ...tradeoffMarkdown(frontiers, writeFloorChecks),
        "## Write variability",
        "",
        "Mean client milliseconds per transaction, baseline → candidate. Overhead includes BEGIN, COMMIT and client work outside both statements. AB and BA show throughput ratios by order. See writes.json for batch tails and phase breakdowns.",
        "",
        "| Candidate | Insert | Update | Overhead | AB | BA | Ratio range |",
        "|---|---:|---:|---:|---:|---:|---:|",
        ...rows
          .filter((r) => r.writes)
          .map((r) => {
            const w = r.writes;
            const phase = (k: string) =>
              w.baselineMs[k].toFixed(3) + " → " + w.candidateMs[k].toFixed(3);
            return [
              "",
              r.candidateId,
              phase("insert"),
              phase("update"),
              phase("overhead"),
              w.ab?.toFixed(3) ?? "—",
              w.ba?.toFixed(3) ?? "—",
              w.min.toFixed(3) + "–" + w.max.toFixed(3),
              "",
            ].join("|");
          }),
        "",
        "## Trial order and setup",
        ...rows.flatMap((r) =>
          r.speed
            ? [
                ...load(
                  directory(e, r.candidateId) + "/schedule.json",
                ).plans.map((p: any, i: number) => {
                  const a = load(
                      directory(e, r.candidateId) +
                        "/trials/" +
                        i +
                        "/A/metrics.json",
                    ),
                    b = load(
                      directory(e, r.candidateId) +
                        "/trials/" +
                        i +
                        "/B/metrics.json",
                    );
                  return (
                    "- " +
                    r.candidateId +
                    " pair " +
                    (i + 1) +
                    " " +
                    p.order +
                    " speedup " +
                    r.speed.pairs[i].toFixed(3) +
                    " · setup ms A/B " +
                    (a.setupMs?.toFixed(1) ?? "unavailable") +
                    "/" +
                    (b.setupMs?.toFixed(1) ?? "unavailable") +
                    " · total ms " +
                    (a.totalMs + b.totalMs).toFixed(1)
                  );
                }),
              ]
            : [],
        ),
        "## Reproduce",
        "Set QUERYLAB_WRITE_BATCHES=" +
          (m.confirmationWrites ?? 100) +
          " before creating a new experiment.",
        "For a stopped lab use `node dist/cli.js lab recreate --experiment " +
          e +
          "` instead of the experiment creation command below. Replace EXP with the new ID. Stop the lab after testing.",
        "~~~sh",
        "node dist/cli.js experiment create --lab " +
          m.lab +
          " --workload mixed --seed " +
          m.seed +
          " --profile " +
          workloadProfile +
          " --limits " +
          dir +
          "/limits.json",
        ...[...rows]
          .sort(
            (a, b) =>
              load(directory(e, a.candidateId) + "/job.json").started -
              load(directory(e, b.candidateId) + "/job.json").started,
          )
          .map(
            (r) =>
              "node dist/cli.js candidate run --experiment EXP --mode " +
              r.mode +
              " --file " +
              directory(e, r.candidateId) +
              "/spec.json",
          ),
        "~~~",
        ...rows.flatMap((r) => [
          "## " + r.candidateId,
          "| Query or case | Baseline ms | Candidate ms | Change ms |",
          "|---|---:|---:|---:|",
          ...Object.entries(r.queries || {}).map(
            ([k, v]: [string, any]) =>
              "|" +
              k +
              "|" +
              [v.baselineMs, v.candidateMs, v.deltaMs]
                .map((x) => x.toFixed(3))
                .join("|") +
              "|",
          ),
          "",
        ]),
      ].join("\n"),
    );
    save(dir + "/limits.json", m.limits);
  }
  return comparison;
}
export function proposal(e: string, k: string) {
  const path = directory(e, k),
    r = summary(e, k),
    spec: Candidate = load(path + "/spec.json"),
    dir = run(e) + "/proposal/" + k;
  check(
    r.speed && ["confirmed", "provisional", "inconclusive"].includes(r.outcome),
    "INVALID_SPEC cannot export failed or rejected candidate",
  );
  const status = compare(e).decision === k ? "confirmed" : "UNCONFIRMED",
    header =
      "-- REVIEW ONLY " +
      status +
      ". Index builds may block writes. Review deployment and locks.\n";
  save(
    dir + "/forward.sql",
    header + spec.indexes.map((i) => render(i).sql).join("\n"),
  );
  save(
    dir + "/rollback.sql",
    header +
      spec.indexes
        .map((i) => 'DROP INDEX "bench"."' + render(i).n + '";')
        .reverse()
        .join("\n"),
  );
  for (const [q, text] of Object.entries(spec.rewrites)) {
    save(dir + "/" + q + ".original.sql", sql[q]);
    save(dir + "/" + q + ".replacement.sql", text);
  }
  return { status, artifacts: readdirSync(dir).map((f) => dir + "/" + f) };
}
export function planSummary(doc: any) {
  let scans: any[] = [];
  function walk(p: any) {
    scans.push({
      node: p["Node Type"],
      index: p["Index Name"],
      rows: p["Actual Rows"],
      estimate: p["Plan Rows"],
      error: p["Actual Rows"] - p["Plan Rows"],
      hits: p["Shared Hit Blocks"],
      reads: p["Shared Read Blocks"],
      spill: p["Temp Written Blocks"],
    });
    p.Plans?.forEach(walk);
  }
  walk(doc.Plan);
  return {
    scans: scans.slice(0, 12),
    planningMs: doc["Planning Time"],
    executionMs: doc["Execution Time"],
  };
}

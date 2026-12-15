import { existsSync, readdirSync } from "node:fs";
import { hash, save, load, check } from "./core.js";
import { random, quant, mean } from "./stats.js";
const control = (r: any) => ["T6", "T8"].includes(r.task);
const rate = (rows: any[]) =>
  rows.length ? rows.filter((r) => r.success).length / rows.length : 0;
const incorrect = (r: any) => r.claimed && /CASE_MISMATCH/.test(r.reason || "");
function coverage(rows: any[], field: string) {
  const a = rows.map((r) => r.meta?.[field]).filter(Number.isFinite);
  return { n: a.length, total: a.length ? a.reduce((s, n) => s + n, 0) : null };
}
export function evaluationReport(dir: string, p: any, rows: any[]) {
  const restricted = (r: any) =>
    r.success ? (r.meta?.seconds ?? p.seconds) : p.seconds;
  const focused = !!p.cfg.focusedSeconds;
  check(
    rows.every((r) => r.freeze === hash(p)),
    "SOURCE_MISMATCH",
  );
  const excluded: string[] = p.labs.exploratory || [];
  const eligible = (r: any) => !control(r) && !excluded.includes(r.task);
  const pending = p.sessions.length - rows.length,
    arms =
      p.stage === "pilot"
        ? ["control", "reference"]
        : focused
          ? ["A", "C"]
          : p.cfg.postgresPro
            ? ["A", "C", "D"]
            : ["A", "B", "C"];
  const taskTable: string[] = [];
  if (p.stage === "smoke" || p.stage === "fake") {
    taskTable.push(
      "## Harness checks",
      "Each cell shows the judged result and elapsed seconds. Exploratory tasks and controls are excluded from optimization totals. These sessions cannot establish an interface advantage.",
      focused
        ? "| Task | Role | A · Standard | C · QueryLab MCP |"
        : p.cfg.postgresPro
          ? "| Task | Role | A · Standard | C · QueryLab MCP | D · Postgres MCP Pro |"
          : "| Task | Role | A · Standard | B · CLI | C · MCP |",
      focused ? "|---|---|---|---|" : "|---|---|---|---|---|",
    );
    for (const task of [
      ...new Set<string>(p.sessions.map((s: any) => s.task)),
    ].sort()) {
      const role = control({ task })
        ? "Control"
        : excluded.includes(task)
          ? "Exploratory"
          : "Optimization";
      const cells = arms.map((arm) => {
        const row = rows.find((r) => r.task === task && r.arm === arm);
        if (!row) return "Pending";
        const result = row.success
          ? "Pass"
          : row.reason === "keep"
            ? "Keep"
            : "Fail";
        return (
          result +
          " · " +
          (row.meta?.seconds == null
            ? "time unavailable"
            : row.meta.seconds + " s")
        );
      });
      taskTable.push(["", task, role, ...cells, ""].join("|"));
    }
  }
  const stats = arms.map((arm) => {
    const a = rows.filter((r) => r.arm === arm),
      opts = a.filter(eligible),
      controls = a.filter(control);
    return {
      arm,
      n: opts.length,
      success: opts.filter((r) => r.success).length,
      controlN: controls.length,
      controls: controls.filter((r) => r.success).length,
      invalid: a.filter((r) =>
        /INVALID_SPEC|missing|UNSUPPORTED|BUDGET/.test(r.reason),
      ).length,
      medianCapped: opts.length ? quant(opts.map(restricted), 0.5) : null,
      meanUtility: opts.length ? mean(opts.map((r) => r.utility)) : null,
      incorrectClaims: a.filter(incorrect).length,
      calls: coverage(a, "calls"),
      failures: Object.fromEntries(
        Object.entries(
          Object.groupBy(
            a.filter((r) => !r.success),
            (r) => r.reason || "unknown",
          ),
        ).map(([k, v]) => [k, v!.length]),
      ),
      tokens: coverage(a, "tokens"),
      cost: coverage(a, "cost"),
      dbSeconds: coverage(a, "dbSeconds"),
      tested: coverage(a, "tested"),
      judgingSeconds: a.reduce(
        (s, r) => s + (r.trial && !r.trial.reused ? r.trial.judgeSeconds : 0),
        0,
      ),
    };
  });
  const contrasts =
    p.stage === "pilot" || pending || !rows.some(eligible)
      ? []
      : [
          ["C", "A"],
          ["C", p.cfg.postgresPro ? "D" : "B"],
          [p.cfg.postgresPro ? "D" : "B", "A"],
        ]
          .filter(([x, y]) => arms.includes(x) && arms.includes(y))
          .map(([x, y]) => {
            const a = rows.filter((r) => r.arm === x && eligible(r)),
              b = a.map((r) =>
                rows.find(
                  (s) => s.task === r.task && s.rep === r.rep && s.arm === y,
                ),
              );
            const delta = 100 * (rate(a) - rate(b)),
              savings =
                1 -
                mean(a.map(restricted)) /
                  Math.max(0.000001, mean(b.map(restricted)));
            const ids = [...new Set(a.map((r) => r.task))],
              rng = random(p.cfg.seed);
            const byTask = ids.map(
              (t) =>
                rate(a.filter((r) => r.task === t)) -
                rate(b.filter((r) => r.task === t)),
            );
            const boot = Array.from(
              { length: 10000 },
              () =>
                100 *
                mean(ids.map(() => byTask[Math.floor(rng() * ids.length)])),
            );
            const wins = a.filter((r, i) => r.success && !b[i].success).length,
              losses = a.filter((r, i) => !r.success && b[i].success).length;
            return {
              x,
              y,
              percentagePoints: delta,
              clusters: ids.length,
              interval: [quant(boot, 0.025), quant(boot, 0.975)],
              wins,
              losses,
              ties: a.length - wins - losses,
              restrictedTimeSavings: savings,
              thresholdMet:
                p.stage === "main" &&
                (delta >= 15 || (delta >= 0 && savings >= 0.25)) &&
                a.filter(incorrect).length <= b.filter(incorrect).length,
            };
          });
  const infra = existsSync(dir + "/infra")
    ? readdirSync(dir + "/infra").map((f) => load(dir + "/infra/" + f))
    : [];
  const exploratory =
    p.stage === "pilot"
      ? p.tasks
          .filter(
            (t: any) =>
              !control({ task: t.id }) &&
              !rows.some((r) => r.task === t.id && r.success),
          )
          .map((t: any) => t.id)
      : excluded;
  const report = {
    stage: p.stage,
    freeze: hash(p),
    pending,
    stats,
    contrasts,
    exploratory,
    infra,
    deviations: p.cfg.deviations,
    rows,
  };
  save(dir + "/report.json", report);
  save(
    dir + "/report.md",
    [
      "# QueryLab " + p.stage,
      "Pending sessions " +
        pending +
        ". " +
        (p.stage === "fake"
          ? "Simulated harness results only."
          : p.stage === "main"
            ? "Single dataset. Intervals cluster by task and are descriptive."
            : p.stage === "smoke"
              ? "Harness check only."
              : "Pilot only. No product claims."),
      ...taskTable,
      "Exploratory tasks " + exploratory.join(", "),
      "| Arm | Success | Controls | Invalid | Median capped s | Tokens | Utility |",
      "|---|---|---|---|---|---|---|",
      ...stats.map((s) =>
        [
          "",
          s.arm,
          s.n ? s.success + "/" + s.n : "No eligible results",
          s.controls + "/" + s.controlN,
          s.invalid,
          s.medianCapped,
          s.tokens.total ?? "unavailable",
          s.meanUtility,
          "",
        ].join("|"),
      ),
      "",
      "## Contrasts",
      ...contrasts.map(
        (c) =>
          c.x +
          " minus " +
          c.y +
          " " +
          c.percentagePoints.toFixed(1) +
          " pp [" +
          c.interval.map((n) => n.toFixed(1)).join(", ") +
          "] over " +
          c.clusters +
          " tasks. Wins/ties/losses " +
          [c.wins, c.ties, c.losses].join("/"),
      ),
      "## Deviations",
      ...p.cfg.deviations,
      "## Sessions",
      ...rows.map(
        (r) =>
          "- " +
          r.task +
          " " +
          r.arm +
          " " +
          r.rep +
          " " +
          (r.reason || "pass") +
          " · " +
          (r.meta?.seconds ?? "unknown") +
          " s, cost " +
          (r.meta?.cost ?? "unknown"),
      ),
      "Full measurements, missing telemetry, retries and audit hashes are in report.json.",
    ]
      .join("\n\n")
      .replaceAll("|\n\n|", "|\n|"),
  );
  return { stage: p.stage, pending, stats, contrasts, exploratory };
}

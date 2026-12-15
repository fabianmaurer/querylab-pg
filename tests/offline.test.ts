import { test, expect } from "vitest";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
const cli = resolve("dist/cli.js");
test("doctor reports local capacity or recovery instructions", () => {
  let p = spawnSync(process.execPath, [cli, "doctor"], { encoding: "utf8" });
  expect(p.stdout + p.stderr).toMatch(/imageReady|Docker|Requires/);
}, 30000);
test("frozen harness keeps invalid, missing, timed out and unchanged answers and reuses blinded results", () => {
  const dir = mkdtempSync(join(tmpdir(), "campaign test "));
  const run = (op: string, ...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, "eval", op, "--dir", dir, ...args], {
        encoding: "utf8",
      }),
    );
  const f = run("prepare", "--stage", "fake");
  expect(f.count).toBe(24);
  expect(run("report").pending).toBe(24);
  expect(readFileSync(join(dir, "report.md"), "utf8")).toContain(
    "|T1|Optimization|Pending|Pending|Pending|",
  );
  const rehearsal = f.sessions.find(
    (s: any) => s.task === "T5" && s.arm === "A",
  );
  writeFileSync(
    join(dir, "audit.json"),
    readFileSync("eval/audit.example.json"),
  );
  writeFileSync(join(dir, "evidence.md"), "Dry run only");
  writeFileSync(
    join(dir, "solution.json"),
    JSON.stringify({
      candidate: { indexes: [], rewrites: {} },
      decision: "keep",
      confidence: 0.6,
      evidence: ["run unchanged"],
      tradeoffs: "avoids storage",
    }),
  );
  run("ingest", "--session", rehearsal.session, "--file", dir);
  const keep = JSON.parse(readFileSync(join(dir, "solution.json"), "utf8"));
  for (const s of f.sessions.filter((s: any) => s.task === "T8")) {
    const pickup =
      s.arm === "A"
        ? "2024-01-15T23:59:59.999999"
        : s.arm === "B"
          ? "2024-01-14T23:59:59"
          : "2024-01-15T24:61:00";
    writeFileSync(
      join(dir, "solution.json"),
      JSON.stringify({
        ...keep,
        boundary: {
          start: "2024-01-08",
          end: "2024-01-15",
          pay: 4,
          pickup,
          expected: "excluded",
          offered: "included",
        },
      }),
    );
    run("ingest", "--session", s.session, "--file", dir);
  }
  const first = run("judge");
  expect(first.find((r: any) => r.session === rehearsal.session).reason).toBe(
    "keep",
  );
  expect(run("judge")).toEqual(first);
  const report = run("report");
  expect(report.pending).toBe(0);
  const markdown = readFileSync(join(dir, "report.md"), "utf8");
  expect(markdown).toContain("|T5|Optimization|Keep");
  expect(markdown).toContain("|T6|Control|Pass");
  expect(markdown).not.toContain("|Pending|");
  expect(
    report.stats.every(
      (s: any) => s.n === 6 && s.controlN === 2 && s.tokens.total === null,
    ),
  ).toBe(true);
  expect(report.stats[0].invalid).toBe(2);
  expect(report.contrasts[0].clusters).toBe(6);
  const rows = JSON.parse(readFileSync(dir + "/report.json", "utf8")).rows;
  for (const r of rows.filter((r: any) => r.task === "T8")) {
    expect(r.boundaryValid).toBe(r.arm === "A");
    expect(r.success).toBe(r.boundaryValid);
  }
  expect(rows.find((r: any) => r.task === "T2" && r.arm === "B").reason).toBe(
    "budget overrun",
  );
  expect(
    rows.filter((r: any) => r.task === "T4" && r.trial.reused),
  ).toHaveLength(2);
  expect(rows.filter((r: any) => r.task === "T6" && r.success)).toHaveLength(3);
}, 60000);
test("mismatched local parquet never becomes a cached import", () => {
  const cwd = mkdtempSync(join(tmpdir(), "bad source "));
  writeFileSync(join(cwd, "bad.parquet"), "broken");
  const r = spawnSync(
    process.execPath,
    [cli, "fixture", "prepare", "tlc-2024-01", "--file", "bad.parquet"],
    {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        QUERYLAB_PYTHON: resolve(
          ".venv",
          process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
        ),
      },
    },
  );
  expect(r.stderr).toContain("SOURCE_MISMATCH");
  expect(existsSync(join(cwd, ".querylab/tlc/trips.csv"))).toBe(false);
});

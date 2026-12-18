import { test, expect } from "vitest";
import { spawnSync, execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import {
  cpSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  rmSync,
} from "node:fs";
test("isolated CLI simulation exercises confirmation, write rejection, replay, review export and evidence damage", ({
  onTestFinished,
}) => {
  mkdirSync(".querylab", { recursive: true });
  const cwd = mkdtempSync(resolve(".querylab/simulation-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  cpSync("dist", join(cwd, "dist"), { recursive: true });
  copyFileSync("package.json", join(cwd, "package.json"));
  cpSync("fixtures", join(cwd, "fixtures"), { recursive: true });
  copyFileSync("tests/simulated-postgres.mjs", join(cwd, "dist/postgres.js"));
  const cli = join(cwd, "dist/cli.js");
  const env = {
    ...process.env,
    QUERYLAB_WRITE_BATCHES: "100",
    SIMULATE_WRITE_DRIFT: "0",
  };
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args], {
        cwd,
        env,
        stdio: "pipe",
        encoding: "utf8",
      }),
    );
  run("lab", "create", "--fixture", "tlc-2024-01", "--name", "simulation");
  const create = (...args: string[]) =>
    run("experiment", "create", "--lab", "simulation", ...args);
  const balanced = create();
  expect(balanced.workloadProfile).toBe("balanced");
  expect(balanced.limits.minWriteRatio).toBe(0.9);
  let e = balanced.experimentId;
  for (const [name, ratio] of Object.entries({
    "write-heavy": 0.98,
    "read-heavy": 0.8,
    analytics: 0.6,
  })) {
    const r = create("--profile", name);
    expect(r.limits.minWriteRatio).toBe(ratio);
    expect(r.workloadProfile).toBe(name);
  }
  const customFile = join(cwd, "limits.json");
  writeFileSync(
    customFile,
    JSON.stringify({ ...balanced.limits, minWriteRatio: 0.83 }),
  );
  expect(
    create("--profile", "custom", "--limits", customFile).limits.minWriteRatio,
  ).toBe(0.83);
  expect(() => create("--profile", "custom")).toThrow();
  expect(() =>
    create("--profile", "read-heavy", "--limits", customFile),
  ).toThrow();
  const submit = (file: string, mode = "confirm") =>
    run(
      "candidate",
      "run",
      "--experiment",
      e,
      "--mode",
      mode,
      "--file",
      resolve("examples/" + file + ".json"),
    );
  const compare = () => run("compare", "--experiment", e);
  const compact = () => run("compare", "--experiment", e, "--compact");
  e = create("--seed", "999").experimentId; // BA first, drift affects candidate.
  env.SIMULATE_WRITE_DRIFT = "1";
  const miss = submit("candidate", "scout");
  expect(miss.outcome).toBe("rejected");
  expect(compact().candidates[0].nextStep).toContain("screen");
  const split = submit("candidate", "screen");
  expect(split.outcome).toBe("inconclusive");
  const splitRow = compact().candidates.find(
    (r: any) => r.candidateId === split.candidateId,
  );
  expect(splitRow.writeRatio.pairs).toHaveLength(2);
  expect(splitRow.reasons).toContain(
    "Opposite orders disagree on the write floor",
  );
  env.SIMULATE_WRITE_DRIFT = "0";
  const fresh = submit("candidate", "screen");
  expect(fresh.outcome).toBe("provisional");
  expect(fresh.jobId).not.toBe(split.jobId);
  const reassessed = compact().candidates.find(
    (r: any) => r.candidateId === miss.candidateId,
  );
  expect(reassessed.nextStep).toBeUndefined();
  expect(reassessed.followUps.sort()).toEqual(
    [split.candidateId, fresh.candidateId].sort(),
  );
  expect(compact()).toMatchObject({ decision: "keep", calibration: "pending" });
  e = create().experimentId;
  const good = submit("candidate");
  expect(good.outcome).toBe("confirmed");
  expect(compare().decision).toBe("keep");
  expect(compact()).toMatchObject({
    decision: "keep",
    calibration: "pending",
    reason: "Full A/A calibration pending",
    nextStep: expect.stringContaining("unchanged candidate"),
  });
  expect(submit("empty").outcome).toBe("inconclusive");
  const rejected = submit("cover");
  expect(rejected.outcome).toBe("rejected");
  const comparison = compare();
  expect(comparison.decision).toBe(good.candidateId);
  const brief = compact();
  expect(brief.decision).toBe(good.candidateId);
  expect(brief.candidates[0].writeRatio.low).toBe(
    comparison.alternatives[1].write.low,
  );
  expect(brief.candidates[0].writeRatio.pairs).toBeUndefined();
  expect(
    brief.candidates.find((r: any) => r.candidateId === rejected.candidateId)
      .reasons,
  ).toContain("write throughput");
  expect(comparison.calibration.status).toBe("stable");
  expect(comparison.frontiers[0].frontier.map((p: any) => p.id)).toEqual([
    "keep",
    good.candidateId,
  ]);
  expect(comparison.frontiers[0].dominated).toEqual([
    { id: rejected.candidateId, by: [good.candidateId] },
  ]);
  expect(
    comparison.writeFloorChecks.find((r: any) => r.id === good.candidateId)
      .clears,
  ).toHaveLength(4);
  const out = run("export", "--experiment", e, "--candidate", good.candidateId);
  expect(out.status).toBe("confirmed");
  const read = (f: string) => readFileSync(join(cwd, f), "utf8");
  expect(
    read(out.artifacts.find((f: string) => f.endsWith("forward.sql"))),
  ).toContain("CREATE INDEX");
  const writes = JSON.parse(read("runs/" + e + "/writes.json"))[
    good.candidateId
  ];
  expect(writes.pairs).toHaveLength(6);
  expect(writes.baselineMs.commit).toBeGreaterThan(0);
  appendFileSync(
    join(
      cwd,
      "runs",
      e,
      "candidates",
      good.candidateId,
      "trials/0/A/timings.ndjson",
    ),
    "\n",
  );
  const damaged = spawnSync(
    process.execPath,
    [cli, "compare", "--experiment", e],
    { cwd, encoding: "utf8" },
  );
  expect(damaged.status).toBe(1);
  expect(damaged.stderr).toContain("SOURCE_MISMATCH");
  expect(compact).toThrow();
  env.QUERYLAB_WRITE_BATCHES = "500";
  e = create("--profile", "read-heavy").experimentId;
  env.QUERYLAB_WRITE_BATCHES = "100";
  const win = submit("candidate");
  expect(win.outcome).toBe("confirmed");
  env.SIMULATE_WRITE_DRIFT = "1";
  submit("empty");
  const noisy = compare();
  expect(noisy.confirmationWrites).toBe(500);
  expect(noisy.calibration.status).toBe("unstable");
  expect(noisy.decision).toBe("keep");
  expect(compact()).toMatchObject({
    decision: "keep",
    calibration: "unstable",
  });
  expect(
    run("export", "--experiment", e, "--candidate", win.candidateId).status,
  ).toBe("UNCONFIRMED");
}, 120000);

import { test, expect } from "vitest";
import { spawnSync, execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import {
  cpSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
  cpSync("fixtures", join(cwd, "fixtures"), { recursive: true });
  copyFileSync("tests/simulated-postgres.mjs", join(cwd, "dist/postgres.js"));
  const cli = join(cwd, "dist/cli.js");
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" }),
    );
  run("lab", "create", "--fixture", "tlc-2024-01", "--name", "simulation");
  const { experimentId: e } = run(
    "experiment",
    "create",
    "--lab",
    "simulation",
  );
  const submit = (file: string) =>
    run(
      "candidate",
      "run",
      "--experiment",
      e,
      "--mode",
      "confirm",
      "--file",
      resolve("examples/" + file + ".json"),
    );
  const compare = () => run("compare", "--experiment", e);
  const good = submit("candidate");
  expect(good.outcome).toBe("confirmed");
  expect(compare().decision).toBe("keep");
  expect(submit("empty").outcome).toBe("inconclusive");
  expect(submit("cover").outcome).toBe("rejected");
  expect(compare().decision).toBe(good.candidateId);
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
}, 120000);

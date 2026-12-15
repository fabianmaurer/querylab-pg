import { test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
test("full cached TLC smoke, public cases, baseline, two alternatives and cleanup", () => {
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, ["dist/cli.js", ...args], {
        encoding: "utf8",
      }),
    );
  const lab = "tlc-" + randomUUID();
  const { meta } = run(
    "lab",
    "create",
    "--name",
    lab,
    "--fixture",
    "tlc-2024-01",
  );
  try {
    expect(meta.totals[0]).toBe("2964606");
    expect(Object.keys(meta.checks)).toHaveLength(21);
    const validation = run(
      "candidate",
      "validate",
      "--lab",
      lab,
      "--file",
      "examples/settlement.json",
    );
    expect(validation).toMatchObject({
      valid: true,
      performanceMeasured: false,
      checked: { edge: 21, public: 21 },
    });
    const { experimentId: e } = run("experiment", "create", "--lab", lab);
    for (const file of ["empty", "candidate", "cover"]) {
      const j = run(
        "candidate",
        "run",
        "--experiment",
        e,
        "--file",
        "examples/" + file + ".json",
        "--mode",
        "scout",
      );
      expect(j.state).toBe("complete");
    }
    const c = run("compare", "--experiment", e);
    expect(c.decision).toBe("keep");
    expect(c.alternatives).toHaveLength(4);
  } finally {
    run("lab", "stop", "--name", lab);
  }
}, 1800000);

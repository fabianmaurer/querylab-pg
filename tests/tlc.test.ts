import { test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
test("full cached TLC smoke, public cases, baseline, alternatives, paired MCP screen and cleanup", async () => {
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
    let scoutId;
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
      if (file === "candidate") scoutId = j.candidateId;
    }
    const c = run("compare", "--experiment", e);
    expect(c.decision).toBe("keep");
    expect(c.alternatives).toHaveLength(4);
    const client = new Client({ name: "tlc-e2e", version: "1" });
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: ["dist/cli.js", "mcp", "--lab", lab],
        }),
      );
      const call = async (name: string, args: any) => {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
        return result.structuredContent as any;
      };
      const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
      let job = await call("submit_candidate", {
        experimentId: e,
        candidate: read("examples/candidate.json"),
        mode: "screen",
      });
      for (let i = 0; i < 16 && job.state !== "complete"; i++) {
        expect(job.error).toBeUndefined();
        job = await call("get_job", {
          jobId: job.jobId,
          waitMs: 45000,
          compact: true,
        });
      }
      expect(job.state).toBe("complete");
      const brief = await call("compare_candidates", {
        experimentId: e,
        compact: true,
      });
      expect(brief.decision).toBe("keep");
      expect(brief.calibration).toBe("pending");
      const row = brief.candidates.find((v: any) => v.mode === "screen");
      expect(row.pairs).toBe(2);
      expect(row.writeRatio.low).toBeUndefined();
      expect(row.outcome).not.toBe("confirmed");
      const full = run("compare", "--experiment", e);
      expect(row.writeRatio.pairs).toEqual(
        full.alternatives.find((v: any) => v.mode === "screen").write.pairs,
      );
      const pairs = read("runs/" + e + "/writes.json")[job.candidateId].pairs;
      expect(pairs.map((p: any) => p.order).sort()).toEqual(["AB", "BA"]);
      for (const pair of pairs)
        for (const arm of ["A", "B"])
          expect(pair[arm].batch.n).toBe(full.confirmationWrites);
      console.log(
        "TLC",
        e,
        "scout",
        c.alternatives.find((r: any) => r.candidateId === scoutId).write
          .estimate,
        "screen",
        row.writeRatio,
      );
    } finally {
      await client.close();
    }
  } finally {
    run("lab", "stop", "--name", lab);
  }
}, 1800000);

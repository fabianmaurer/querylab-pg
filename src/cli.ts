#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  createLab,
  stopLab,
  cleanupPreview,
  recreate,
  demo,
  doctor,
  prepare,
  type Operation,
} from "./index.js";
import { check, load, name } from "./core.js";
import { serve } from "./mcp.js";
import { call, safe, schemas } from "./api.js";
import { z } from "zod";
async function main() {
  const { positionals, values: v } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries(
        "lab fixture file name seed workload profile mode experiment job query case candidate limits page select dir session config stage indexed-lab pilot smoke"
          .split(" ")
          .map((k) => [k, { type: "string" }]),
      ),
      json: { type: "boolean" },
      compact: { type: "boolean" },
      "wait-ms": { type: "string" },
      indexed: { type: "boolean" },
    } as any,
  }) as any;
  const op = positionals.join(" "),
    labId = v.lab,
    experimentId = v.experiment,
    candidateId = v.candidate,
    jobId = v.job;
  check(
    v.profile === undefined || op === "experiment create",
    "INVALID_SPEC --profile applies to experiment create",
  );
  if (positionals[0] === "eval")
    return (await import("./eval.js")).evaluate(positionals[1], v);
  switch (op) {
    case "neutral":
      return (await import("./neutral.js")).neutral(name.parse(labId));
    case "doctor":
      return doctor();
    case "demo":
      check(!v.fixture || v.fixture === "tiny");
      return demo();
    case "fixture prepare tlc-2024-01":
      return prepare(v.file);
    case "lab create":
      return createLab(v.name, v.fixture, v.indexed);
    case "lab stop":
      return stopLab(v.name);
    case "lab recreate":
      return recreate(experimentId);
    case "cleanup":
      return v.select ? stopLab(v.select) : cleanupPreview();
    case "lab inspect":
      return call("inspect_lab", { labId });
    case "workload inspect":
      return call("inspect_workload", {
        labId,
        experimentId,
        candidateId,
        queryId: v.query,
        caseId: v.case,
      });
    case "experiment create":
      return call("create_experiment", {
        labId,
        workloadId: v.workload || "mixed",
        workloadProfile: v.profile,
        seed: Number(v.seed ?? 42),
        limits: v.limits ? load(v.limits) : undefined,
      });
    case "candidate validate":
      return call("validate_candidate", { labId, candidate: load(v.file) });
    case "candidate run":
      return call("submit_candidate", {
        experimentId,
        candidate: load(v.file),
        mode: v.mode,
      });
    case "job get":
      return call("get_job", {
        jobId,
        compact: v.compact,
        waitMs: Number(v["wait-ms"] ?? 0),
      });
    case "job cancel":
      return call("cancel_job", { jobId });
    case "compare":
      return call("compare_candidates", {
        experimentId,
        candidateIds: candidateId?.split(","),
        compact: v.compact,
      });
    case "export":
      return call("export_proposal", { experimentId, candidateId });
    case "mcp":
      return serve(name.parse(labId));
    default:
      if (Object.hasOwn(schemas, op))
        return call(
          op as Operation,
          load(v.file),
          v.lab === undefined ? undefined : name.parse(v.lab),
        );
      throw Error("INVALID_SPEC unknown command. See README.md");
  }
}
try {
  const output = await main();
  if (output !== undefined) {
    console.log(JSON.stringify(output));
    if (
      output.valid === false ||
      output.state === "failed" ||
      output.state === "cancelled"
    )
      process.exitCode = 1;
  }
} catch (e: any) {
  const message = String(e.message);
  console.error(
    JSON.stringify({
      error:
        e instanceof z.ZodError
          ? "INVALID_SPEC"
          : /^(Docker|Run docker|Local Docker|Requires|SOURCE_MISMATCH|INVALID_SPEC|CASE_MISMATCH|Port unavailable)/.test(
                message,
              )
            ? message
            : safe(e),
    }),
  );
  process.exitCode = 1;
}

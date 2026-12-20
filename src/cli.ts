#!/usr/bin/env node
import { parseArgs } from "node:util";
import { constants, copyFileSync, mkdirSync, existsSync } from "node:fs";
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
import { check, load, name, read, version } from "./core.js";
import { serve, serveSuite } from "./mcp.js";
import { checkRewrite, prepareSuite, suiteError } from "./suite.js";
import { call, safe, schemas } from "./api.js";
import { z } from "zod";
import { generateSuite, verifyRewrite } from "./generate.js";
import { schemaFromFile } from "./sources.js";
async function main() {
  if (process.argv[2] === "--version" || process.argv[2] === "-v") {
    console.log(version);
    return;
  }
  if (!process.argv[2] || ["--help", "-h"].includes(process.argv[2])) {
    console.log(`QueryLab · local PostgreSQL checks
  querylab doctor
  querylab init
  querylab mcp
  querylab verify --schema tables.sql --original old.sql --candidate new.sql [--cases cases.json]
  querylab generate --schema tables.sql --original old.sql [--cases cases.json]
  For trusted projects only, add --from prisma or --from drizzle to run the installed ORM exporter.
  querylab check --suite fixture.json --file rewrite.sql
  querylab mcp --suite fixture.json
  querylab demo --fixture tiny
  querylab mcp --lab NAME
  querylab cleanup
Use a private working directory. See README for the fixture format and benchmark commands.`);
    return;
  }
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
      suite: { type: "string" },
      schema: { type: "string" },
      from: { type: "string" },
      original: { type: "string" },
      cases: { type: "string" },
      "wait-ms": { type: "string" },
      indexed: { type: "boolean" },
    } as any,
  }) as any;
  const op = positionals.join(" "),
    labId = v.lab,
    experimentId = v.experiment,
    candidateId = v.candidate,
    jobId = v.job;
  if (v.suite !== undefined || op === "check") {
    try {
      check(
        !!v.suite && !labId && (op === "mcp" || (op === "check" && v.file)),
        "INVALID_SPEC",
      );
      const suite = await prepareSuite(load(v.suite));
      if (op === "mcp") return await serveSuite(suite);
      return await checkRewrite(suite, read(v.file));
    } catch (error) {
      process.exitCode = 2;
      console.error(
        JSON.stringify({
          error:
            error instanceof Error && error.message === "INVALID_SPEC"
              ? "Use check --suite fixture.json --file rewrite.sql or mcp --suite fixture.json"
              : suiteError(error),
        }),
      );
      return;
    }
  }
  if (op === "verify" || op === "generate") {
    if (!v.original || !v.schema || (op === "verify" && !v.candidate)) {
      process.exitCode = 2;
      console.error(
        JSON.stringify({
          error:
            "Provide --schema and --original SQL files. Verification also requires --candidate.",
        }),
      );
      return;
    }
    try {
      const original = read(v.original);
      const input = {
        schema: schemaFromFile(v.schema, v.from),
        original,
        candidate: v.candidate ? read(v.candidate) : original,
        cases: v.cases ? load(v.cases) : undefined,
      };
      if (op === "generate") return (await generateSuite(input)).suite;
      return await verifyRewrite(input);
    } catch (error) {
      process.exitCode = 2;
      console.error(JSON.stringify({ error: suiteError(error) }));
      return;
    }
  }
  check(
    v.profile === undefined || op === "experiment create",
    "INVALID_SPEC --profile applies to experiment create",
  );
  if (positionals[0] === "eval")
    return (await import("./eval.js")).evaluate(positionals[1], v);
  switch (op) {
    case "init": {
      if (existsSync("querylab-example")) {
        process.exitCode = 1;
        console.error(
          JSON.stringify({
            error:
              "querylab-example already exists. Choose a new working directory.",
          }),
        );
        return;
      }
      mkdirSync("querylab-example");
      for (const file of [
        "suite.json",
        "broken.sql",
        "rewrite.sql",
        "mcp.json",
      ])
        copyFileSync(
          new URL("../examples/orders/" + file, import.meta.url),
          "querylab-example/" + file,
          constants.COPYFILE_EXCL,
        );
      return {
        directory: "querylab-example",
        check:
          "querylab check --suite querylab-example/suite.json --file querylab-example/rewrite.sql",
      };
    }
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
      if (labId === undefined) return serveSuite();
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
    if (output.status === "inconclusive") process.exitCode = 3;
    else if (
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
  process.exitCode = process.argv[2] === "check" ? 2 : 1;
}

import frozen from "./cases.mjs";
import expanded from "./extended.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { oracle } from "./oracle.mjs";
const image =
  "postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67";
const consumer = resolve(
  process.argv.slice(2).find((arg) => !arg.startsWith("--")) ??
    ".querylab/research013/consumer",
);
const pkg = JSON.parse(
  readFileSync(join(consumer, "package-lock.json"), "utf8"),
).packages["node_modules/querylab-mcp"];
assert.equal(
  pkg.integrity,
  "sha512-7aX+rXhXPMOlisWvqEtkHq2Bjl6Ff0lJOo7/wZeTWmWUFwviUnDQvl3PUiwkQrVKRx8FYvwgt5KEnKMIkhbKgw==",
);
const local = process.argv.includes("--local");
const cases = process.argv.includes("--expanded") ? expanded : frozen;
const cli = local
  ? resolve("dist/cli.js")
  : join(consumer, "node_modules/querylab-mcp/dist/cli.js");
const version = execFileSync(process.execPath, [cli, "--version"], {
  encoding: "utf8",
}).trim();
assert.equal(
  version,
  local ? JSON.parse(readFileSync("package.json", "utf8")).version : "0.1.3",
);
const dir = mkdtempSync(join(consumer, "run-"));
console.log(dir);
const meta = {
  version,
  integrity: local ? undefined : pkg.integrity,
  build: local ? "local development" : "npm",
  node: process.version,
  image,
  casesSha256: createHash("sha256").update(JSON.stringify(cases)).digest("hex"),
};
const results = [];
const save = () =>
  writeFileSync(
    join(dir, "results.json"),
    JSON.stringify({ ...meta, results }, null, 2) + "\n",
  );
await oracle(image, (sql) => {
  meta.postgres = sql("SHOW server_version");
  for (const c of cases) {
    const queries = [c.original, c.candidate, c.control].filter(Boolean);
    const rows = sql(
      [
        "BEGIN",
        c.schema,
        c.seed,
        ...queries.map(
          (q) => "SELECT coalesce(jsonb_agg(x),'[]'::jsonb) FROM (" + q + ") x",
        ),
        "ROLLBACK",
      ].join(";"),
    )
      .split("\n")
      .map((line) => JSON.parse(line));
    const normalize = (a) =>
      /order by/i.test(c.original) ? a : a.map((r) => JSON.stringify(r)).sort();
    assert.notDeepEqual(normalize(rows[0]), normalize(rows[1]), c.id);
    if (c.control)
      assert.deepEqual(normalize(rows[0]), normalize(rows[2]), c.id);
    results.push({
      id: c.id,
      oracle: { fixed: rows[0], faulty: rows[1], control: rows[2] },
    });
  }
  console.log(results.length, "independent PostgreSQL witnesses verified");
});
save();
if (process.argv.includes("--oracle-only")) process.exit(0);
for (const [i, c] of cases.entries()) {
  const cwd = join(dir, c.id);
  mkdirSync(cwd);
  for (const key of ["schema", "original", "candidate", "control"])
    if (c[key]) writeFileSync(join(cwd, key + ".sql"), c[key]);
  for (const key of ["candidate", "control"]) {
    if (!c[key]) continue;
    const run = spawnSync(
      process.execPath,
      [
        cli,
        "verify",
        "--schema",
        "schema.sql",
        "--original",
        "original.sql",
        "--candidate",
        key + ".sql",
      ],
      { cwd, encoding: "utf8", timeout: 180000 },
    );
    if (run.error) throw run.error;
    const r = JSON.parse(run.stdout.trim() || run.stderr.trim());
    writeFileSync(join(cwd, key + ".json"), JSON.stringify(r, null, 2));
    let outcome;
    if (run.status === 2 && /^UNSUPPORTED_(SQL|SCHEMA) /.test(r.error))
      outcome = "unsupported";
    else if (
      run.status === 1 &&
      r.equivalentOnTestedInputs === false &&
      r.counterexample
    )
      outcome = key === "control" ? "false alarm" : "detected";
    else if (
      run.status === 3 &&
      r.status === "inconclusive" &&
      r.equivalentOnTestedInputs === null
    )
      outcome = "inconclusive";
    else if (run.status === 0 && r.equivalentOnTestedInputs === true)
      outcome = key === "control" ? "agreed" : "missed";
    else
      throw Error(
        c.id +
          " unexpected execution failure: " +
          JSON.stringify(r).slice(0, 200),
      );
    results[i][key] = {
      outcome,
      error: r.error,
      checked: r.checked,
      planned: r.planned,
      truncated: r.coverage?.truncated,
      nonempty: r.nonemptyChecks,
      difference: r.difference,
      mutation: r.mutation,
      omitted: r.omitted,
    };
    console.log(c.id, key, outcome, r.error ?? r.checked);
    save();
  }
}

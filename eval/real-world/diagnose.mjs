// Separate post-hoc experiments. Do not mix with the one-call score.
import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { join, resolve, dirname } from "node:path";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { createHash } from "node:crypto";
import { oracle } from "./oracle.mjs";
import cases from "./cases.mjs";
const dir = resolve(process.argv[2]);
const cli = join(dirname(dir), "node_modules/querylab-mcp/dist/cli.js");
const run = JSON.parse(readFileSync(join(dir, "results.json")));
assert.equal(
  run.casesSha256,
  createHash("sha256").update(JSON.stringify(cases)).digest("hex"),
);
const cwd = mkdtempSync(join(dir, "diagnostics-"));
function generate(c, query) {
  writeFileSync(join(cwd, "schema.sql"), c.schema);
  writeFileSync(join(cwd, "query.sql"), query);
  return JSON.parse(
    execFileSync(
      process.execPath,
      [cli, "generate", "--schema", "schema.sql", "--original", "query.sql"],
      { cwd, encoding: "utf8" },
    ),
  );
}
const cursor = cases.find((c) => c.id === "cursor");
const suite = generate(cursor, cursor.original);
const output = { before: suite.tables[0].rows.flat(), neutral: {} };
// Move one user and its matching attribute together. Leave omission probes enabled.
for (const table of suite.tables) table.rows.at(-1)[0] = "z";
writeFileSync(join(cwd, "suite.json"), JSON.stringify(suite));
writeFileSync(
  join(cwd, "candidate.sql"),
  cursor.candidate
    .replace("FROM users", "FROM app.users")
    .replace("JOIN attrs", "JOIN app.attrs"),
);
const replay = spawnSync(
  process.execPath,
  [cli, "check", "--suite", "suite.json", "--file", "candidate.sql"],
  { cwd, encoding: "utf8" },
);
assert.equal(replay.status, 1, replay.stderr);
const { checked, omitted, difference, valid } = JSON.parse(replay.stdout);
assert.equal(valid, false);
output.cursor = { checked, omitted, difference };
await oracle(run.image, (sql) => {
  for (const { id, candidate } of run.results) {
    if (candidate.outcome !== "unsupported") continue;
    const c = cases.find((c) => c.id === id);
    const first = c.schema.match(/CREATE TABLE (\w+)/i)[1];
    const neutral = generate(c, "SELECT count(*) FROM " + first);
    const inserts = neutral.tables.map((t) => {
      const rows = t.rows.map((row) =>
        Object.fromEntries(t.columns.map((col, i) => [col.name, row[i]])),
      );
      return (
        "INSERT INTO " +
        t.name +
        " SELECT * FROM jsonb_populate_recordset(NULL::" +
        t.name +
        ",'" +
        JSON.stringify(rows).replaceAll("'", "''") +
        "'::jsonb)"
      );
    });
    const data = sql(
      [
        "BEGIN",
        c.schema,
        ...inserts,
        ...[c.original, c.candidate].map(
          (q) => "SELECT coalesce(jsonb_agg(x),'[]'::jsonb) FROM (" + q + ") x",
        ),
        "ROLLBACK",
      ].join(";"),
    )
      .split("\n")
      .map((line) => JSON.parse(line));
    if (!/order by/i.test(c.original))
      for (const rows of data)
        rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    output.neutral[id] = {
      different: JSON.stringify(data[0]) !== JSON.stringify(data[1]),
      fixed: data[0].length,
      faulty: data[1].length,
    };
  }
});
console.log(JSON.stringify(output, null, 2));
writeFileSync(
  join(cwd, "diagnostics.json"),
  JSON.stringify(output, null, 2) + "\n",
);

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
const root = mkdtempSync(join(tmpdir(), "QueryLab consumer "));
const npm = (args, cwd = process.cwd()) =>
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    encoding: "utf8",
  });
const [tar] = JSON.parse(npm(["pack", "--json", "--pack-destination", root]));
for (const item of tar.files) {
  assert.match(
    item.path,
    /^(dist\/|examples\/|eval\/|fixtures\/|README.md$|package.json$)/,
  );
  assert.doesNotMatch(
    item.path,
    /\.csv|parquet|\.querylab|\.part|timings|password|__pycache__/,
  );
}
writeFileSync(join(root, "package.json"), '{"private":true,"type":"module"}');
npm(
  [
    "install",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "./" + tar.filename,
  ],
  root,
);
execFileSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    "import {doctor} from 'querylab-pg';if(!doctor().imageReady)process.exit(1)",
  ],
  { cwd: root },
);
const packed = join(root, "node_modules/querylab-pg/dist/cli.js");
writeFileSync(
  join(root, "review.ts"),
  `
import { checkRewrite, suiteSchema } from "querylab-pg";
import { readFileSync } from "node:fs";
const read = (file:string) => readFileSync("querylab-example/"+file,"utf8");
const suite = suiteSchema.parse(JSON.parse(read("suite.json")));
const result = await checkRewrite(suite, read("broken.sql"));
if (result.valid || result.case !== "january" || result.omitted?.row !== 1) throw Error("missing witness");
`,
);
execFileSync(
  process.execPath,
  [
    resolve("node_modules/typescript/bin/tsc"),
    "--ignoreConfig",
    "--strict",
    "--module",
    "nodenext",
    "--target",
    "es2024",
    "review.ts",
  ],
  { cwd: root, stdio: "inherit" },
);
execFileSync(process.execPath, [packed, "init"], { cwd: root });
execFileSync(process.execPath, ["review.js"], { cwd: root, stdio: "inherit" });
execFileSync(
  process.execPath,
  ["node_modules/vitest/vitest.mjs", "run", "tests/docker"],
  { env: { ...process.env, PACKED: packed }, stdio: "inherit" },
);
console.log(
  "Packed consumer verified",
  tar.filename,
  tar.files.length,
  "files",
);

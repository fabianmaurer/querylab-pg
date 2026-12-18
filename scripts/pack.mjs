import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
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
const files = new Set(tar.files.map((f) => f.path));
for (const required of [
  "package.json",
  "README.md",
  "LICENSE",
  "BENCHMARKS.md",
  "dist/index.js",
  "dist/index.d.ts",
  "dist/cli.js",
  "examples/orders/suite.json",
  "examples/orders/rewrite.sql",
  "examples/orders/broken.sql",
  "examples/orders/mcp.json",
]) {
  assert(files.has(required), "Missing package file " + required);
}
for (const item of tar.files) {
  assert.match(
    item.path,
    /^(dist\/\w+\.(js|d\.ts)$|examples\/.+\.(json|sql)$|eval\/.+\.(md|example\.json)$|fixtures\/.+\.(json|sql|md|py)$|README\.md$|BENCHMARKS\.md$|LICENSE$|package\.json$)/,
  );
  assert.doesNotMatch(
    item.path,
    /\.csv|parquet|\.querylab|\.part|timings|password|__pycache__/,
  );
  if (item.path.startsWith("dist/"))
    assert(
      existsSync(
        item.path.replace("dist/", "src/").replace(/\.(js|d\.ts)$/, ".ts"),
      ),
      "Stale build file " + item.path,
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
const installed = (file) =>
  readFileSync(join(root, "node_modules/querylab-pg", file), "utf8");
assert.equal(JSON.parse(installed("package.json")).license, "MIT");
assert.equal(installed("LICENSE"), readFileSync("LICENSE", "utf8"));
for (const file of files) {
  const contents = installed(file);
  assert(
    !/(?:[A-Za-z]:[\\/]+Users[\\/]|\/(?:home|Users)\/[^/\s]+\/|npm_[a-zA-Z0-9]{36,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|_authToken\s*=)/i.test(
      contents,
    ),
    "Review sensitive content in " + file,
  );
  if (file.endsWith(".md")) {
    for (const [, link] of contents.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (!link.startsWith("https://"))
        assert(
          files.has(new URL(link, "file:///" + file).pathname.slice(1)),
          "Broken link " + file + " -> " + link,
        );
    }
  }
}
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
// Exercise npm's generated bin shim, without falling back to a registry fetch.
assert.equal(
  JSON.parse(
    npm(["exec", "--offline", "--yes=false", "--", "querylab", "init"], root),
  ).directory,
  "querylab-example",
);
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
  tar.integrity,
);

import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  cpSync,
  mkdirSync,
  copyFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
const root = mkdtempSync(join(tmpdir(), "QueryLab consumer "));
const npm = (args, cwd = process.cwd()) =>
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    encoding: "utf8",
  });
const release = process.argv[2] === "--release";
const manifest = JSON.parse(readFileSync("package.json", "utf8"));
let source = process.cwd();
if (release) {
  assert.equal(manifest.private, true);
  source = join(root, "package-source");
  mkdirSync(source);
  for (const path of [
    "README.md",
    "LICENSE",
    "CHANGELOG.md",
    "server.json",
    "skills/querylab-sql-review",
    "BENCHMARKS.md",
    "examples",
    "fixtures",
    "dist",
    "eval",
  ])
    cpSync(path, join(source, path), { recursive: true });
  const { private: guard, scripts, devDependencies, ...publishable } = manifest;
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify(publishable, null, 2) + "\n",
  );
}
const [tar] = JSON.parse(
  npm(["pack", "--json", "--pack-destination", root], source),
);
assert.equal(tar.name, manifest.name);
assert.equal(tar.version, manifest.version);
const files = new Set(tar.files.map((f) => f.path));
for (const required of [
  "package.json",
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
  "server.json",
  "skills/querylab-sql-review/SKILL.md",
  "BENCHMARKS.md",
  "dist/index.js",
  "dist/index.d.ts",
  "dist/cli.js",
  "dist/generate.js",
  "dist/schema.js",
  "dist/sources.js",
  "examples/billing/schema.sql",
  "examples/billing/original.sql",
  "examples/billing/proposed.sql",
  "examples/billing/fixed.sql",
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
    /^(dist\/\w+\.(js|d\.ts)$|examples\/.+\.(json|sql)$|eval\/.+\.(md|example\.json)$|fixtures\/.+\.(json|sql|md|py)$|README\.md$|BENCHMARKS\.md$|CHANGELOG\.md$|LICENSE$|package\.json$|server\.json$|skills\/querylab-sql-review\/SKILL\.md$)/,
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
    "import {doctor} from 'querylab-mcp';if(!doctor().imageReady)process.exit(1)",
  ],
  { cwd: root },
);
const packed = join(root, "node_modules/querylab-mcp/dist/cli.js");
const installed = (file) =>
  readFileSync(join(root, "node_modules/querylab-mcp", file), "utf8");
assert.equal(JSON.parse(installed("package.json")).license, "MIT");
assert.equal(
  JSON.parse(installed("package.json")).mcpName,
  JSON.parse(installed("server.json")).name,
);
assert.equal(
  JSON.parse(installed("package.json")).private,
  release ? undefined : true,
);
assert.equal(
  execFileSync(process.execPath, [packed, "--version"], {
    encoding: "utf8",
  }).trim(),
  manifest.version,
);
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
import { checkRewrite, suiteSchema } from "querylab-mcp";
import { readFileSync } from "node:fs";
const read = (file:string) => readFileSync("querylab-example/"+file,"utf8");
const suite = suiteSchema.parse(JSON.parse(read("suite.json")));
const result = await checkRewrite(suite, read("broken.sql"));
if (result.valid !== false || result.case !== "january" || result.omitted?.row !== 1) throw Error("missing witness");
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
if (release) {
  const file = join(root, tar.filename);
  const integrity =
    "sha512-" +
    createHash("sha512").update(readFileSync(file)).digest("base64");
  assert.equal(integrity, tar.integrity);
  const output = mkdtempSyncInReleaseDir();
  copyFileSync(file, join(output, tar.filename));
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  writeFileSync(
    join(output, "release.json"),
    JSON.stringify(
      { name: tar.name, version: tar.version, commit, integrity },
      null,
      2,
    ) + "\n",
  );
  console.log("Verified dry-run artifact", output);
}
function mkdtempSyncInReleaseDir() {
  mkdirSync("release-output", { recursive: true });
  return mkdtempSync(join("release-output", "verified-"));
}

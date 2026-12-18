// Only built-in modules here. Privileged jobs never install project dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const read = (file) => readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));
const { name, version, repository, private: guard } = json("package.json");
const lock = json("package-lock.json");
const repo = "fabianmaurer/querylab-pg";
const tag = "v" + version;
const channel = version.includes("-") ? "next" : "latest";
const [action, folder] = process.argv.slice(2);
assert.equal(guard, true, "Keep the checkout private");
assert.equal(name, "querylab-mcp");
const server = json("server.json");
assert.equal(server.name, "io.github.fabianmaurer/querylab-mcp");
assert.equal(server.name, json("package.json").mcpName);
assert.equal(server.version, version);
assert.equal(server.packages[0].identifier, name);
assert.equal(server.packages[0].version, version);
assert.equal(server.repository.url, "https://github.com/" + repo);
assert.equal(repository.url, "git+https://github.com/" + repo + ".git");
assert.match(
  version,
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9]\d*))?$/,
);
for (const p of [lock, lock.packages[""]]) {
  assert.equal(p.version, version, "Refresh package-lock.json");
  assert.equal(p.name, name);
}
const entries = read("CHANGELOG.md").split(/^## /m).slice(1);
const notes = entries[0]?.split("\n").slice(1).join("\n").trim();
assert.equal(
  entries[0]?.split("\n")[0].trim(),
  version,
  "Newest changelog heading must match package.json",
);
assert.equal(
  entries.filter((x) => x.split("\n")[0].trim() === version).length,
  1,
);
assert(notes && /^- \S/m.test(notes), "Write release notes before packaging");
if (process.env.RELEASE_VERSION !== undefined)
  assert.equal(
    process.env.RELEASE_VERSION,
    version,
    "Requested version differs from package.json",
  );
console.log(name, version, channel);
if (action === "check") process.exit(0);
assert(["verify", "preview", "stage", "finalize"].includes(action) && folder);
const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
// npm parses a relative owner/file.tgz as a GitHub shorthand.
const file = resolve(folder, name + "-" + version + ".tgz");
const digest = (bytes) =>
  "sha512-" + createHash("sha512").update(bytes).digest("base64");
const integrity = digest(readFileSync(file));
assert.deepEqual(
  json(join(folder, "release.json")),
  { name, version, commit, integrity },
  "Wrong version, commit or tarball checksum",
);
console.log("Verified", file, commit, integrity);
if (action === "verify") process.exit(0);
const registry = "https://registry.npmjs.org/";
function stage(preview) {
  execFileSync(
    "npm",
    [
      "stage",
      "publish",
      file,
      ...(preview ? ["--dry-run", "--offline"] : []),
      "--ignore-scripts",
      "--access=public",
      "--tag=" + channel,
      "--registry=" + registry,
    ],
    { stdio: "inherit" },
  );
}
if (action === "preview") {
  stage(true);
  process.exit(0);
}
assert.equal(process.env.GITHUB_REPOSITORY, repo);
assert.equal(process.env.GITHUB_REF, "refs/heads/master");
assert.equal(process.env.GITHUB_EVENT_NAME, "workflow_dispatch");
assert.equal(process.env.GITHUB_SHA, commit);
assert.equal(process.env.RELEASE_VERSION, version);
async function lookup(url, optional = false) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (optional && res.status === 404) return;
  assert(res.ok, "Registry check failed with HTTP " + res.status);
  return res.json();
}
const published = await lookup(registry + name + "/" + version, true);
if (action === "stage") {
  assert(!published, "Version exists. Use finalize with the original build.");
  assert(
    await lookup(registry + name, true),
    "First release requires manual npm bootstrap.",
  );
  stage(false);
} else {
  assert.equal(
    published?.dist?.integrity,
    integrity,
    "Wait for npm approval or check the original build",
  );
  assert.equal(published.name, name);
  assert.equal(published.version, version);
  const metadata = await lookup(registry + name);
  assert.equal(
    metadata["dist-tags"]?.[channel],
    version,
    "Check npm distribution tag",
  );
  const tarball = registry + name + "/-/" + name + "-" + version + ".tgz";
  assert.equal(published.dist.tarball, tarball);
  const bytes = await fetch(tarball, { signal: AbortSignal.timeout(30000) });
  assert(bytes.ok);
  assert.equal(
    digest(Buffer.from(await bytes.arrayBuffer())),
    integrity,
    "Published bytes differ",
  );
  const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
  const refs = gh("api", "repos/" + repo + "/git/matching-refs/tags/" + tag);
  const ref = JSON.parse(refs).find((r) => r.ref === "refs/tags/" + tag);
  if (ref) {
    const target = gh(
      "api",
      "repos/" + repo + "/commits/" + tag,
      "--jq",
      ".sha",
    );
    assert.equal(target, commit, "Tag already points elsewhere");
  }
  const releases = JSON.parse(
    gh(
      "api",
      "--paginate",
      "--slurp",
      "repos/" + repo + "/releases?per_page=100",
    ),
  ).flat();
  const existing = releases.find((r) => r.tag_name === tag);
  if (existing) {
    assert(
      ref && !existing.draft && existing.prerelease === (channel === "next"),
      "Review existing release",
    );
    console.log("Already released", existing.html_url);
  } else {
    const path = join(folder, "notes.md");
    writeFileSync(
      path,
      notes +
        "\n\n[npm package](https://www.npmjs.com/package/" +
        name +
        "/v/" +
        version +
        ")\n\nIntegrity `" +
        integrity +
        "`\n",
    );
    console.log(
      gh(
        "release",
        "create",
        tag,
        "--repo",
        repo,
        "--target",
        commit,
        "--title",
        "QueryLab " + tag,
        "--notes-file",
        path,
        ...(channel === "next" ? ["--prerelease", "--latest=false"] : []),
      ),
    );
  }
}

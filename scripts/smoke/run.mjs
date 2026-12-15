// Local operator runner. Invoke only after subscription usage is authorized.
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { id, load, save, check, hash, read } from "../../dist/core.js";
import { createLab, stopLab } from "../../dist/index.js";
import { evaluate } from "../../dist/eval.js";
import { compare } from "../../dist/report.js";
import { workspace, docker, clientImage, guide } from "./box.mjs";
import { agent } from "./codex.mjs";
import { clone, image as dbImage } from "../../dist/postgres.js";
import { ready } from "../../dist/jobs.js";
import { primeComparison } from "../../dist/neutral.js";
const original = "campaign-smoke-compact",
  focused = process.argv[3] === "--focused",
  secondsLimit = focused ? 480 : 900,
  comparison = process.argv[3] === "--postgres-pro",
  controlOnly = process.argv[3] === "--correctness-only",
  recovery = process.argv[3] === "--recover-standby",
  dir = focused
    ? "campaign-screen-focused"
    : comparison
      ? "campaign-postgres-pro"
      : controlOnly
        ? "campaign-correctness-v2"
        : recovery
          ? original + "-recovery"
          : original,
  pilot = "campaign-recalibration/report.json";
// Codex exec reports usage at turn completion. Reserve before every launch
// and refuse another turn when the previous charge cannot be established.
function limit(name) {
  const value = Number(process.env[name]);
  check(Number.isSafeInteger(value) && value > 0, "Set a positive " + name);
  return value;
}
const sessionTokens = limit("QUERYLAB_SESSION_TOKENS");
const campaignTokens = limit("QUERYLAB_CAMPAIGN_TOKENS");
check(
  campaignTokens >= sessionTokens,
  "Campaign budget cannot fund one session",
);
function checkBudget(sessions) {
  let spent = 0;
  for (const { session } of sessions) {
    const folder = dir + "/operator/" + session;
    const audit = folder + "/audit.json";
    if (!existsSync(audit) && !existsSync(folder + "/reserved.json")) continue;
    check(
      existsSync(audit),
      "Interrupted turn with unknown usage. Review before resuming.",
    );
    const { tokens } = load(audit);
    check(
      Number.isSafeInteger(tokens) && tokens >= 0,
      "Missing usage. Pause campaign.",
    );
    spent += tokens;
    check(
      tokens <= sessionTokens,
      "Session token limit exceeded. Pausing further launches.",
    );
  }
  check(
    spent + sessionTokens <= campaignTokens,
    "Insufficient remaining campaign tokens for another session.",
  );
  return spent;
}
// Exercise the launch gate against saved usage without starting Docker or Codex.
if (process.argv[2] === "--budget-review") {
  const { sessions } = load(dir + "/freeze.json").data;
  for (let i = 0; i < sessions.length; i++) {
    const spent = checkBudget(sessions.slice(0, i));
    const { task, arm, session } = sessions[i];
    console.log("Would allow", task, arm, "after", spent, "tokens");
    if (!existsSync(dir + "/operator/" + session + "/audit.json")) break;
  }
  process.exit(0);
}
const text = (cmd, args) =>
  execFileSync(cmd, args, {
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const common =
  `One independent database exercise. Do not delegate or use external sources. Use only the workspace MCP shell and any task tools explicitly offered in tools.txt. All file operations must be through that shell in /work. Read prompt.txt, tools.txt, task.json, workload.json and solution.schema.json. Write final solution.json and evidence.md in /work before finishing. You have ${secondsLimit} seconds inclusive of all work. No questions. Do not disclose connection secrets. End immediately after submission.` +
  (focused
    ? ` Budget ${sessionTokens} total tokens including cached inputs across all calls. Aim for at most 20 tool calls. Batch commands, keep output short and reserve 60 seconds to submit. Report partial evidence honestly. The judge runs its own six pairs.`
    : "");
const clients =
  'The workspace shell is Alpine Linux. Use sh heredocs for editing, python3 with psycopg2, node with require("pg"), psql -X and pgbench. Environment defaults connect to the disposable reader database. Do not print credentials. neutral accepts one quoted JSON request, e.g. neutral \'{"op":"reset"}\' or neutral \'{"op":"batch"}\' or neutral \'{"op":"index","index":INDEX_SPEC}\'. No connect call needed. Reset removes trial changes. Keep your scripts in /work. The elapsed time in shell output includes model time.';
const extra =
  "QueryLab uses a separate fresh matching lab. Use the supplied labId, mixed workload and task limits. The public mixed speed metric may differ from the task target. Start with compare_candidates compact=true. Consider screen to recheck noisy scout writes before discarding fast candidates. Check the experiment decision separately from the candidate outcome. Submission format is always solution.json and evidence.md, independent of proposal export.";
const launch = {
  D: "You have the postgres_pro MCP server on a separate matching read-only clone loaded with one block of public queries. Use execute_sql, explain_query (use trips as the hypothetical table name), analyze_query_indexes and analyze_workload_indexes with method dta, get_top_queries or analyze_db_health. Use concrete public parameter values in SQL. Plans estimate costs. Test physical changes with neutral. No external LLM keys or network access.",
  A: "",
  B: "Use querylab OPERATION --file input.json with JSON arguments. querylab --help lists schemas. submit_candidate waits for completion.",
  C: "Use the querylab MCP tools. After submit_candidate use get_job with waitMs=120000 and compact=true. Repeat only if still active.",
};
const ref = "smoke-grade-plain",
  idx = "smoke-grade-indexed";
const commit = text("git", ["rev-parse", "HEAD"]);
const client = text("codex", ["--version"]);
const image = docker("image", "inspect", "--format", "{{.Id}}", clientImage);
if (comparison || focused)
  check(
    process.env.QUERYLAB_COMPARISON_IMAGE &&
      dbImage ===
        docker(
          "image",
          "inspect",
          "--format",
          "{{.Id}}",
          "querylab-compare:pg17",
        ),
    "Matched image required",
  );
const config = {
  model: "gpt-6.2-sol",
  snapshot: null,
  effort: "medium",
  client,
  systemPrompt: common,
  scorerCommit: commit,
  tokenLimit: sessionTokens,
  seed: 42,
  ...(comparison ? { postgresPro: true } : {}),
  ...(focused ? { focusedSeconds: secondsLimit } : {}),
  ...(controlOnly ? { controlOnly: true } : { smokeFirstTask: "T2" }),
  tools: [
    "workspace.shell",
    "psql",
    "pgbench",
    "python3",
    "node",
    "editor",
    "neutral",
    ...(focused ? [] : [comparison ? "D Postgres MCP Pro" : "B CLI"]),
    "C MCP",
  ],
  deviations: [
    ...(comparison
      ? [
          "A/C/D comparison. Postgres MCP Pro 03c9b31684c178dff0a4139811626411083cebf6, restricted stdio. HypoPG 1.4.5, pg_stat_statements 1.11. All neutral labs and Pro receive ANALYZE and one 20-read public block before timing. Operator environment digest " +
            hash(read(".querylab/pro-versions.txt")),
        ]
      : []),
    focused
      ? "A/C only. T2 primary and T4 exploratory. Eight minutes per session. Matched comparison image and warmed neutral labs."
      : controlOnly
        ? "T8 correctness-only follow-up with revised validator and instructions."
        : "T2 replaces T1 as approved. T4 exploratory. T8 control.",
    "Subscription CLI built-in system instructions not user-configurable. Recorded shared operator prompt.",
    "Networkless client " +
      image +
      " accessed by workspace MCP shell in every arm. " +
      (comparison || focused ? "" : "B uses the scoped JSON operation CLI. ") +
      "Session token limit scored after completion including cache hits. Campaign launch budget " +
      campaignTokens +
      " tokens. A final turn can overshoot.",
  ],
};
const fingerprint = hash({ common, clients, extra, launch, guide, config });
async function withLab(lab, indexed, fn) {
  const l = await createLab(lab, "tlc-2024-01", indexed, "reference");
  try {
    return await fn(l);
  } finally {
    await stopLab(lab);
  }
}
async function prepare() {
  const file = dir + "/freeze.json";
  if (!existsSync(file)) {
    const cfg = dir + "/config.json";
    save(cfg, config);
    const secret = id() + id();
    writeFileSync(dir + "/private-seed", secret, { flag: "wx", mode: 0o600 });
    save(dir + "/launcher.json", {
      fingerprint,
      common,
      clients,
      extra,
      launch,
      guide,
    });
    await withLab(ref, false, () =>
      withLab(idx, true, async () => {
        process.env.QUERYLAB_SECRET = secret;
        try {
          await evaluate("prepare", {
            stage: "smoke",
            dir,
            lab: ref,
            "indexed-lab": idx,
            config: cfg,
            pilot,
          });
        } finally {
          delete process.env.QUERYLAB_SECRET;
        }
      }),
    );
  }
  const { data: p, digest } = load(file);
  check(
    hash(p) === digest &&
      hash(config) === hash(p.cfg) &&
      load(dir + "/launcher.json").fingerprint === fingerprint &&
      hash(load(pilot)) === p.labs.pilotHash,
    "Freeze mismatch",
  );
  check(
    p.seconds === secondsLimit &&
      p.sessions.length === (focused ? 4 : controlOnly ? 3 : 9) &&
      p.sessions.every((s) =>
        focused
          ? ["T2", "T4"].includes(s.task) && ["A", "C"].includes(s.arm)
          : controlOnly
            ? s.task === "T8"
            : ["T2", "T4", "T8"].includes(s.task) &&
              (comparison ? ["A", "C", "D"] : ["A", "B", "C"]).includes(s.arm),
      ),
  );
  console.log(
    "Freeze",
    digest,
    p.sessions.map((s) => s.task + s.arm).join(" "),
  );
  return p;
}
async function measure(s, engine, folder, { box, execute, logs }) {
  const start = Date.now(),
    started = new Date(start).toISOString();
  const c = agent(
    box,
    start,
    s.arm === "C" ? engine : null,
    common,
    s.arm === "D" ? engine : null,
    secondsLimit,
  );
  let stderr = "",
    usage,
    errors = [],
    events = [],
    timeout = false;
  const timer = setTimeout(() => {
    timeout = true;
    c.kill();
  }, secondsLimit * 1000);
  c.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
  createInterface({ input: c.stdout }).on("line", (line) => {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e.type === "turn.completed") usage = e.usage;
    if (e.type === "error" || e.type === "turn.failed")
      errors.push(e.message || e.error?.message);
    const item = e.item;
    if (e.type === "item.completed" && item?.type === "mcp_tool_call") {
      events.push({
        ms: Date.now() - start,
        tool: item.tool,
        server: item.server,
        status: item.status,
        ...(item.server === "postgres_pro"
          ? {
              reportedError: item.result?.content?.some((v) =>
                /^(Error|\{'error'|\{"error")/i.test(v.text || ""),
              ),
            }
          : {}),
        operation: item.arguments?.command?.split(/\s+/)[0]?.slice(0, 30),
        candidate: item.arguments?.candidate,
        request: hash(item.arguments || {}),
        result: hash(item.result || {}),
      });
    }
  });
  const [exit] = await once(c, "close");
  clearTimeout(timer);
  const seconds = (Date.now() - start) / 1000;
  const failed = !timeout && (exit !== 0 || !usage);
  const audit = {
    started,
    seconds,
    tokens: usage ? usage.input_tokens + usage.output_tokens : null,
    calls: events.length,
    tested: null,
    dbSeconds: null,
    cost: null,
    failure: timeout ? "budget overrun" : failed ? "client failure" : null,
  };
  save(folder + "/trace.json", {
    started,
    exit,
    usage,
    events,
    logs,
    errors: errors.map((v) => String(v).slice(0, 240)),
    timedOut: timeout,
  });
  if (failed && !events.length)
    throw Error(
      "Client unavailable. Paused. " + (errors.at(-1) || stderr).slice(-300),
    );
  save(folder + "/audit.json", audit);
  if (!timeout && seconds <= secondsLimit) {
    for (const f of ["solution.json", "evidence.md"]) {
      const b = await execute(
        "node",
        "-e",
        "const fs=require('fs'),f=process.argv[1];if(fs.existsSync(f)&&fs.lstatSync(f).isFile()&&fs.statSync(f).size<=65536)console.log(fs.readFileSync(f).toString('base64'))",
        f,
      );
      if (b)
        writeFileSync(folder + "/" + f, Buffer.from(b, "base64"), {
          mode: 0o600,
        });
    }
  }
  console.log(
    "Finished",
    s.task,
    s.arm,
    seconds.toFixed(1),
    "s",
    events.length,
    "calls",
    audit.tokens,
    "tokens",
    existsSync(folder + "/solution.json") ? "submitted" : "missing",
  );
  if (failed)
    throw Error("Client stopped mid-session. Review before resuming.");
}
async function session(p, s) {
  const folder = dir + "/operator/" + s.session,
    bundle = dir + "/bundles/" + s.session;
  if (existsSync(dir + "/submissions/" + s.session + ".json")) return;
  if (!existsSync(folder + "/audit.json")) {
    checkBudget(p.sessions);
    console.log("Preload", s.task, s.arm);
    const files = Object.fromEntries(
      readdirSync(bundle).map((f) => [f, read(bundle + "/" + f)]),
    );
    files["tools.txt"] += "\n" + clients;
    const lab = "reader-" + id(),
      engine = "engine-" + id();
    if (s.arm === "D") files["tools.txt"] += "\n" + launch.D;
    if (s.arm === "C" || s.arm === "B")
      files["tools.txt"] +=
        "\n" +
        extra +
        "\n" +
        launch[s.arm] +
        "\nlabId " +
        engine +
        "\nSee operations.txt for schemas.";
    if (s.arm === "C" || s.arm === "B") files["operations.txt"] = guide;
    const preflight = (l) =>
      check(
        ["source", "indexes", "settings"].every(
          (k) => hash(l.meta[k]) === hash(p.labs.plain[k]),
        ),
        "Lab mismatch",
      );
    const run = () =>
      workspace(lab, engine, s.arm, files, async (ctx) => {
        save(folder + "/workspace.json", {
          engine: s.arm === "A" ? null : engine,
          lab,
          digest: hash(files),
        });
        console.log("Start", s.task, s.arm, new Date().toISOString());
        writeFileSync(
          folder + "/reserved.json",
          JSON.stringify({ sessionTokens }),
          { flag: "wx", mode: 0o600 },
        );
        await measure(s, engine, folder, ctx);
      });
    await withLab(lab, false, async (l) => {
      preflight(l);
      if (s.arm === "A") return run();
      await withLab(engine, false, async (q) => {
        preflight(q);
        if (s.arm === "D") {
          const l = ready(engine);
          return clone(l, async () => {
            await primeComparison(l);
            await run();
          });
        }
        await run();
      });
    });
  }
  await evaluate("ingest", { dir, session: s.session, file: folder });
}
check(
  process.argv[2] === "--subscription-smoke" &&
    (!process.argv[3] || controlOnly || recovery || comparison || focused),
  "Specify --subscription-smoke only with authorization",
);
const login = spawnSync("codex.exe", ["login", "status"], {
  encoding: "utf8",
  windowsHide: true,
});
check(
  login.status === 0 &&
    (login.stdout + login.stderr).includes("Logged in using ChatGPT"),
  "ChatGPT login required",
);
// Preserve the original recorded failure. A separate sensitivity report
// reuses the other eight frozen grades without invoking their agents again.
if (recovery && !existsSync(dir + "/freeze.json")) {
  const primary = load(original + "/report.json");
  check(!primary.pending && primary.rows.length === 9);
  const row = primary.rows.find((r) => r.arm === "C" && r.task === "T4");
  check(row?.meta?.failure === "budget overrun" && row.meta.seconds > 3000);
  check(load(original + "/operator/" + row.session + "/trace.json").timedOut);
  for (const f of ["launcher.json", "bundles", "config.json"]) {
    cpSync(original + "/" + f, dir + "/" + f, { recursive: true });
  }
  for (const other of primary.rows.filter((r) => r !== row)) {
    for (const k of ["grades", "submissions"]) {
      const path = "/" + k + "/" + other.session + ".json";
      cpSync(original + path, dir + path);
    }
  }
  save(dir + "/interruption.json", {
    primary: hash(primary),
    session: row.session,
    reason: "Windows Modern Standby, events 506 and 507. One separate retry.",
  });
  cpSync(original + "/freeze.json", dir + "/freeze.json");
}
const p = await prepare();
for (const s of p.sessions) await session(p, s);
console.log("All sessions ingested");
await withLab(ref, false, async () => {
  for (const s of p.sessions) {
    const [r] = await evaluate("judge", { dir, session: s.session });
    console.log("Graded", s.task, s.arm, r.success, r.reason);
    check(
      existsSync(dir + "/grades/" + s.session + ".json"),
      "Judge infrastructure issue",
    );
  }
});
const report = await evaluate("report", { dir });
check(!report.pending);
const seen = new Set();
for (const row of load(dir + "/report.json").rows) {
  const m = row.trial?.measurement;
  if (!m?.speed || seen.has(m.experimentId)) continue;
  const { experimentId, ...rest } = m;
  check(
    hash(compare(experimentId).alternatives[1]) === hash(rest),
    "Replay mismatch",
  );
  seen.add(experimentId);
}
console.log("Replayed", seen.size, "distinct measurements");

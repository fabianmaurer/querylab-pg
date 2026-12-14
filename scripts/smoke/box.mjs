import { spawn, execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { check, id, save, labInfo } from "../../dist/core.js";
import { schemas } from "../../dist/api.js";
import { z } from "zod";
export const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 60000,
  }).trim();
const cli = resolve("dist/cli.js");
const lineStream = (c) =>
  createInterface({ input: c.stdout, crlfDelay: Infinity });
const opt = { windowsHide: true };
export const clientImage = "querylab-smoke-local:1";
export const guide = Object.entries(schemas)
  .map(
    ([op, s]) => op + " " + JSON.stringify(z.toJSONSchema(s, { io: "input" })),
  )
  .join("\n");
export async function workspace(lab, engine, arm, files, run) {
  const box = "ql-agent-" + id(),
    sockets = new Map(),
    children = new Set(),
    logs = [];
  const n = spawn(process.execPath, [cli, "neutral", "--lab", lab], opt);
  const stream = lineStream(n)[Symbol.asyncIterator]();
  const neutral = async (req) => {
    n.stdin.write(JSON.stringify(req) + "\n");
    const row = await stream.next();
    check(!row.done, "Neutral unavailable");
    return JSON.parse(row.value);
  };
  n.stdin.on("error", () => {});
  let bridge;
  try {
    const { password, port } = await neutral({ op: "connect" });
    check(port === labInfo(lab).port && !!password);
    const setup = readFileSync("scripts/smoke/client.cjs", "utf8");
    bridge = spawn(
      "docker",
      [
        "run",
        "--rm",
        "--pull=never",
        "-i",
        "--name",
        box,
        "--network",
        "none",
        "--cpus",
        "2",
        "--memory",
        "1g",
        "--pids-limit",
        "128",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "-e",
        "PGHOST=127.0.0.1",
        "-e",
        "PGPORT=5432",
        "-e",
        "PGUSER=reader",
        "-e",
        "PGDATABASE=trial",
        "-e",
        "PGSSLMODE=disable",
        "-e",
        "PGOPTIONS=-c statement_timeout=10000",
        "-e",
        "PATH=/tmp:/usr/local/bin:/usr/bin:/bin",
        clientImage,
        "node",
        "-e",
        setup,
      ],
      opt,
    );
    bridge.stderr.on("data", (d) =>
      console.error("client", d.toString().slice(0, 200)),
    );
    bridge.stdin.on("error", () => {});
    const send = (x) =>
      bridge.stdin.writable && bridge.stdin.write(JSON.stringify(x) + "\n");
    let queue = Promise.resolve();
    const lines = lineStream(bridge);
    async function rpc(x) {
      const start = Date.now();
      const { args, kind } = x;
      const row = { time: start, kind, op: args?.op };
      try {
        if (kind === "neutral") {
          check(["reset", "index", "batch"].includes(args.op));
          if (args.op === "index") row.spec = args.index;
          return await neutral(args);
        }
        check(kind === "cli" && arm === "B" && Object.hasOwn(schemas, args.op));
        const f = resolve(".querylab", id() + ".json");
        const a = schemas[args.op].parse(args.input);
        if (a.candidate) row.spec = a.candidate;
        save(f, a);
        try {
          const c = spawn(
            process.execPath,
            [cli, args.op, "--file", f, "--lab", engine],
            opt,
          );
          children.add(c);
          let out = "",
            err = "";
          c.stdout.on("data", (d) => (out += d));
          c.stderr.on("data", (d) => (err += d));
          await once(c, "close");
          children.delete(c);
          return JSON.parse(out || err);
        } finally {
          rmSync(f, { force: true });
        }
      } finally {
        logs.push({ ...row, ms: Date.now() - start });
      }
    }
    const started = new Promise((yes, no) => {
      lines.on("close", () => no(Error("Client exited during startup")));
      lines.on("line", (line) => {
        let x;
        try {
          x = JSON.parse(line);
        } catch {
          return;
        }
        const { id: k } = x;
        if (x.ready) return yes();
        if (!Number.isSafeInteger(k)) return;
        if (x.open && !sockets.has(k) && sockets.size < 64) {
          const s = createConnection({ host: "127.0.0.1", port });
          sockets.set(k, s);
          s.on("data", (d) => send({ id: k, data: d.toString("base64") }));
          s.on("close", () => {
            sockets.delete(k);
            send({ id: k, end: true });
          });
          s.on("error", () => {});
        } else if (x.end) sockets.get(k)?.destroy();
        else if (typeof x.data === "string")
          sockets.get(k)?.write(Buffer.from(x.data, "base64"));
        else if (x.kind) {
          const job = () =>
            rpc(x)
              .catch(() => ({
                error: "Invalid request or unavailable operation",
              }))
              .then((result) => send({ id: k, end: true, result }));
          if (x.kind === "neutral") queue = queue.then(job);
          else void job();
        }
      });
    });
    send({
      init: true,
      password,
      files,
      cli: arm === "B" ? "querylab OP --file input.json\n" + guide : null,
    });
    await started;
    const execute = async (...args) =>
      (
        await promisify(execFile)("docker", ["exec", box, ...args], {
          windowsHide: true,
          timeout: 60000,
        })
      ).stdout.trim();
    check(
      (await execute(
        "sh",
        "-ec",
        'python3 -c "import psycopg2"; node -e "require(\'pg\')"; pgbench --version >/dev/null; psql -XAtqc "select current_user"',
      )) === "reader",
      "Reader preflight failed",
    );
    return await run({ box, execute, logs });
  } finally {
    if (bridge) {
      try {
        docker("stop", "-t", "1", box);
      } catch {}
      bridge.stdin.end();
    }
    for (const s of sockets.values()) s.destroy();
    for (const c of children) c.kill();
    n.stdin.end();
    if (n.exitCode === null && !n.signalCode) {
      const timer = setTimeout(() => n.kill(), 5000);
      try {
        await once(n, "close");
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

import { populate } from "./source.js";
import { checks } from "./checks.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, statfsSync } from "node:fs";
import pg from "pg";
import { setTimeout as wait } from "node:timers/promises";
import { cap, check, id, labInfo, labPath, save, hash } from "./core.js";
const comparison = process.env.QUERYLAB_COMPARISON_IMAGE;
check(
  comparison === undefined || /^sha256:[a-f0-9]{64}$/.test(comparison),
  "INVALID_SPEC comparison image ID",
);
export const image =
  comparison ??
  "postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67";
const profiles = {
  reference: { cpu: 2, memory: 3072, shares: 1024 },
  background: { cpu: 1, memory: 768, shares: 128 },
};
type Profile = keyof typeof profiles;
export function resources(profile: Profile = "reference") {
  check(Object.hasOwn(profiles, profile), "INVALID_SPEC resource profile");
  const { cpu, memory, shares } = profiles[profile];
  return { profile, cpu, memory: memory * 2 ** 20, shares };
}
function docker(...args: string[]) {
  try {
    return execFileSync("docker", args, {
      encoding: "utf8",
      timeout: 60000,
      windowsHide: true,
      stdio: "pipe",
    }).trim();
  } catch {
    throw Error(
      "Docker " +
        args[0] +
        " failed. Start Docker Desktop with Linux containers and run docker pull " +
        image,
    );
  }
}
function local() {
  const host = docker(
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  );
  check(
    /^(npipe:\/\/\/\/\.\/pipe\/docker|unix:\/\/\/)/.test(host) &&
      (!process.env.DOCKER_HOST || process.env.DOCKER_HOST === host),
    "Local Docker required",
  );
}
export function doctor(profile?: Profile) {
  local();
  const limits = resources(
    profile ?? (process.env.QUERYLAB_PROFILE as Profile | undefined),
  );
  const [os, mem, cpu] = docker(
      "info",
      "--format",
      "{{.OSType}} {{.MemTotal}} {{.NCPU}}",
    ).split(" "),
    fs = statfsSync(".");
  check(
    os === "linux" &&
      +mem >= limits.memory &&
      +cpu >= limits.cpu &&
      fs.bavail * fs.bsize >= 8 * 2 ** 30,
    "Requires Linux containers, " +
      limits.cpu +
      " CPUs, " +
      limits.memory / 2 ** 20 +
      " MiB memory, 8 GiB disk",
  );
  return {
    os,
    mem,
    cpu,
    limits,
    node: process.version,
    image,
    imageReady: ready(),
  };
}
function ready() {
  try {
    return !!docker("image", "inspect", "--format", "{{.Id}}", image);
  } catch {
    return false;
  }
}
export type Lab = {
  profile?: Profile;
  lab: string;
  token: string;
  secret?: string;
  container: string;
  port: number;
  fixture: string;
  indexed: boolean;
  status: string;
  created: number;
  meta?: any;
};
export function verify(l: Lab) {
  local();
  check(
    /^[a-f0-9]{64}$/.test(l.container) &&
      docker(
        "inspect",
        "--format",
        '{{.Id}} {{index .Config.Labels "querylab"}}',
        l.container,
      ) ===
        l.container + " " + l.token,
    "CLEANUP_PENDING",
  );
}
export function verifyLimits(l: Lab) {
  const { cpu, memory, shares } = resources(l.profile);
  const actual = JSON.parse(
    docker("inspect", "--format", "{{json .HostConfig}}", l.container),
  );
  check(
    actual.NanoCpus === cpu * 1e9 &&
      actual.Memory === memory &&
      (actual.CpuShares || 1024) === shares,
    "SOURCE_MISMATCH resource limits",
  );
}
export function stop(l: Lab) {
  verify(l);
  docker("rm", "-f", "-v", l.container);
  l.status = "stopped";
  l.token = "";
  delete l.secret;
  save(labPath(l.lab), l);
}
export async function connect(
  l: Lab,
  database = "postgres",
  user = "postgres",
) {
  check(l.port > 0 && l.port !== 5432, "Port unavailable");
  const c = new pg.Client({
    host: "127.0.0.1",
    port: l.port,
    database,
    user,
    password: hash([l.secret || l.token, user]),
    ssl: false,
    connectionTimeoutMillis: 3000,
    options:
      "-c search_path=pg_catalog -c lock_timeout=" +
      cap.lock +
      " -c statement_timeout=" +
      (user === "reader" ? cap.read : cap.build),
  });
  c.on("error", () => {});
  await c.connect();
  return c;
}
export async function using<T>(
  l: Lab,
  db: string,
  fn: (c: pg.Client) => Promise<T>,
  user = "postgres",
) {
  const c = await connect(l, db, user);
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
export async function create(
  lab: string,
  kind = "tiny",
  indexed = false,
  profile?: Profile,
  bootstrap?: (c: pg.Client) => Promise<void>,
) {
  const file = labPath(lab);
  let prev;
  try {
    prev = labInfo(lab);
  } catch (e) {
    if (String(e) !== "Error: LAB_MISSING") throw e;
  }
  check(!prev || prev.status === "stopped", "LAB_BUSY");
  const { limits, imageReady } = doctor(profile);
  check(imageReady, "Run docker pull " + image);
  mkdirSync(".querylab/labs", { recursive: true, mode: 0o700 });
  if (process.platform === "win32") {
    const sid = execFileSync("whoami", ["/user", "/fo", "csv", "/nh"], {
      encoding: "utf8",
      windowsHide: true,
    }).match(/S-1-[0-9-]+/)?.[0];
    check(sid, "Cannot determine private directory owner");
    execFileSync(
      "icacls",
      [
        ".querylab/labs",
        "/inheritance:r",
        "/grant:r",
        "*" + sid + ":(OI)(CI)F",
      ],
      { windowsHide: true, stdio: "pipe" },
    );
  }
  const secret = id(),
    token = id(),
    l: Lab = {
      profile: limits.profile,
      lab,
      token,
      secret,
      container: "",
      port: 0,
      fixture: kind,
      indexed,
      status: "creating",
      created: Date.now(),
    };
  save(file, l);
  try {
    l.container = docker(
      "run",
      "-d",
      "--pull=never",
      "--label",
      "querylab=" + token,
      "--cpus",
      String(limits.cpu),
      "--cpu-shares",
      String(limits.shares),
      "--memory",
      String(limits.memory),
      "-p",
      "127.0.0.1::5432",
      "-e",
      "POSTGRES_PASSWORD=" + hash([secret, "postgres"]),
      image,
      ...(comparison
        ? ["-c", "shared_preload_libraries=pg_stat_statements"]
        : []),
      "-c",
      "timezone=UTC",
      "-c",
      "datestyle=ISO,MDY",
      "-c",
      "jit=off",
      "-c",
      "max_parallel_workers_per_gather=0",
      "-c",
      "work_mem=16MB",
      "-c",
      "fsync=on",
      "-c",
      "synchronous_commit=on",
    );
    save(file, l);
    verifyLimits(l);
    const free = docker(
      "exec",
      l.container,
      "df",
      "-Pk",
      "/var/lib/postgresql/data",
    )
      .split("\n")
      .at(-1)
      ?.trim()
      .split(/\s+/)
      .at(-3);
    check(Number(free) >= 8 * 2 ** 20, "Requires 8 GiB Docker free disk");
    for (let j = 0; !l.port; j++) {
      check(j < 30, "Port unavailable");
      await wait(250);
      l.port = Number(
        docker(
          "inspect",
          "--format",
          '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
          l.container,
        ),
      );
    }
    save(file, l);
    for (let i = 0; ; i++) {
      try {
        await using(l, "postgres", async (c) => {
          await c.query("SELECT 1");
        });
        break;
      } catch (e) {
        if (i > 90) throw e;
        await wait(300);
      }
    }
    await using(l, "postgres", async (c) => {
      for (let r of ["reader", "writer"])
        await c.query(
          "CREATE ROLE " + r + " LOGIN PASSWORD '" + hash([secret, r]) + "'",
        );
      await c.query(
        "ALTER ROLE reader SET default_transaction_read_only=on; REVOKE ALL ON DATABASE postgres FROM PUBLIC; REVOKE ALL ON DATABASE template1 FROM PUBLIC",
      );
      await c.query("CREATE DATABASE base");
      await c.query("REVOKE ALL ON DATABASE base FROM PUBLIC");
    });
    await using(l, "base", async (c) => {
      if (bootstrap) {
        await c.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
        await bootstrap(c);
        return;
      }
      l.meta = await populate(c, kind);
      if (comparison) {
        await c.query(
          "CREATE EXTENSION pg_stat_statements WITH SCHEMA public; CREATE EXTENSION hypopg WITH SCHEMA public; ALTER ROLE reader SET search_path=pg_catalog,public,bench",
        );
      }
      if (indexed)
        await c.query(
          "CREATE INDEX existing ON bench.trips(pu,pickup DESC,id DESC)",
        );
      await c.query(
        "REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA bench TO reader,writer; GRANT SELECT ON bench.trips TO reader,writer; GRANT INSERT,UPDATE(dest,total) ON bench.trips TO writer",
      );
      if (comparison)
        await c.query(
          "GRANT USAGE ON SCHEMA public TO reader; GRANT SELECT ON public.hypopg_list_indexes TO reader",
        );
      await c.query("VACUUM (ANALYZE) bench.trips");
      l.meta.checks = await checks(c);
      l.meta.indexes = (
        await c.query(
          "SELECT indexdef FROM pg_indexes WHERE schemaname='bench' ORDER BY indexname",
        )
      ).rows;
      l.meta.stats = hash(
        (
          await c.query(
            "SELECT * FROM pg_stats WHERE schemaname='bench' ORDER BY attname",
          )
        ).rows,
      );
      l.meta.settings = (
        await c.query(
          "SELECT name,setting FROM pg_settings WHERE name in ('server_version','TimeZone','DateStyle','work_mem','jit','max_parallel_workers_per_gather','synchronous_commit','fsync','shared_buffers','random_page_cost','effective_cache_size')",
        )
      ).rows;
    });
    l.status = "ready";
    save(file, l);
    return l;
  } catch (e) {
    if (l.container) stop(l);
    else {
      l.status = "stopped";
      delete l.secret;
      l.token = "";
      save(file, l);
    }
    throw e;
  }
}
export async function clone<T>(l: Lab, fn: () => Promise<T>, source = "base") {
  return using(l, "postgres", async (c) => {
    await c.query("CREATE DATABASE trial TEMPLATE " + source);
    try {
      await c.query(
        "REVOKE ALL ON DATABASE trial FROM PUBLIC; GRANT CONNECT ON DATABASE trial TO reader,writer",
      );
      return await fn();
    } finally {
      await c.query("DROP DATABASE trial WITH (FORCE)");
    }
  });
}

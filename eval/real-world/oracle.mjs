import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
export async function oracle(image, run) {
  const docker = (...args) =>
    execFileSync("docker", args, { encoding: "utf8", timeout: 60000 }).trim();
  const host = docker(
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  );
  assert.match(host, /^(unix:|npipe:)/);
  assert(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === host);
  const db = docker(
    "run",
    "-d",
    "--rm",
    "--network=none",
    "--pull=never",
    "--cpus=1",
    "--memory=512m",
    "-e",
    "POSTGRES_PASSWORD=" + randomUUID(),
    image,
  );
  try {
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      await wait(500);
      ready =
        spawnSync("docker", [
          "exec",
          db,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ]).status === 0;
    }
    assert(ready, "Oracle failed to start");
    const sql = (text) =>
      docker(
        "exec",
        db,
        "psql",
        "-XqAt",
        "-U",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        text,
      );
    return run(sql);
  } finally {
    docker("rm", "-f", db);
  }
}

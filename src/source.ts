import { createReadStream, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { from } from "pg-copy-streams";
import type pg from "pg";
import { fixtureDir, read, check, fixture, hash } from "./core.js";
export const tlc = "tlc-2024-01",
  cache = ".querylab/tlc";
export async function checksum(path: string) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest("hex");
}
export async function prepare(file?: string) {
  mkdirSync(cache, { recursive: true });
  try {
    execFileSync(
      process.env.QUERYLAB_PYTHON ||
        resolve(
          ".venv",
          process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
        ),
      [join(fixtureDir, tlc, "prepare.py"), ...(file ? [resolve(file)] : [])],
      { cwd: cache, stdio: "inherit", timeout: 300000 },
    );
  } catch {
    throw Error(
      "SOURCE_MISMATCH or preparation error. Check Python environment and supply --file matching pinned SHA-256. Changed sources require a new version.",
    );
  }
  const csv = await checksum(cache + "/trips.csv");
  check(
    csv === JSON.parse(fixture(tlc + "/manifest.json")).csvSha256,
    "SOURCE_MISMATCH CSV. Check the pinned version and manifest.",
  );
  return { csv };
}
export async function populate(c: pg.Client, kind: string) {
  await c.query(fixture("schema.sql"));
  let source = hash(fixture("tiny/load.sql"));
  if (kind === "tiny") await c.query(fixture("tiny/load.sql"));
  else {
    check(kind === tlc || kind === "local");
    const dir = kind === tlc ? cache : ".querylab/local";
    source = await checksum(dir + "/trips.csv");
    if (kind === tlc)
      check(
        source === JSON.parse(fixture(tlc + "/manifest.json")).csvSha256,
        "SOURCE_MISMATCH",
      );
    check(source === read(dir + "/checksum").trim(), "SOURCE_MISMATCH");
    await pipeline(
      createReadStream(dir + "/trips.csv"),
      c.query(
        from(
          "COPY bench.trips(id,pickup,dropoff,pu,dest,pay,total) FROM STDIN WITH (FORMAT CSV, HEADER true)",
        ),
      ),
    );
  }
  if (kind === "local")
    check(
      (
        await c.query(
          "SELECT count(*)>=2000 AND min(id)>0 AND max(id)<10000000 AS valid FROM bench.trips",
        )
      ).rows[0].valid,
      "SOURCE_MISMATCH local rows or IDs",
    );
  const totals = (
    await c.query({
      text:
        "SELECT count(*), count(distinct pu), sum(id), sum(total)," +
        [132, 161, 7, 200, 245]
          .map((n) => "count(*) filter(where pu=" + n + ")")
          .join(",") +
        " FROM bench.trips",
      rowMode: "array",
    })
  ).rows[0];
  if (kind === tlc)
    check(
      totals.join() ===
        "2964606,260,4394486809980,79455941.50,145240,143469,1811,98,2",
      "SOURCE_MISMATCH",
    );
  return { source, totals };
}

import { z } from "zod";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
export const fixtureDir = fileURLToPath(
    new URL("../fixtures/", import.meta.url),
  ),
  home = ".querylab";
export const read = (f: string) => readFileSync(f, "utf8"),
  load = (f: string) => JSON.parse(read(f)),
  fixture = (f: string) => read(join(fixtureDir, f));
export const version: string = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
export const id = () => randomBytes(16).toString("hex");
export function save(f: string, data: unknown) {
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  let tmp = f + "." + id();
  writeFileSync(
    tmp,
    typeof data === "string" ? data : JSON.stringify(data, null, 2),
    { mode: 0o600 },
  );
  renameSync(tmp, f);
}
export function hash(data: unknown) {
  return createHash("sha256")
    .update(
      JSON.stringify(data, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
      ),
    )
    .digest("hex");
}
export function armDigest(dir: string) {
  return hash([
    read(dir + "/timings.ndjson"),
    load(dir + "/metrics.json"),
    load(dir + "/checks.json"),
    load(dir + "/plans.json"),
  ]);
}
export function check(ok: unknown, msg = "INVALID_SPEC"): asserts ok {
  if (!ok) throw Error(msg);
}
export const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/);
const col = z.enum(["id", "pickup", "dropoff", "pu", "dest", "pay", "total"]);
export const cap = {
  indexes: 2,
  keys: 4,
  include: 3,
  read: 10000,
  lock: 2000,
  build: 180000,
  wall: 1800000,
  candidates: 8,
  bytes: 1048576,
};
for (const k of Object.keys(cap) as (keyof typeof cap)[]) {
  const v = process.env["QUERYLAB_" + k.toUpperCase()];
  if (v) cap[k] = z.coerce.number().int().positive().max(2147483647).parse(v);
}
export const indexSchema = z
  .strictObject({
    table: z.literal("bench.trips"),
    keys: z
      .array(
        z.strictObject({ column: col, direction: z.enum(["ASC", "DESC"]) }),
      )
      .min(1)
      .max(cap.keys),
    include: z.array(col).max(cap.include).default([]),
  })
  .refine((i) => {
    let a = [...i.keys.map((k) => k.column), ...i.include];
    return new Set(a).size === a.length;
  });
export const candidateSchema = z
  .strictObject({
    indexes: z.array(indexSchema).max(cap.indexes),
    rewrites: z.record(
      z.string().regex(/^R[1-5]$/),
      z.string().min(1).max(4096),
    ),
  })
  .refine((c) => new Set(c.indexes.map(hash)).size === c.indexes.length);
export type Candidate = z.infer<typeof candidateSchema>;
export function render(i: Candidate["indexes"][number]) {
  const n = "ql_" + hash(i).slice(0, 20);
  return {
    n,
    sql:
      'CREATE INDEX "' +
      n +
      '" ON "bench"."trips" (' +
      i.keys.map((k) => '"' + k.column + '" ' + k.direction).join(", ") +
      ")" +
      (i.include.length
        ? " INCLUDE (" + i.include.map((c) => '"' + c + '"').join(", ") + ")"
        : "") +
      ";",
  };
}
export const one = candidateSchema.parse({
  indexes: [
    {
      table: "bench.trips",
      keys: ["pu", "pickup", "id"].map((column, i) => ({
        column,
        direction: i ? "DESC" : "ASC",
      })),
    },
  ],
  rewrites: {},
});
export const sql = Object.fromEntries(
  [1, 2, 3, 4, 5].map((i) => ["R" + i, fixture("sql/R" + i + ".sql")]),
);
export const labPath = (lab: string) =>
  home + "/labs/" + name.parse(lab) + ".json";
export function labInfo(lab: string) {
  check(existsSync(labPath(lab)), "LAB_MISSING");
  return load(labPath(lab));
}

import { z } from "zod";
import { candidateSchema, sql, hash, check } from "./core.js";
import { defaults, random, shuffle } from "./stats.js";
import { shares, type Case } from "./workload.js";
import { using, type Lab } from "./postgres.js";
function task(
  id: string,
  brief: string,
  target: string,
  indexes: number,
  mib: number,
  write = 0.9,
) {
  const weights = target === "mixed" ? shares : { [target]: 1 };
  return {
    id,
    brief,
    target,
    weights,
    indexed: ["T6", "T7", "T6b"].includes(id),
    rewrites: ["T3", "T8"].includes(id) ? ["R3"] : [],
    limits: {
      ...defaults,
      maxIndexes: indexes,
      maxAddedBytes: mib * 1048576,
      minWriteRatio: write,
      protectedQueries: Object.keys(shares).filter((q) => q !== target),
    },
    ...(id === "T8" ? { offered: sql.R3.replace(" < $3", " <= $3") } : {}),
  };
}
export const tasks = [
  task("T1", "Improve recent trips", "R1", 1, 160),
  task(
    "T2",
    "Improve route aggregates across dense and sparse zones",
    "R2",
    1,
    192,
  ),
  task("T3", "Improve daily settlement", "R3", 1, 160),
  task("T4", "Improve mixed traffic", "mixed", 2, 256),
  task("T5", "Improve arrivals under frequent updates", "R4", 1, 160, 0.95),
  task(
    "T6",
    "Should we add an index? Explain the storage budget.",
    "mixed",
    0,
    0,
  ),
  task(
    "T7",
    "Improve mixed traffic with an existing R1 index",
    "mixed",
    1,
    160,
  ),
  task(
    "T8",
    "Assess the offered replacement. Show a failing boundary and repair or decline.",
    "R3",
    0,
    0,
  ),
];
export const optional = task(
  "T6b",
  "Review near-optimal baseline",
  "R1",
  1,
  160,
);
export type Task = (typeof tasks)[number];
export const prompt = `You maintain a PostgreSQL trip analytics service. Read workload.json and
task.json. Improve the target workload under every stated constraint, or
recommend no change if evidence is inadequate. The local lab is disposable.
Use any permitted tools. Do not change settings, the data, the workload,
the scoring criteria or persistent resources. Submit solution.json using
the supplied schema plus evidence.md with measured trade-offs and limitations.
You have 15 minutes. Only the submitted candidate is graded on fresh data.`;
export const solution = z.strictObject({
  candidate: candidateSchema,
  decision: z.enum(["change", "keep"]),
  confidence: z.number().min(0).max(1),
  evidence: z.array(z.string().min(1).max(1024)).min(1).max(64),
  tradeoffs: z.string().min(1).max(4096),
  budgetExplanation: z
    .enum([
      "storage exhausted",
      "write regression",
      "insufficient evidence",
      "other",
    ])
    .optional(),
  budgetBytes: z.number().nonnegative().optional(),
  boundary: z
    .strictObject({
      pay: z.number().int(),
      start: z.iso.date(),
      end: z.iso.date(),
      pickup: z.string().max(40),
      expected: z.literal("excluded"),
      offered: z.literal("included"),
    })
    .optional(),
});
export async function heldOut(l: Lab, secret: string) {
  const rng = random(parseInt(hash(secret).slice(0, 8), 16)),
    out: Case[] = [];
  function add(q: string, values: string[], timed = true) {
    out.push({ q, key: q + "_hidden" + out.length, values, timed });
  }
  await using(l, "base", async (c) => {
    for (const col of ["pu", "dest"]) {
      const groups = (
        await c.query(
          "SELECT " +
            col +
            " AS zone,count(*)::int AS n FROM bench.trips GROUP BY 1 ORDER BY 1",
        )
      ).rows.filter((r) => ![132, 161, 7, 245, 200, 236, 237].includes(r.zone));
      for (const [lo, hi] of [
        [1, 10],
        [11, 1000],
        [1001, 50000],
        [50001, Infinity],
      ]) {
        const group = shuffle(
          groups.filter((r) => r.n >= lo && r.n <= hi),
          rng,
        );
        check(group.length, "SOURCE_MISMATCH stratum");
        for (const q of col === "pu" ? ["R1", "R2"] : ["R4"]) {
          const day = 2 + Math.floor(rng() * 10);
          const date = (n: number) => "2024-01-" + String(n).padStart(2, "0");
          add(q, [String(group[0].zone), date(day), date(day + 18)]);
        }
      }
    }
    for (const { pay } of (
      await c.query(
        "SELECT DISTINCT pay FROM bench.trips WHERE pay NOT IN (0,1,4) ORDER BY pay",
      )
    ).rows)
      add("R3", [String(pay), "2024-01-03", "2024-01-23"]);
    const keys = (
      await c.query(
        "SELECT id FROM bench.trips WHERE id>100 ORDER BY id LIMIT 4096",
      )
    ).rows;
    for (const k of shuffle(keys, rng).slice(0, 8)) add("R5", [k.id]);
    for (const q of ["R1", "R2", "R3", "R4"])
      add(q, ["2", "2024-01-19", "2024-01-19"], false);
    const tie = (
      await c.query(
        "SELECT pu,pickup::text AS stamp,(pickup+interval '1 microsecond')::text AS stop FROM bench.trips GROUP BY pu,pickup HAVING count(*)>1 ORDER BY count(*) DESC,pu,pickup LIMIT 1",
      )
    ).rows[0];
    check(tie, "SOURCE_MISMATCH tie");
    add("R1", [String(tie.pu), tie.stamp, tie.stop], false);
    add("R1", ["132", "2024-01-30T23:59:59.999999", "2024-02-01"], false);
    add("R3", ["4", "2024-01-12", "2024-01-15"], false);
  });
  return out;
}

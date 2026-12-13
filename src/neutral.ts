import { createInterface } from "node:readline";
import { z } from "zod";
import { indexSchema, hash, render, check } from "./core.js";
import { using, clone } from "./postgres.js";
import { locked, ready } from "./jobs.js";
import { ids } from "./measure.js";
import { safe } from "./api.js";
const request = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("reset") }),
  z.strictObject({ op: z.literal("batch") }),
  z.strictObject({ op: z.literal("connect") }),
  z.strictObject({ op: z.literal("index"), index: indexSchema }),
]);
// Operator launches this outside the workspace. Only the reader secret crosses stdio.
export async function neutral(lab: string) {
  const l = ready(lab);
  const lines = createInterface({ input: process.stdin, terminal: false })[
    Symbol.asyncIterator
  ]();
  await locked(lab, async () => {
    const keys = await ids(l);
    let open = true;
    while (open)
      await clone(l, async () => {
        let batch = 0;
        while (true) {
          const { value, done } = await lines.next();
          if (done) {
            open = false;
            return;
          }
          try {
            check(value.length < 8192);
            const r = request.parse(JSON.parse(value));
            if (r.op === "reset") {
              console.log(JSON.stringify({ reset: true }));
              return;
            }
            if (r.op === "connect") {
              console.log(
                JSON.stringify({
                  user: "reader",
                  password: hash([l.secret || l.token, "reader"]),
                  database: "trial",
                  host: "127.0.0.1",
                  port: l.port,
                }),
              );
              continue;
            }
            if (r.op === "batch") {
              const a = batch * 100,
                b = a + Math.floor(keys.length / 2);
              check(b + 100 <= keys.length, "BUDGET");
              await using(
                l,
                "trial",
                async (c) => {
                  await c.query("BEGIN");
                  check(
                    (
                      await c.query(
                        "INSERT INTO bench.trips SELECT id+10000000,pickup,dropoff,pu,dest,pay,total FROM bench.trips WHERE id=ANY($1::bigint[]) ORDER BY id",
                        [keys.slice(a, a + 100)],
                      )
                    ).rowCount === 100,
                  );
                  check(
                    (
                      await c.query(
                        "UPDATE bench.trips SET total=total+0.01,dest=dest%260+1 WHERE id=ANY($1::bigint[])",
                        [keys.slice(b, b + 100)],
                      )
                    ).rowCount === 100,
                  );
                  await c.query("COMMIT");
                },
                "writer",
              );
              console.log(JSON.stringify({ committed: ++batch }));
              continue;
            }
            const idx = render(r.index);
            await using(l, "trial", (c) => c.query(idx.sql));
            console.log(JSON.stringify({ index: idx.n }));
          } catch (e) {
            console.log(JSON.stringify({ error: safe(e) }));
          }
        }
      });
  });
}

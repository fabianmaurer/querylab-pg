import type pg from "pg";
import { createHash } from "node:crypto";
import { cap, check, sql } from "./core.js";
import { cases, type Case } from "./workload.js";
export function query(c: pg.Client, t: Case, reads = sql) {
  return c.query({
    text: reads[t.q],
    values: t.values,
    rowMode: "array",
    types: { getTypeParser: () => (v: string) => v },
  });
}
export async function checks(
  c: pg.Client,
  reads = sql,
  list = cases,
  unordered: string[] = [],
  guard?: () => void,
) {
  const out: Record<string, { count: number; digest: string }> = {};
  for (const t of list) {
    guard?.();
    const r = await query(c, t, reads);
    const fields = r.fields.map((f) => [f.name, f.dataTypeID]);
    check(
      r.fields.every((f) =>
        [16, 20, 21, 23, 25, 1043, 1082, 1114, 1700].includes(f.dataTypeID),
      ),
      "UNSUPPORTED_SQL",
    );
    let size = 0;
    function frame(s: string | null) {
      if (s === null) {
        check(++size <= cap.bytes, "BUDGET result bytes");
        return Buffer.from([0]);
      }
      const data = Buffer.from(s);
      size += data.length + 5;
      check(size <= cap.bytes, "BUDGET result bytes");
      const head = Buffer.alloc(5);
      head[0] = 1;
      head.writeUInt32BE(data.length, 1);
      return Buffer.concat([head, data]);
    }
    const h = createHash("sha256").update(frame(JSON.stringify(fields)));
    const rows = r.rows.map((row) => Buffer.concat(row.map(frame)));
    if (unordered.includes(t.q)) rows.sort(Buffer.compare);
    for (const row of rows) h.update(row);
    out[t.key] = { count: rows.length, digest: h.digest("hex") };
  }
  return out;
}

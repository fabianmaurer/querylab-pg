import { z } from "zod";
import type pg from "pg";
import { cap, check, hash, id } from "./core.js";
import { create, clone, stop, using } from "./postgres.js";
import { locked } from "./jobs.js";
import { inspectSelect } from "./suiteSql.js";

const name = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);
const sql = z.string().trim().min(1).max(8192);
const cell = z.union([
  z.null(),
  z.boolean(),
  z
    .string()
    .max(512)
    .refine((v) => !v.includes("\0")),
  z.number().refine((n) => Math.abs(n) <= Number.MAX_SAFE_INTEGER),
]);
const table = z.strictObject({
  name,
  columns: z
    .array(
      z.strictObject({
        name,
        type: z.enum([
          "integer",
          "bigint",
          "numeric",
          "text",
          "boolean",
          "date",
          "timestamp",
          "timestamptz",
          "uuid",
        ]),
      }),
    )
    .min(1)
    .max(32),
  rows: z.array(z.array(cell).max(32)).max(1000),
});
export const suiteSchema = z
  .strictObject({
    baseline: sql,
    order: z.enum(["ordered", "multiset"]),
    tables: z.array(table).min(1).max(8),
    cases: z
      .array(z.strictObject({ name, values: z.array(cell).max(16) }))
      .min(1)
      .max(32),
    removeOne: z.boolean().default(false),
    showValues: z.boolean().default(false),
  })
  .superRefine((s, ctx) => {
    const unique = (list: { name: string }[]) =>
      new Set(list.map((x) => x.name)).size === list.length;
    const rows = s.tables.reduce((sum, t) => sum + t.rows.length, 0);
    if (
      !unique(s.tables) ||
      !unique(s.cases) ||
      s.tables.some(
        (t) =>
          !unique(t.columns) ||
          t.rows.some((r) => r.length !== t.columns.length),
      ) ||
      s.cases.some((c) => c.values.length !== s.cases[0].values.length)
    )
      ctx.addIssue({
        code: "custom",
        message: "Use unique names and matching row and parameter widths.",
      });
    if (s.removeOne && (rows + 1) * s.cases.length > 128)
      ctx.addIssue({
        code: "custom",
        message: "Limit removeOne to 128 case and fixture combinations.",
      });
  });
export type Suite = z.output<typeof suiteSchema>;
export const rewriteSchema = z.strictObject({
  sql: sql.describe(
    "One parameterized SELECT against the declared app tables. Preserve aliases and result types.",
  ),
});

export function suiteError(err: unknown) {
  if (err instanceof z.ZodError)
    return (
      "INVALID_SPEC " +
      err.issues
        .slice(0, 3)
        .map((i) => i.path.join(".") + " " + i.code)
        .join(", ")
    );
  const message = err instanceof Error ? err.message : "";
  if (
    /^(UNSUPPORTED_SQL |QUERY_ERROR |BUDGET |Run docker pull |Requires Linux containers|Local Docker required|Docker |TIMEOUT$|CANCELLED$|LAB_BUSY$|CLEANUP_PENDING$)/.test(
      message,
    )
  )
    return message.slice(0, 300);
  if (err instanceof SyntaxError) return "INVALID_SPEC fixture JSON";
  if ((err as NodeJS.ErrnoException)?.code === "ENOENT")
    return "File missing. Check the suite and SQL paths.";
  return "REVIEW_FAILED Check fixture types, local Docker and querylab doctor.";
}

export async function prepareSuite(input: unknown) {
  const suite = suiteSchema.parse(input);
  check(Buffer.byteLength(JSON.stringify(suite)) <= 1048576, "BUDGET fixture");
  await inspectSelect(suite.baseline, suite);
  return suite;
}

export function describeSuite(s: Suite) {
  return {
    baseline: s.baseline,
    order: s.order,
    removeOne: s.removeOne,
    showValues: s.showValues,
    tables: s.tables.map((t) => ({
      name: "app." + t.name,
      columns: t.columns,
      rowCount: t.rows.length,
    })),
    cases: s.cases.map((c) => c.name),
    parameterCount: s.cases[0].values.length,
  };
}

// The reader sees only views. The hidden row number identifies one omitted
// row even when several rows are identical. Probes never mutate the fixture.
async function install(c: pg.Client, s: Suite) {
  await c.query(
    "CREATE SCHEMA source; CREATE SCHEMA app; GRANT USAGE ON SCHEMA app TO reader",
  );
  let offset = 0;
  for (const t of s.tables) {
    const cols = t.columns.map((x) => '"' + x.name + '"');
    const table = '"' + t.name + '"';
    await c.query(
      "CREATE TABLE source." +
        table +
        " (_ql integer, " +
        cols.map((v, i) => v + " " + t.columns[i].type).join(", ") +
        ")",
    );
    for (let i = 0; i < t.rows.length; i += 100) {
      const values: unknown[] = [];
      const tuples = t.rows
        .slice(i, i + 100)
        .map(
          (row) =>
            "(" +
            [++offset, ...row].map((v) => "$" + values.push(v)).join(",") +
            ")",
        );
      await c.query(
        "INSERT INTO source." + table + " VALUES " + tuples.join(","),
        values,
      );
    }
    await c.query("VACUUM (ANALYZE) source." + table);
    await c.query(
      "CREATE VIEW app." +
        table +
        " AS SELECT " +
        cols.join(",") +
        " FROM source." +
        table +
        " WHERE _ql <> current_setting('querylab.omit')::integer; GRANT SELECT ON app." +
        table +
        " TO reader",
    );
  }
}

async function results(
  c: pg.Client,
  text: string,
  values: Suite["cases"][number]["values"],
  order: Suite["order"],
  guard: () => void,
) {
  guard();
  await c.query({
    text: "DECLARE ql NO SCROLL CURSOR FOR " + text,
    values,
    queryMode: "extended",
  } as pg.QueryConfig);
  let fields: [string, number][] = [];
  let bytes = 0;
  const rows: string[] = [];
  for (;;) {
    guard();
    const result = await c.query({
      text: "FETCH FORWARD 32 FROM ql",
      rowMode: "array",
      types: { getTypeParser: () => (v: string) => v },
    });
    fields = result.fields.map((f) => [f.name, f.dataTypeID]);
    for (const row of result.rows) {
      const key = JSON.stringify(row);
      bytes += Buffer.byteLength(key);
      check(bytes <= cap.bytes && rows.length < 10000, "BUDGET result");
      rows.push(key);
    }
    if (result.rows.length < 32) break;
  }
  await c.query("CLOSE ql");
  if (order === "multiset") rows.sort();
  return { fields, rows };
}

type Result = Awaited<ReturnType<typeof results>>;
function difference(a: Result, b: Result, show: boolean) {
  const counts = { expectedRows: a.rows.length, actualRows: b.rows.length };
  if (hash(a.fields) !== hash(b.fields)) {
    const i = Array.from(
      { length: Math.max(a.fields.length, b.fields.length) },
      (_, i) => i,
    ).find((i) => JSON.stringify(a.fields[i]) !== JSON.stringify(b.fields[i]))!;
    return {
      ...counts,
      kind: "columns" as const,
      column: i + 1,
      expected: a.fields.at(i) ?? null,
      actual: b.fields.at(i) ?? null,
    };
  }
  let i = 0;
  while (i < a.rows.length && a.rows[i] === b.rows[i]) i++;
  if (i === a.rows.length && i === b.rows.length) return;
  const left = a.rows[i] ? JSON.parse(a.rows[i]) : null,
    right = b.rows[i] ? JSON.parse(b.rows[i]) : null;
  const col = a.fields.findIndex((_, j) => left?.[j] !== right?.[j]);
  const preview = (v: string | null | undefined) =>
    v == null ? v : v.slice(0, 128);
  return {
    ...counts,
    kind:
      a.rows.length === b.rows.length
        ? ("value_or_order" as const)
        : ("row_count" as const),
    position: i + 1,
    column: a.fields[col]?.[0],
    ...(show
      ? { expected: preview(left?.[col]), actual: preview(right?.[col]) }
      : {}),
  };
}

export async function checkRewrite(
  input: z.input<typeof suiteSchema>,
  candidate: string,
  signal?: AbortSignal,
) {
  const suite = await prepareSuite(input);
  const text = sql.parse(candidate);
  await inspectSelect(text, suite);
  const start = Date.now(),
    lab = "review-" + id();
  const guard = () => {
    check(!signal?.aborted, "CANCELLED");
    check(Date.now() - start < cap.wall, "TIMEOUT");
  };
  guard();
  return locked(lab, async () => {
    const l = await create(lab, "review", false, "background", (c) =>
      install(c, suite),
    );
    try {
      return await clone(l, () =>
        using(
          l,
          "trial",
          async (c) => {
            await c.query("BEGIN READ ONLY; SET LOCAL search_path=pg_catalog");
            const probes = [
              null,
              ...(suite.removeOne
                ? suite.tables.flatMap((t) =>
                    t.rows.map((_, i) => ({
                      table: "app." + t.name,
                      row: i + 1,
                    })),
                  )
                : []),
            ];
            let checked = 0;
            const report = {
              suiteHash: hash(suite),
              rewriteHash: hash(text),
              order: suite.order,
              planned: probes.length * suite.cases.length,
            };
            for (const [index, omitted] of probes.entries()) {
              guard();
              await c.query("SELECT set_config('querylab.omit',$1,true)", [
                String(index),
              ]);
              for (const test of suite.cases) {
                const run = async (statement: string, side: string) => {
                  try {
                    return await results(
                      c,
                      statement,
                      test.values,
                      suite.order,
                      guard,
                    );
                  } catch (err: any) {
                    if (err.code === "57014") throw Error("TIMEOUT");
                    if (/^[A-Z0-9]{5}$/.test(err.code))
                      throw Error(
                        "QUERY_ERROR " +
                          side +
                          " case " +
                          test.name +
                          " SQLSTATE " +
                          err.code,
                      );
                    throw err;
                  }
                };
                const diff = difference(
                  await run(suite.baseline, "baseline"),
                  await run(text, "rewrite"),
                  suite.showValues,
                );
                checked++;
                if (diff)
                  return {
                    ...report,
                    valid: false as const,
                    checked,
                    case: test.name,
                    omitted,
                    difference: diff,
                  };
              }
            }
            guard();
            return { ...report, valid: true as const, checked };
          },
          "reader",
        ),
      );
    } finally {
      stop(l);
    }
  });
}

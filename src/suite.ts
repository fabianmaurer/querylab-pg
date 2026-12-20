import { z } from "zod";
import type pg from "pg";
import { cap, check, hash, id } from "./core.js";
import { create, clone, stop, using } from "./postgres.js";
import { locked } from "./jobs.js";
import { inspectSelect } from "./suiteSql.js";
import { installFixture, mutationPolicy, type FixturePlan } from "./fixture.js";

const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/);
export const sql = z.string().trim().min(1).max(8192);
export const cell = z.union([
  z.null(),
  z.boolean(),
  z
    .string()
    .max(512)
    .refine((v) => !v.includes("\0")),
  z.number().refine((n) => Math.abs(n) <= Number.MAX_SAFE_INTEGER),
]);
export const tableSchema = z.strictObject({
  name,
  columns: z
    .array(
      z.strictObject({
        name,
        nullable: z.boolean().optional(),
        primaryKey: z.boolean().optional(),
        unique: z.boolean().optional(),
        modifiers: z
          .array(z.number().int().min(0).max(10485760))
          .min(1)
          .max(2)
          .optional(),
        references: z.strictObject({ table: name, column: name }).optional(),
        type: z.enum([
          "integer",
          "smallint",
          "varchar",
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
    tables: z.array(tableSchema).min(1).max(8),
    cases: z
      .array(z.strictObject({ name, values: z.array(cell).max(16) }))
      .min(1)
      .max(32),
    removeOne: z.boolean().default(false),
    mutations: z.boolean().optional(),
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
    for (const [ti, t] of s.tables.entries()) {
      if (t.columns.filter((c) => c.primaryKey).length > 1)
        ctx.addIssue({
          code: "custom",
          path: ["tables", ti],
          message: "Only one single-column primary key is supported.",
        });
      for (const [ci, col] of t.columns.entries()) {
        const path = ["tables", ti, "columns", ci];
        if (col.modifiers) {
          const [p, d] = col.modifiers;
          if (
            !(col.type === "numeric"
              ? p > 0 && p <= 1000 && (d === undefined || d <= p)
              : col.type === "varchar"
                ? p > 0 && d === undefined
                : col.type.startsWith("timestamp") && d === undefined && p <= 6)
          )
            ctx.addIssue({
              code: "custom",
              path,
              message: "Unsupported type modifier.",
            });
        }
        if (col.primaryKey && col.nullable)
          ctx.addIssue({
            code: "custom",
            path,
            message: "Primary keys cannot be nullable.",
          });
        if (
          (col.primaryKey || col.nullable === false) &&
          t.rows.some((row) => row[ci] === null)
        )
          ctx.addIssue({
            code: "custom",
            path,
            message: "NULL in a required column.",
          });
        const ref = col.references;
        if (!ref) continue;
        const parent = s.tables
          .find((t) => t.name === ref.table)
          ?.columns.find((c) => c.name === ref.column);
        if (
          !parent ||
          !(parent.primaryKey || parent.unique) ||
          col.type !== parent.type
        )
          ctx.addIssue({
            code: "custom",
            path,
            message:
              "Reference a matching primary or unique column of the same type.",
          });
      }
    }
    if (
      s.removeOne &&
      !mutationPolicy(s).mutations &&
      (rows + 1) * s.cases.length > 128
    )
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
        .map(
          (i) =>
            i.path.join(".") + " " + (i.code === "custom" ? i.message : i.code),
        )
        .join(", ")
    );
  const message = err instanceof Error ? err.message : "";
  if (/^(INVALID_FIXTURE|UNSUPPORTED_SCHEMA|INVALID_PARAMETERS) /.test(message))
    return message.slice(0, 200);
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

async function prepare(input: unknown) {
  const suite = suiteSchema.parse(input);
  check(Buffer.byteLength(JSON.stringify(suite)) <= 1048576, "BUDGET fixture");
  const boundaries = await inspectSelect(suite.baseline, suite);
  return { suite, boundaries };
}

export async function prepareSuite(input: unknown) {
  return (await prepare(input)).suite;
}

export function describeSuite(s: Suite) {
  return {
    baseline: s.baseline,
    order: s.order,
    removeOne: s.removeOne,
    ...mutationPolicy(s),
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
  return runReview(input, candidate, signal, false);
}

// Only the one-call verifier exposes generated data. Never include a fixed
// suite's rows in MCP responses, even when it enables difference previews.
async function witness(
  c: pg.Client,
  suite: Suite,
  test: Suite["cases"][number],
  a: Result,
  b: Result,
  position: number,
) {
  const preview = (result: Result) => {
    const row = result.rows[position - 1];
    if (!row) return null;
    return {
      columns: result.fields.map((f) => f[0]),
      values: JSON.parse(row).map(
        (v: string | null) => v?.slice(0, 128) ?? null,
      ),
    };
  };
  const tables = [];
  let size = 0;
  for (const t of suite.tables) {
    const { rows } = await c.query({
      text: 'SELECT * FROM app."' + t.name + '"',
      rowMode: "array",
      types: { getTypeParser: () => (v: string) => v },
    });
    size += Buffer.byteLength(JSON.stringify(rows));
    if (size > 16384)
      return {
        truncated: true,
        originalResult: preview(a),
        candidateResult: preview(b),
      };
    tables.push({ name: t.name, columns: t.columns.map((x) => x.name), rows });
  }
  return {
    truncated: false,
    tables,
    parameters: test.values,
    originalResult: preview(a),
    candidateResult: preview(b),
  };
}

export async function runReview(
  input: z.input<typeof suiteSchema>,
  candidate: string,
  signal: AbortSignal | undefined,
  generated: boolean,
) {
  const { suite, boundaries } = await prepare(input);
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
    let plan!: FixturePlan;
    const l = await create(lab, "review", false, "background", async (c) => {
      plan = await installFixture(c, suite, boundaries, guard);
    });
    try {
      return await clone(l, () =>
        using(
          l,
          "trial",
          async (c) => {
            await c.query("BEGIN READ ONLY; SET LOCAL search_path=pg_catalog");
            const { probes, coverage } = plan;
            let checked = 0;
            let nonemptyChecks = 0;
            const report = {
              suiteHash: hash(suite),
              rewriteHash: hash(text),
              order: suite.order,
              planned: probes.length * suite.cases.length,
              ...mutationPolicy(suite),
              ...(coverage && { coverage }),
            };
            for (const [index, probe] of probes.entries()) {
              guard();
              await c.query(
                "SELECT set_config('querylab.omit',$1,true), set_config('querylab.probe',$2,true)",
                [String(probe.id), String(index)],
              );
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
                const original = await run(suite.baseline, "baseline");
                const proposed = await run(text, "rewrite");
                if (original.rows.length) nonemptyChecks++;
                const diff = difference(original, proposed, suite.showValues);
                checked++;
                if (diff)
                  return {
                    ...report,
                    status: "different" as const,
                    valid: false as const,
                    checked,
                    case: test.name,
                    omitted: probe.omitted,
                    ...(probe.mutation && { mutation: probe.mutation }),
                    difference: diff,
                    ...(generated && {
                      counterexample: await witness(
                        c,
                        suite,
                        test,
                        original,
                        proposed,
                        "position" in diff ? diff.position! : 1,
                      ),
                    }),
                  };
              }
            }
            guard();
            if (!nonemptyChecks)
              return {
                ...report,
                status: "inconclusive" as const,
                valid: null,
                checked,
                nonemptyChecks,
                explanation:
                  "Both queries returned no rows on every input. Add matching rows or adjust the synthetic bindings and retry.",
              };
            return {
              ...report,
              status: "matched" as const,
              valid: true as const,
              checked,
              nonemptyChecks,
            };
          },
          "reader",
        ),
      );
    } finally {
      stop(l);
    }
  });
}

import { parse, scan } from "libpg-query";
import { z } from "zod";
import { check } from "./core.js";
import { parseSchema, type Table, type Cell, type Column } from "./schema.js";
import { sql, cell, prepareSuite, runReview } from "./suite.js";
import { inspectSelect } from "./suiteSql.js";

export const verifySchema = z.strictObject({
  schema: z
    .string()
    .min(1)
    .max(262144)
    .describe(
      "PostgreSQL CREATE TABLE statements, including referenced tables. Plain schema SQL only. Never include credentials or real data.",
    ),
  original: sql.describe(
    "Original PostgreSQL SELECT. Use unqualified tables or a single schema and contiguous $1, $2 parameters.",
  ),
  candidate: sql.describe(
    "Proposed SELECT with the same result names and parameter numbers.",
  ),
  cases: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/),
        values: z.array(cell).max(16),
      }),
    )
    .min(1)
    .max(32)
    .optional()
    .describe(
      "Optional synthetic bindings in parameter order. Otherwise inferred from casts and direct comparisons.",
    ),
  order: z
    .enum(["ordered", "multiset"])
    .optional()
    .describe(
      "Defaults to ordered for an ordered original. Give deterministic tie-breakers when ordering or limiting.",
    ),
});
export type VerificationInput = z.input<typeof verifySchema>;

type Parsed = Awaited<ReturnType<typeof parseSchema>>;
type Kind = Column["type"];
const casts = new Map<string, Kind>([
  ["int2", "smallint"],
  ["int4", "integer"],
  ["int8", "bigint"],
  ["numeric", "numeric"],
  ["date", "date"],
  ["timestamp", "timestamp"],
  ["timestamptz", "timestamptz"],
  ["bool", "boolean"],
  ["text", "text"],
  ["uuid", "uuid"],
]);
const uuid = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const date = (n: number) =>
  new Date(Date.UTC(2025, 0, 1 + n)).toISOString().slice(0, 10);
function value(type: Kind, n: number): Cell {
  switch (type) {
    case "date":
      return date(n);
    case "timestamp":
      return date(n) + " 00:00:00";
    case "timestamptz":
      return date(n) + "T00:00:00Z";
    case "uuid":
      return uuid(n + 20);
    case "text":
    case "varchar":
      return String.fromCharCode(97 + n);
    case "boolean":
      return n % 2 === 0;
    default:
      return n;
  }
}

// Collect just enough evidence for fixture generation. The original validator
// checks both SELECTs again after qualification, before any database starts.
async function analyze(text: string, schema: Parsed) {
  check(!text.includes("\0"), "UNSUPPORTED_SQL invalid character");
  const parsed = await parse(text).catch(() => {
    throw Error("UNSUPPORTED_SQL syntax");
  });
  const select = (parsed.stmts?.[0]?.stmt as any)?.SelectStmt;
  check(
    parsed.stmts?.length === 1 &&
      select &&
      !select.withClause &&
      !select.intoClause &&
      select.op === "SETOP_NONE",
    "UNSUPPORTED_SQL expected one SELECT",
  );
  type Source = { alias: string; table: Table };
  const outer: Source[] = [];
  const edits = new Map<number, boolean>();
  const qualify = (pos: number, ns?: string) => {
    check(
      !ns || ns === schema.namespace || ns === "app",
      "UNSUPPORTED_SQL use the supplied table schema",
    );
    if (ns !== "app") edits.set(pos, !!ns);
  };
  const hints = new Map<number, Kind>();
  const cutoffs = new Map<Column, { literal?: Cell; parameter?: number }[]>();
  const expressions: { a: any; scope: Source[] }[] = [];
  let arity = 0;
  const stack: { node: any; scope: Source[] }[] = [
    { node: select, scope: outer },
  ];
  while (stack.length) {
    const { node, scope } = stack.pop()!;
    if (!node || typeof node !== "object") continue;
    if (node.RangeVar) {
      const r = node.RangeVar;
      const table = schema.tables.find((t) => t.name === r.relname);
      check(table && !r.catalogname, "UNSUPPORTED_SQL unknown table in schema");
      qualify(r.location, r.schemaname);
      scope.push({ alias: r.alias?.aliasname ?? table.name, table });
    }
    const f = node.ColumnRef?.fields;
    if (f?.length === 3) qualify(node.ColumnRef.location, f[0].String?.sval);
    if (node.ParamRef) arity = Math.max(arity, node.ParamRef.number);
    const cast = node.TypeCast;
    if (cast?.arg?.ParamRef) {
      const type = casts.get(cast.typeName.names.at(-1).String.sval);
      if (type) hints.set(cast.arg.ParamRef.number, type);
    }
    if (node.A_Expr) expressions.push({ a: node.A_Expr, scope });
    const nested: Source[] = node.SubLink ? [] : scope;
    for (const child of Object.values(node))
      stack.push({ node: child, scope: nested });
  }
  check(arity <= 16, "INVALID_PARAMETERS use at most 16 parameters");
  const learn = (left: any, right: any, scope: Source[]) => {
    const fields = left?.ColumnRef?.fields;
    if (!fields) return;
    const alias = fields.at(-2)?.String?.sval;
    const resolve = (sources: Source[]) =>
      sources
        .filter((s) => !alias || s.alias === alias)
        .flatMap((s) =>
          s.table.columns.filter((c) => c.name === fields.at(-1)?.String?.sval),
        );
    let matches = resolve(scope);
    if (!matches.length && scope !== outer) matches = resolve(outer);
    if (matches.length !== 1) return;
    const col = matches[0];
    const other = right?.TypeCast?.arg ?? right;
    const p = other?.ParamRef?.number;
    const entries = cutoffs.get(col) ?? [];
    cutoffs.set(col, entries);
    if (p) {
      if (!hints.has(p)) hints.set(p, col.type);
      entries.push({ parameter: p });
    }
    const lit = other?.A_Const;
    if (lit && !lit.isnull) {
      const v =
        lit.sval?.sval ??
        lit.fval?.fval ??
        (lit.boolval ? !!lit.boolval.boolval : (lit.ival?.ival ?? 0));
      if (String(v).length <= 128) entries.push({ literal: v });
    }
  };
  for (const { a, scope } of expressions.reverse()) {
    if (["=", "<", ">", "<=", ">=", "<>"].includes(a.name?.[0]?.String?.sval)) {
      learn(a.lexpr, a.rexpr, scope);
      learn(a.rexpr, a.lexpr, scope);
    }
  }
  for (const arg of [select.limitCount, select.limitOffset]) {
    if (arg?.ParamRef) hints.set(arg.ParamRef.number, "integer");
  }
  // PostgreSQL locations are UTF-8 byte offsets, including inside comments.
  let bytes = Buffer.from(text);
  const tokens = (await scan(text)).tokens;
  for (const [offset, replace] of [...edits].sort(([a], [b]) => b - a)) {
    const tok = tokens.find((t) => t.start === offset);
    check(tok, "UNSUPPORTED_SQL table location");
    bytes = Buffer.concat([
      bytes.subarray(0, offset),
      Buffer.from(replace ? "app" : "app."),
      bytes.subarray(replace ? tok.end : offset),
    ]);
  }
  return {
    text: bytes.toString(),
    arity,
    hints,
    cutoffs,
    ordered: !!select.sortClause,
    limit: select.limitCount?.A_Const?.ival?.ival ?? 0,
  };
}
type Query = Awaited<ReturnType<typeof analyze>>;

// Keep a pair on the boundary and one row on either side, even for
// user-supplied dates far from the default fixture epoch.
function boundary(column: Column, cutoff: Cell, r: number): Cell | undefined {
  const { type } = column;
  if (cutoff == null || r > 3) return;
  const delta = r === 2 ? -1 : 1;
  if (type === "text" || type === "varchar") {
    const chars = Array.from(String(cutoff));
    const limit = column.modifiers?.[0] ?? 512;
    if (chars.length > limit) return;
    if (r < 2) return String(cutoff);
    if (delta === 1 && chars.length < limit && chars.length < 512)
      return cutoff + "a";
    // At full width, change the last printable ASCII character.
    for (let i = chars.length - 1; i >= 0; i--) {
      const code = chars[i].codePointAt(0)! + delta;
      if (code >= 32 && code <= 126)
        return chars.slice(0, i).join("") + String.fromCharCode(code);
    }
    if (delta === -1 && chars.length) return chars.slice(0, -1).join("");
    return;
  }
  if (type === "integer" || type === "smallint" || type === "bigint") {
    if (!/^[+-]?\d+$/.test(String(cutoff))) return;
    const n = BigInt(String(cutoff)) + BigInt(r < 2 ? 0 : delta);
    const bound =
      1n << (type === "smallint" ? 15n : type === "integer" ? 31n : 63n);
    if (n >= -bound && n < bound)
      return Number.isSafeInteger(Number(n)) ? Number(n) : String(n);
    return;
  }
  if (r < 2) return cutoff;
  if (
    ["date", "timestamp", "timestamptz"].includes(type) &&
    typeof cutoff === "string" &&
    /^\d{4}-\d{2}-\d{2}(?:$|[ T])/.test(cutoff)
  ) {
    const day = Date.parse(cutoff.slice(0, 10));
    if (Number.isFinite(day)) {
      const neighbor = new Date(day + delta * 86400000).toISOString();
      if (/^[1-9]\d{3}-/.test(neighbor))
        return neighbor.slice(0, 10) + cutoff.slice(10);
    }
  }
}

// Deduplicate in the column's domain before propagating keys to child tables.
function keyValues(c: Column, cuts: Cell[], size: number) {
  const values = new Map<string, Cell>();
  const add = (v: Cell | undefined) => {
    if (v == null) return;
    let key = String(v);
    if (c.type === "numeric") {
      if (!Number.isFinite(Number(v))) return;
      key = String(Number(v));
    } else if (c.type === "uuid") key = key.toLowerCase();
    else if (c.type === "date" || c.type.startsWith("timestamp")) {
      if (!/^\d{4}-\d{2}-\d{2}/.test(key)) return;
      key = key.slice(0, 10);
    } else if (c.type === "boolean")
      key = String(["true", "t", "1"].includes(key));
    if (!values.has(key)) values.set(key, v);
  };
  for (const slot of [0, 3, 2])
    for (const cut of cuts) add(boundary(c, cut, slot));
  for (let n = 1; n <= size; n++) add(value(c.type, n));
  return [...values.values()].slice(0, size);
}

function parameters(q: Query) {
  const values: Cell[] = [];
  for (let i = 1; i <= q.arity; i++) {
    const type = q.hints.get(i);
    check(
      type,
      "INVALID_PARAMETERS supply cases or an explicit cast for $" + i,
    );
    values.push(
      value(
        type,
        type === "integer" || type === "bigint" || type === "smallint" ? 2 : 0,
      ),
    );
  }
  return [{ name: "generated", values }];
}

// Repeat non-keys and leave a parent unmatched. Unique foreign keys instead
// use distinct parent rows. Resolve key chains independent of declaration order.
function populate(tables: Table[], q: Query, params: Cell[]) {
  const cuts = new Map<Column, Cell[]>();
  for (const [col, entries] of q.cutoffs) {
    const values = entries
      .map((e) => (e.parameter ? params[e.parameter - 1] : e.literal))
      .filter((v): v is NonNullable<Cell> => v != null);
    let root = col;
    const seen = new Set<Column>();
    while (root.references && !seen.has(root)) {
      seen.add(root);
      const ref = root.references;
      root = tables
        .find((t) => t.name === ref.table)!
        .columns.find((c) => c.name === ref.column)!;
    }
    cuts.set(root, [...new Set([...(cuts.get(root) ?? []), ...values])]);
  }
  const siblings = (t: Table, c: Column) =>
    t.columns.filter(
      (x) =>
        c.references &&
        x.references?.table === c.references.table &&
        x.references.column === c.references.column &&
        !x.unique &&
        !x.primaryKey,
    );
  const sizes = new Map(
    tables.map((t) => [
      t,
      t.columns.some((c) => (c.unique || c.primaryKey) && c.type === "boolean")
        ? 2
        : Math.min(
            16,
            Math.max(6, q.limit + 2) +
              (t.columns.some((c) => siblings(t, c).length > 1) ? 1 : 0),
          ),
    ]),
  );
  for (let i = 0; i < tables.length; i++)
    for (const t of tables)
      for (const col of t.columns) {
        if (col.references) {
          const parent = tables.find((x) => x.name === col.references!.table)!;
          if (col.primaryKey || col.unique)
            sizes.set(t, Math.min(sizes.get(t)!, sizes.get(parent)!));
        }
      }
  const done = new Set<Column>();
  function assign(t: Table, c: Column, path = new Set<Column>()) {
    if (done.has(c)) return;
    check(
      !path.has(c),
      "UNSUPPORTED_SCHEMA cyclic references between key columns",
    );
    path.add(c);
    const i = t.columns.indexOf(c);
    const fk = c.references;
    const unique = c.primaryKey || c.unique;
    const parent = fk && tables.find((p) => p.name === fk.table);
    const pi = parent?.columns.findIndex((x) => x.name === fk?.column) ?? -1;
    if (parent) assign(parent, parent.columns[pi], path);
    const candidates = cuts.get(c) ?? [];
    const keys =
      unique && !parent ? keyValues(c, candidates, t.rows.length) : [];
    const peers = siblings(t, c);
    for (const [r, row] of t.rows.entries()) {
      if (parent) {
        const n = parent.rows.length;
        // Two references to the same parent need both equal and distinct pairs.
        const pick = unique
          ? r
          : peers.length > 1
            ? r < n
              ? r
              : (n - 1 + peers.indexOf(c)) % n
            : r === 0
              ? 0
              : (r - 1) % Math.max(1, n - 1);
        row[i] = parent.rows[pick][pi];
      } else if (unique) {
        row[i] = keys[r];
      } else {
        // Nonempty groups, duplicates, zero, negatives and a nullable tail.
        const k = [1, 1, 0, -1, 2, 3][r % 6];
        row[i] = value(
          c.type,
          c.type === "text" || c.type === "varchar" ? Math.abs(k) : k,
        );
        if (c.type === "boolean" && r < 2) row[i] = r === 1;
        const cutoff = candidates[r] ?? candidates[0];
        row[i] = boundary(c, cutoff, r) ?? row[i];
        if (c.nullable && r === t.rows.length - 1) row[i] = null;
      }
    }
    done.add(c);
  }
  for (const t of tables)
    t.rows = Array.from({ length: sizes.get(t)! }, () =>
      t.columns.map(() => null),
    );
  // Referenced unique values must be non-null for mandatory children.
  for (const t of tables) for (const c of t.columns) assign(t, c);
}

export async function generateSuite(input: VerificationInput) {
  const data = verifySchema.parse(input);
  const schema = await parseSchema(data.schema);
  const original = await analyze(data.original, schema);
  const candidate = await analyze(data.candidate, schema);
  const cases = data.cases ?? parameters(original);
  populate(schema.tables, original, cases[0].values);
  const prepared = await prepareSuite({
    tables: schema.tables,
    cases,
    baseline: original.text,
    order: data.order ?? (original.ordered ? "ordered" : "multiset"),
    showValues: true,
    removeOne: true,
    mutations: true,
  });
  await inspectSelect(candidate.text, prepared);
  return {
    suite: prepared,
    candidate: candidate.text,
    ignored: schema.ignored,
  };
}

export async function verifyRewrite(
  input: VerificationInput,
  signal?: AbortSignal,
) {
  const { suite, candidate, ignored } = await generateSuite(input);
  const report = await runReview(suite, candidate, signal, true);
  return {
    ...report,
    equivalentOnTestedInputs: report.valid,
    generated: {
      tables: suite.tables.map((t) => ({ name: t.name, rows: t.rows.length })),
      cases: suite.cases.length,
      ignored,
    },
    explanation:
      report.status === "inconclusive"
        ? report.explanation
        : report.valid
          ? "Results agree on the generated inputs only."
          : "Results differ in case " +
            report.case +
            " (" +
            report.difference.kind +
            ").",
  };
}

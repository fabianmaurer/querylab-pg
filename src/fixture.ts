import type pg from "pg";
import type { Suite } from "./suite.js";
import type { Boundary } from "./suiteSql.js";

type Table = Suite["tables"][number];
type Column = Table["columns"][number];
type Location = { table: string; row: number };
type Mutation = Location & { column: string } & (
    | { kind: "null" | "duplicate" }
    | {
        kind: "boundary";
        parameter: number;
        sourceCase: string;
        offset: number;
      }
  );
type Probe = { id: number; omitted: Location | null; mutation?: Mutation };
type Coverage = {
  plannedVariants: Record<"omit" | Mutation["kind"], number>;
  constraintSkips: number;
  unchanged: number;
  truncated: boolean;
};
export type FixturePlan = { probes: Probe[]; coverage?: Coverage };

// Keep the authored setting intact across prepareSuite -> checkRewrite. In
// automatic mode only columns with declared nullability are editable.
export function mutationPolicy(s: Pick<Suite, "mutations" | "tables">) {
  if (s.mutations !== undefined)
    return {
      mutations: s.mutations,
      mutationMode: s.mutations ? "explicit" : "off",
    } as const;
  const columns = s.tables.flatMap((t) => t.columns);
  const enabled = columns.some((col) => col.nullable !== undefined);
  const incomplete = columns.some(
    (col) => !col.primaryKey && col.nullable === undefined,
  );
  return {
    mutations: enabled,
    mutationMode: "auto",
    ...(incomplete && {
      mutationHint:
        "Columns without declared nullability get no automatic edits. Copy nullable: true or false from your schema. Only nullable: true permits generated NULLs.",
    }),
  } as const;
}

// Names and SQL types come exclusively from the validated fixture schema.
const quote = (s: string) => '"' + s + '"';
const source = (t: Table) => "source." + quote(t.name);
const variants = (t: Table) => "variants." + quote(t.name);

async function load(c: pg.Client, suite: Suite) {
  const { mutations } = mutationPolicy(suite);
  await c.query(
    "CREATE SCHEMA source; CREATE SCHEMA variants; CREATE SCHEMA app; GRANT USAGE ON SCHEMA app TO reader",
  );
  let id = 0;
  for (const t of suite.tables) {
    const definitions = t.columns.map(
      (col) =>
        quote(col.name) +
        " " +
        col.type +
        (col.modifiers ? "(" + col.modifiers.join(",") + ")" : "") +
        (col.primaryKey ? " PRIMARY KEY" : col.unique ? " UNIQUE" : "") +
        (col.nullable === false ? " NOT NULL" : ""),
    );
    await c.query(
      `CREATE TABLE ${source(t)} (_ql integer, ${definitions.join(",")})`,
    );
    for (let i = 0; i < t.rows.length; i += 100) {
      const values: unknown[] = [];
      const tuples = t.rows
        .slice(i, i + 100)
        .map(
          (row) =>
            "(" +
            [++id, ...row].map((v) => "$" + values.push(v)).join(",") +
            ")",
        );
      await c.query(
        `INSERT INTO ${source(t)} VALUES ${tuples.join(",")}`,
        values,
      );
    }
    if (mutations)
      await c.query(
        `CREATE TABLE ${variants(t)} (_probe integer, LIKE ${source(t)})`,
      );
  }
  // Install references after all seeds are loaded, including cyclic references.
  const parents = new Set<string>();
  for (const t of suite.tables)
    for (const col of t.columns) {
      const ref = col.references;
      if (!ref) continue;
      parents.add(ref.table);
      await c.query(
        `ALTER TABLE ${source(t)} ADD FOREIGN KEY (${quote(col.name)})
         REFERENCES source.${quote(ref.table)}(${quote(ref.column)})`,
      );
    }
  return parents;
}

type Change = {
  table: Table;
  id: number;
  row: number;
  column?: Column;
  mutation?: Mutation;
  value?: unknown;
};
function* rows(s: Suite) {
  let id = 0;
  for (const table of s.tables)
    for (let row = 1; row <= table.rows.length; row++)
      yield { table, id: ++id, row };
}

function* edits(
  s: Suite,
  boundaries: Boundary[],
  kind: Mutation["kind"],
): Generator<Change> {
  for (const target of rows(s)) {
    const { table, row } = target;
    for (const [i, column] of table.columns.entries()) {
      if (s.mutations === undefined && column.nullable === undefined) continue;
      if (column.primaryKey && kind !== "boundary") continue;
      const pos = { table: "app." + table.name, row, column: column.name };
      const cell = table.rows[row - 1][i];
      if (kind === "null") {
        if (column.nullable === true && cell !== null)
          yield { ...target, column, mutation: { ...pos, kind } };
      } else if (kind === "duplicate") {
        if (!column.unique && table.rows.length > 1)
          yield { ...target, column, mutation: { ...pos, kind } };
      } else {
        if (
          ![
            "integer",
            "smallint",
            "bigint",
            "numeric",
            "date",
            "timestamp",
            "timestamptz",
          ].includes(column.type)
        )
          continue;
        const seen = new Set<string>();
        for (const b of boundaries) {
          if (b.table !== table.name || b.column !== column.name) continue;
          for (const test of s.cases) {
            const value = test.values[b.parameter - 1];
            if (value === null || seen.has(String(value))) continue;
            seen.add(String(value));
            for (const offset of [0, -1, 1])
              yield {
                ...target,
                column,
                value,
                mutation: {
                  ...pos,
                  kind,
                  parameter: b.parameter,
                  sourceCase: test.name,
                  offset,
                },
              };
          }
        }
      }
    }
  }
}

// Give each family a turn even when the suite would exceed 128 comparisons.
function* changes(s: Suite, boundaries: Boundary[]): Generator<Change> {
  const streams: Iterator<Change>[] = [];
  if (mutationPolicy(s).mutations)
    for (const kind of ["null", "boundary", "duplicate"] as const)
      streams.push(edits(s, boundaries, kind));
  if (s.removeOne) streams.push(rows(s));
  while (streams.length) {
    for (const stream of [...streams]) {
      const next = stream.next();
      if (next.done) streams.splice(streams.indexOf(stream), 1);
      else yield next.value;
    }
  }
}

// Let PostgreSQL validate each edit in isolation. Keep only the typed row's
// text representation for replay, never pass numeric/timestamp values through JS.
async function attempt(c: pg.Client, change: Change) {
  const { table, id, column, mutation } = change;
  const from = source(table);
  if (!column || !mutation) {
    await c.query("DELETE FROM " + from + " WHERE _ql=$1", [id]);
    return null;
  }
  const col = quote(column.name);
  const values: unknown[] = [id];
  let expr = `NULL::${column.type}`;
  if (mutation.kind === "duplicate") {
    expr = `(SELECT d.${col} FROM ${from} d
             WHERE d.${col} IS NOT NULL AND d.${col} IS DISTINCT FROM _r.${col}
             ORDER BY d._ql LIMIT 1)`;
  } else if (mutation.kind === "boundary") {
    values.push(change.value);
    expr = "$2::" + column.type;
    if (mutation.offset !== 0)
      expr +=
        (mutation.offset < 0 ? " - " : " + ") +
        (column.type.startsWith("timestamp")
          ? `interval '${10 ** (6 - (column.modifiers?.[0] ?? 6))} microseconds'`
          : "1");
  }
  const result = await c.query(
    `WITH edit AS MATERIALIZED (SELECT ${expr} AS v FROM ${from} _r WHERE _r._ql=$1)
     UPDATE ${from} AS _r SET ${col}=edit.v FROM edit
     WHERE _r._ql=$1 AND _r.${col} IS DISTINCT FROM edit.v
       ${mutation.kind === "duplicate" ? "AND edit.v IS NOT NULL" : ""}
     RETURNING _r::text AS data`,
    values,
  );
  return result.rows[0]?.data as string | undefined;
}

export async function installFixture(
  c: pg.Client,
  s: Suite,
  boundaries: Boundary[],
  guard: () => void,
): Promise<FixturePlan> {
  const probes: Probe[] = [{ id: 0, omitted: null }];
  const coverage: Coverage = {
    plannedVariants: { omit: 0, null: 0, duplicate: 0, boundary: 0 },
    constraintSkips: 0,
    unchanged: 0,
    truncated: false,
  };
  const parents = await load(c, s).catch((err) => {
    if (/^(22|23)/.test(err.code))
      throw Error(
        "INVALID_FIXTURE seed data violates a type or constraint (SQLSTATE " +
          err.code +
          ")",
      );
    throw err;
  });
  const seen = new Set<string>();
  let attempts = 0;
  await c.query("BEGIN");
  for (const change of changes(s, boundaries)) {
    guard();
    if ((probes.length + 1) * s.cases.length > 128 || ++attempts > 256) {
      coverage.truncated = true;
      break;
    }
    const { table, id, row, mutation } = change;
    if (mutation || parents.has(table.name)) {
      await c.query("SAVEPOINT edit");
      let data;
      try {
        data = await attempt(c, change);
      } catch (err: any) {
        if (!/^(22|23)/.test(err.code)) throw err;
        coverage.constraintSkips++;
        continue;
      } finally {
        await c.query("ROLLBACK TO edit; RELEASE SAVEPOINT edit");
      }
      if (data === undefined || (data !== null && seen.has(data))) {
        coverage.unchanged++;
        continue;
      }
      if (data !== null) {
        seen.add(data);
        await c.query(
          `INSERT INTO ${variants(table)} SELECT $1, ($2::${source(table)}).*`,
          [probes.length, data],
        );
      }
    }
    probes.push({
      id,
      omitted: mutation ? null : { table: "app." + table.name, row },
      mutation,
    });
    coverage.plannedVariants[mutation?.kind ?? "omit"]++;
  }
  await c.query("COMMIT");
  const { mutations } = mutationPolicy(s);
  // Untrusted SELECTs still run as the read-only reader on views alone.
  for (const t of s.tables) {
    const names = t.columns.map((x) => quote(x.name)).join(",");
    const view = "app." + quote(t.name);
    await c.query("VACUUM (ANALYZE) " + source(t));
    const overlay = mutations
      ? `UNION ALL SELECT ${names} FROM ${variants(t)}
         WHERE _probe=current_setting('querylab.probe')::integer`
      : "";
    await c.query(`CREATE VIEW ${view} AS
       SELECT ${names} FROM ${source(t)} WHERE _ql <> current_setting('querylab.omit')::integer
       ${overlay};
       GRANT SELECT ON ${view} TO reader`);
  }
  return {
    probes,
    coverage: mutations || parents.size ? coverage : undefined,
  };
}

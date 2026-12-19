import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { z } from "zod";
import type pg from "pg";
import { parseSchema } from "./schema.js";
import { check } from "./core.js";

// CLI only. Resolve the project's installed compiler without a shell or npx.
// Project config and schema modules can execute code. Never register this as an MCP tool.
export function schemaFromFile(file: string, from = "sql") {
  if (from === "sql") return readFileSync(file, "utf8");
  check(
    from === "prisma" || from === "drizzle",
    "UNSUPPORTED_SCHEMA use --from sql, prisma or drizzle",
  );
  const tool = from === "prisma" ? "prisma" : "drizzle-kit";
  const path = resolve(file);
  let dir = process.cwd();
  while (true) {
    const root = join(dir, "node_modules", tool);
    const manifest = join(root, "package.json");
    if (existsSync(manifest)) {
      const bin = JSON.parse(readFileSync(manifest, "utf8")).bin;
      const script = resolve(root, typeof bin === "string" ? bin : bin[tool]);
      const args =
        from === "prisma"
          ? ["migrate", "diff", "--from-empty", "--to-schema", path, "--script"]
          : [
              "export",
              "--dialect=postgresql",
              "--schema=" + relative(process.cwd(), path).replaceAll("\\", "/"),
              "--sql=true",
            ];
      let ddl: string;
      try {
        ddl = execFileSync(process.execPath, [script, ...args], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 60000,
          maxBuffer: 1048576,
          windowsHide: true,
        });
      } catch {
        throw Error(
          "UNSUPPORTED_SCHEMA " +
            tool +
            " export failed. Check project config or pass exported PostgreSQL SQL.",
        );
      }
      check(
        ddl.trim(),
        "UNSUPPORTED_SCHEMA empty " +
          tool +
          " export. Check the project's datasource configuration.",
      );
      return ddl;
    }
    if (dirname(dir) === dir)
      throw Error(
        "UNSUPPORTED_SCHEMA install " +
          tool +
          " in the trusted project or pass exported PostgreSQL SQL.",
      );
    dir = dirname(dir);
  }
}

const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/);
const quote = (s: string) => '"' + identifier.parse(s) + '"';

// Accept only caller-provided, already built TypeORM metadata. Do not initialize
// a DataSource (which could connect, run migrations, or synchronize a schema).
interface Entity {
  tableName: string;
  schema?: string;
  columns: {
    databaseName: string;
    type: unknown;
    isPrimary: boolean;
    isNullable: boolean;
    isArray?: boolean;
    asExpression?: string;
    length?: string;
    precision?: number | null;
    scale?: number;
    collation?: string;
  }[];
  uniques: { columns: { databaseName: string }[] }[];
  foreignKeys: {
    columns: { databaseName: string }[];
    referencedColumns: { databaseName: string }[];
    referencedEntityMetadata: { tableName: string; schema?: string };
  }[];
  indices: {
    isUnique: boolean;
    where?: string;
    columns: { databaseName: string }[];
  }[];
  checks: unknown[];
  exclusions?: unknown[];
}
export async function schemaFromTypeOrm(entities: readonly Entity[]) {
  const ddl = entities
    .map((t) => {
      check(
        !t.checks.length && !t.exclusions?.length,
        "UNSUPPORTED_SCHEMA TypeORM check or exclusion constraint",
      );
      const table = (t: { schema?: string; tableName: string }) =>
        (t.schema ? quote(t.schema) + "." : "") + quote(t.tableName);
      const columns = (cols: { databaseName: string }[]) =>
        "(" + cols.map((c) => quote(c.databaseName)).join(",") + ")";
      const defs = t.columns.map((c) => {
        check(
          !c.isArray && !c.asExpression && !c.collation,
          "UNSUPPORTED_SCHEMA TypeORM array, generated column or collation",
        );
        const type =
          c.type === Number
            ? "integer"
            : c.type === String
              ? "varchar"
              : c.type === Boolean
                ? "boolean"
                : c.type === Date
                  ? "timestamp"
                  : c.type;
        check(
          typeof type === "string" && /^[a-z0-9 ]+$/.test(type),
          "UNSUPPORTED_SCHEMA TypeORM column type",
        );
        const mod = c.length
          ? [Number(c.length)]
          : c.precision != null
            ? [c.precision, ...(c.scale != null ? [c.scale] : [])]
            : [];
        check(
          mod.every(Number.isSafeInteger),
          "UNSUPPORTED_SCHEMA TypeORM modifiers",
        );
        return (
          quote(c.databaseName) +
          " " +
          type +
          (mod.length ? "(" + mod.join(",") + ")" : "") +
          (c.isPrimary ? " PRIMARY KEY" : c.isNullable ? "" : " NOT NULL")
        );
      });
      for (const u of t.uniques) defs.push("UNIQUE " + columns(u.columns));
      for (const i of t.indices)
        if (i.isUnique) {
          check(!i.where, "UNSUPPORTED_SCHEMA partial unique index");
          defs.push("UNIQUE " + columns(i.columns));
        }
      for (const f of t.foreignKeys)
        defs.push(
          "FOREIGN KEY " +
            columns(f.columns) +
            " REFERENCES " +
            table(f.referencedEntityMetadata) +
            columns(f.referencedColumns),
        );
      return "CREATE TABLE " + table(t) + " (" + defs.join(", ") + ");";
    })
    .join("\n");
  await parseSchema(ddl);
  return ddl;
}

// Explicit TypeScript-only access. One static catalog SELECT on an existing
// client. No connection discovery, table data, default expressions or credentials.
export async function introspectSchema(
  client: Pick<pg.Client, "query">,
  names: string[],
  namespace = "public",
) {
  z.array(identifier).min(1).max(8).parse(names);
  identifier.parse(namespace);
  const { rows } = await client.query(
    "SELECT c.relname, c.relkind, c.relispartition, c.relrowsecurity, " +
      "EXISTS (SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid=c.oid AND i.indisunique AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conindid=i.indexrelid AND k.conrelid=c.oid AND k.contype IN ('p','u'))) AS extra_unique, " +
      "EXISTS (SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid) AS inherited, " +
      "ARRAY(SELECT pg_catalog.quote_ident(a.attname)||' '||pg_catalog.format_type(a.atttypid,a.atttypmod)||CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) AS columns, " +
      "EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid=a.atttypid WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND (a.attgenerated<>'' OR a.attcollation<>t.typcollation OR t.typnamespace<>'pg_catalog'::pg_catalog.regnamespace)) AS custom, " +
      "ARRAY(SELECT pg_catalog.pg_get_constraintdef(k.oid) FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid ORDER BY k.oid) AS constraints " +
      "FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) ORDER BY c.relname",
    [namespace, names],
  );
  check(
    rows.length === names.length,
    "UNSUPPORTED_SCHEMA missing or duplicate table name",
  );
  const ddl = rows
    .map((r) => {
      check(
        r.relkind === "r" &&
          !r.relispartition &&
          !r.relrowsecurity &&
          !r.inherited &&
          !r.custom &&
          !r.extra_unique,
        "UNSUPPORTED_SCHEMA use plain tables with supported columns and declared keys",
      );
      return (
        "CREATE TABLE " +
        quote(namespace) +
        "." +
        quote(r.relname) +
        " (" +
        [...r.columns, ...r.constraints].join(", ") +
        ");"
      );
    })
    .join("\n");
  await parseSchema(ddl);
  return ddl;
}

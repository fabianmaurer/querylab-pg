import { parse } from "libpg-query";
import { check } from "./core.js";
import { suiteSchema, type Suite } from "./suite.js";

export type Table = Suite["tables"][number];
export type Column = Table["columns"][number];
export type Cell = Table["rows"][number][number];

const types = new Map<string, Column["type"]>([
  ["int2", "smallint"],
  ["int4", "integer"],
  ["int8", "bigint"],
  ["numeric", "numeric"],
  ["text", "text"],
  ["varchar", "varchar"],
  ["bool", "boolean"],
  ["date", "date"],
  ["timestamp", "timestamp"],
  ["timestamptz", "timestamptz"],
  ["uuid", "uuid"],
  ["serial", "integer"],
  ["bigserial", "bigint"],
  ["smallserial", "smallint"],
  ["serial4", "integer"],
  ["serial8", "bigint"],
  ["serial2", "smallint"],
]);

function supported(value: unknown, detail: string): asserts value {
  check(value, "UNSUPPORTED_SCHEMA " + detail);
}
function single(list: any[], kind: string): string {
  supported(
    list?.length === 1 && list[0].String?.sval,
    "use one column for " + kind,
  );
  return list[0].String.sval;
}
function columnDef(d: any): Column {
  const path = d.typeName.names.map((n: any) => n.String.sval);
  const base = path.at(-1),
    type = types.get(base);
  supported(
    type &&
      (path.length === 1 || (path.length === 2 && path[0] === "pg_catalog")) &&
      !d.typeName.arrayBounds &&
      !d.typeName.setof &&
      !d.collClause,
    "unsupported type, array or collation on " + d.colname,
  );
  const modifiers = d.typeName.typmods?.map((m: any) => {
    supported(m.A_Const?.ival, "type modifiers must be integers");
    return m.A_Const.ival.ival ?? 0;
  });
  return {
    name: d.colname,
    type,
    nullable: !base.includes("serial"),
    ...(modifiers && { modifiers }),
  };
}

// Parse the input as data. No input statement, expression, default or setting
// is executed. Only the validated fixture representation reaches PostgreSQL.
export async function parseSchema(schema: string) {
  supported(
    typeof schema === "string" &&
      !schema.includes("\0") &&
      Buffer.byteLength(schema) <= 262144,
    "provide up to 256 KiB of plain PostgreSQL schema SQL",
  );
  const sql = schema.replace(
    /^[ \t]*\\(?:un)?restrict[ \t]+\S+[ \t]*\r?$/gm,
    "",
  );
  const { stmts } = await parse(sql).catch(() => {
    throw Error("UNSUPPORTED_SCHEMA invalid PostgreSQL DDL");
  });
  supported(stmts && stmts.length <= 1024, "too many statements");
  const tables: Table[] = [];
  const constraints: { table: Table; column?: Column; rule: any }[] = [];
  let namespace: string | undefined;
  const relation = (r: any) => {
    supported(r?.relname && !r.catalogname, "invalid table reference");
    if (r.schemaname) {
      namespace ??= r.schemaname;
      supported(namespace === r.schemaname, "use one schema per verification");
    }
    return r.relname as string;
  };
  const lookup = (r: any) => {
    const name = relation(r),
      t = tables.find((t) => t.name === name);
    supported(t, "missing CREATE TABLE for " + name);
    return t;
  };
  const find = (table: Table, name: string) => {
    const c = table.columns.find((c) => c.name === name);
    supported(c, "unknown column in " + table.name);
    return c;
  };
  const ignored = new Set<string>();
  for (const entry of stmts) {
    const stmt: any = entry.stmt;
    const def = stmt.CreateStmt;
    if (def) {
      supported(
        !def.inhRelations &&
          !def.partspec &&
          !def.partbound &&
          !def.ofTypename &&
          !def.constraints,
        "inheritance, partitioning and typed tables are unsupported",
      );
      const table: Table = {
        name: relation(def.relation),
        columns: [],
        rows: [],
      };
      tables.push(table);
      for (const elt of def.tableElts ?? []) {
        if (elt.Constraint) constraints.push({ table, rule: elt.Constraint });
        else {
          supported(elt.ColumnDef, "expected a column or key constraint");
          const column = columnDef(elt.ColumnDef);
          table.columns.push(column);
          for (const node of elt.ColumnDef.constraints ?? [])
            constraints.push({ table, column, rule: node.Constraint });
        }
      }
      continue;
    }
    if (stmt.AlterTableStmt) {
      const alter = stmt.AlterTableStmt;
      supported(alter.objtype === "OBJECT_TABLE", "unsupported ALTER target");
      const table = lookup(alter.relation);
      for (const { AlterTableCmd: cmd } of alter.cmds) {
        switch (cmd.subtype) {
          case "AT_AddConstraint":
            constraints.push({ table, rule: cmd.def.Constraint });
            break;
          case "AT_SetNotNull":
          case "AT_AddIdentity":
            find(table, cmd.name).nullable = false;
            break;
          case "AT_ChangeOwner":
          case "AT_ColumnDefault":
            ignored.add("owners and defaults");
            break;
          default:
            supported(
              false,
              "unsupported ALTER TABLE operation " + cmd.subtype,
            );
        }
      }
      continue;
    }
    if (stmt.IndexStmt) {
      const idx = stmt.IndexStmt;
      if (idx.unique) {
        supported(
          !idx.whereClause &&
            !idx.nulls_not_distinct &&
            idx.indexParams?.length === 1 &&
            idx.indexParams[0].IndexElem?.name &&
            !idx.indexParams[0].IndexElem.collation &&
            !idx.indexParams[0].IndexElem.opclass,
          "only plain single-column unique indexes are supported",
        );
        find(lookup(idx.relation), idx.indexParams[0].IndexElem.name).unique =
          true;
      }
      continue;
    }
    // Common pg_dump --schema-only prologue and ownership metadata.
    if (stmt.CreateSchemaStmt) {
      supported(!stmt.CreateSchemaStmt.schemaElts, "nested schema objects");
      continue;
    }
    const set = stmt.SelectStmt?.targetList?.[0]?.ResTarget?.val?.FuncCall;
    if (
      set &&
      set.funcname.map((n: any) => n.String.sval).join(".") ===
        "pg_catalog.set_config" &&
      !stmt.SelectStmt.fromClause &&
      stmt.SelectStmt.targetList.length === 1 &&
      set.args?.every((a: any) => a.A_Const)
    )
      continue;
    if (
      stmt.VariableSetStmt ||
      stmt.CreateSeqStmt ||
      stmt.AlterSeqStmt ||
      stmt.CommentStmt ||
      stmt.GrantStmt ||
      stmt.AlterDefaultPrivilegesStmt ||
      stmt.TransactionStmt ||
      stmt.AlterOwnerStmt
    )
      continue;
    supported(false, "expected table DDL, received " + Object.keys(stmt)[0]);
  }
  // Foreign keys can omit the target column and precede the target primary key.
  for (const { table, column, rule } of constraints) {
    supported(rule?.contype, "unsupported column clause");
    if (rule.contype === "CONSTR_FOREIGN") continue;
    supported(
      [
        "CONSTR_PRIMARY",
        "CONSTR_UNIQUE",
        "CONSTR_NULL",
        "CONSTR_NOTNULL",
        "CONSTR_IDENTITY",
        "CONSTR_DEFAULT",
      ].includes(rule.contype) &&
        !rule.nulls_not_distinct &&
        !rule.where_clause &&
        !rule.without_overlaps,
      "unsupported constraint " + rule.contype + " on " + table.name,
    );
    const c =
      column ?? find(table, single(rule.keys ?? rule.fk_attrs, rule.contype));
    switch (rule.contype) {
      case "CONSTR_PRIMARY":
        c.primaryKey = true;
        c.nullable = false;
        break;
      case "CONSTR_UNIQUE":
        c.unique = true;
        break;
      case "CONSTR_NOTNULL":
      case "CONSTR_IDENTITY":
        c.nullable = false;
        break;
      case "CONSTR_DEFAULT":
        ignored.add("owners and defaults");
        break;
    }
  }
  for (const { table, column, rule } of constraints) {
    if (rule.contype !== "CONSTR_FOREIGN") continue;
    const c = column ?? find(table, single(rule.fk_attrs, "foreign keys"));
    const parent = lookup(rule.pktable);
    const col = rule.pk_attrs
      ? single(rule.pk_attrs, "referenced keys")
      : parent.columns.find((x) => x.primaryKey)?.name;
    supported(
      col && !c.references,
      "missing target primary key or multiple references on one column",
    );
    c.references = { table: parent.name, column: col };
  }
  // Share identifier, type, shape and reference validation with authored suites.
  supported(tables.length > 0, "provide at least one CREATE TABLE");
  const validated = suiteSchema.parse({
    tables,
    baseline: "SELECT 1",
    order: "multiset",
    cases: [{ name: "seed", values: [] }],
  });
  return {
    tables: validated.tables,
    namespace: namespace ?? "public",
    ignored: [...ignored],
  };
}

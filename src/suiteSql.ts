import { parse } from "libpg-query";
import { check } from "./core.js";
import type { Suite } from "./suite.js";

export type Boundary = { table: string; column: string; parameter: number };

// Accept a small SELECT grammar. Every expression-bearing field is visited.
export async function inspectSelect(sql: string, suite: Suite) {
  function allow(value: unknown, detail: string): asserts value {
    check(value, "UNSUPPORTED_SQL " + detail);
  }
  allow(!sql.includes("\0"), "invalid character");
  const parsed = await parse(sql).catch(() => {
    throw Error("UNSUPPORTED_SQL syntax");
  });
  const select = (parsed.stmts?.[0]?.stmt as any)?.SelectStmt;
  allow(
    parsed.stmts?.length === 1 && select && select.op === "SETOP_NONE",
    "expected one SELECT",
  );
  function keys(item: any, names: string) {
    const permitted = names.split(" ");
    allow(
      Object.keys(item).every((k) => permitted.includes(k)),
      "unsupported clause",
    );
  }
  keys(
    select,
    "op targetList fromClause distinctClause whereClause groupClause havingClause sortClause limitOption limitCount limitOffset",
  );
  allow(
    select.fromClause?.length === 1 && select.targetList?.length <= 32,
    "use one FROM or a JOIN and at most 32 outputs",
  );
  allow(
    !select.distinctClause ||
      (select.distinctClause.length === 1 &&
        Object.keys(select.distinctClause[0]).length === 0),
    "DISTINCT ON",
  );
  if (suite.order === "ordered" || select.limitCount || select.limitOffset)
    allow(select.sortClause?.length, "ORDER BY required");
  const outputs = new Set<string>();
  const params = new Set<number>();
  const joins: any[] = [];
  const sources: { alias: string; table: Suite["tables"][number] }[] = [];
  const boundaries: Boundary[] = [];
  let relations = 0,
    product = 1;
  function from(n: any, predicates: any[]) {
    if (n.JoinExpr) {
      const j = n.JoinExpr;
      keys(j, "jointype larg rarg quals");
      allow(
        ["JOIN_INNER", "JOIN_LEFT"].includes(j.jointype) && j.quals,
        "use INNER or LEFT JOIN ON",
      );
      from(j.larg, predicates);
      from(j.rarg, predicates);
      predicates.push(j.quals);
      return;
    }
    const t = n.RangeVar;
    allow(
      t?.schemaname === "app" && !t.catalogname && !t.alias?.colnames,
      "qualify fixture tables with app",
    );
    const table = suite.tables.find((x) => x.name === t.relname);
    allow(table, "unknown fixture table");
    const alias = t.alias?.aliasname ?? t.relname;
    allow(
      !sources.some((s) => s.alias === alias),
      "use distinct table aliases across query scopes",
    );
    sources.push({ alias, table });
    product *= Math.max(1, table.rows.length);
    allow(++relations <= 3 && product <= 100000, "join size");
  }
  from(select.fromClause[0], joins);
  const outerCount = sources.length;
  function resolveColumn(fields: any[]) {
    const name = fields.at(-1)?.String?.sval;
    const qualifier = fields.at(-2)?.String?.sval;
    const matches = sources.filter(
      (s) =>
        (!qualifier || s.alias === qualifier) &&
        s.table.columns.some((c) => c.name === name),
    );
    if (!qualifier && sources.length > outerCount) {
      const local = matches.filter((s) => sources.indexOf(s) >= outerCount);
      if (local.length) return local;
    }
    return matches;
  }
  // Only direct column-to-parameter comparisons identify a reliable cutoff.
  // Resolve to a declared column, never interpolate identifiers from the AST.
  function boundary(left: any, right: any) {
    const fields = left?.ColumnRef?.fields;
    const parameter = (right?.TypeCast?.arg ?? right)?.ParamRef?.number;
    if (!fields || !parameter) return;
    const column = fields.at(-1)?.String?.sval;
    const matches = resolveColumn(fields);
    if (matches.length === 1)
      boundaries.push({ table: matches[0].table.name, column, parameter });
  }
  function expression(n: any, sort = false): void {
    allow(n && Object.keys(n).length === 1, "unsupported expression");
    if (n.SubLink) {
      const link = n.SubLink;
      allow(
        sources.length === outerCount && link.subLinkType === "EXISTS_SUBLINK",
        "only one level of EXISTS is supported",
      );
      keys(link, "subLinkType subselect location");
      const inner = link.subselect?.SelectStmt;
      allow(
        inner &&
          inner.op === "SETOP_NONE" &&
          inner.fromClause?.length === 1 &&
          inner.targetList?.length === 1 &&
          inner.whereClause,
        "use EXISTS (SELECT 1 FROM ... WHERE ...)",
      );
      keys(inner, "op targetList fromClause whereClause limitOption");
      const target = inner.targetList[0].ResTarget;
      allow(target?.val?.A_Const?.ival?.ival === 1, "EXISTS must project 1");
      keys(target, "val location");
      // Reuse the outer relation/product budget. Only the inner scope expires.
      const predicates: any[] = [];
      from(inner.fromClause[0], predicates);
      for (const predicate of [...predicates, inner.whereClause])
        expression(predicate);
      sources.length = outerCount;
    } else if (n.ColumnRef) {
      const f = n.ColumnRef.fields;
      const col = f.at(-1)?.String?.sval;
      allow(
        f.length <= 3 &&
          f.every((v: any) => v.String) &&
          (resolveColumn(f).length === 1 ||
            (sort && f.length === 1 && outputs.has(col))),
        "name fixture columns explicitly",
      );
    } else if (n.ParamRef) {
      params.add(n.ParamRef.number);
    } else if (n.A_Const) {
      allow((n.A_Const.sval?.sval?.length ?? 0) <= 512, "literal too long");
    } else if (n.TypeCast) {
      const t = n.TypeCast.typeName;
      keys(t, "names typemod location");
      const names = t.names.map((x: any) => x.String.sval);
      allow(
        (names.length === 1 ||
          (names.length === 2 && names[0] === "pg_catalog")) &&
          [
            "int2",
            "int4",
            "int8",
            "numeric",
            "date",
            "timestamp",
            "timestamptz",
            "text",
            "bool",
            "uuid",
          ].includes(names.at(-1)),
        "cast type",
      );
      expression(n.TypeCast.arg);
    } else if (n.A_Expr) {
      const a = n.A_Expr;
      allow(
        ["AEXPR_OP", "AEXPR_DISTINCT", "AEXPR_NOT_DISTINCT"].includes(a.kind) &&
          a.name.length === 1 &&
          ["=", "<>", "<", ">", "<=", ">=", "+", "-", "*", "/"].includes(
            a.name[0].String.sval,
          ),
        "operator",
      );
      if (["=", "<>", "<", ">", "<=", ">="].includes(a.name[0].String.sval)) {
        boundary(a.lexpr, a.rexpr);
        boundary(a.rexpr, a.lexpr);
      }
      if (a.lexpr) expression(a.lexpr);
      expression(a.rexpr);
    } else if (n.BoolExpr || n.CoalesceExpr) {
      for (const arg of (n.BoolExpr ?? n.CoalesceExpr).args) expression(arg);
    } else if (n.NullTest || n.BooleanTest) {
      expression((n.NullTest ?? n.BooleanTest).arg);
    } else if (n.FuncCall) {
      const f = n.FuncCall;
      keys(
        f,
        "funcname args agg_star agg_distinct agg_filter funcformat location",
      );
      allow(
        f.funcname.length === 1 &&
          [
            "sum",
            "avg",
            "min",
            "max",
            "count",
            "lower",
            "upper",
            "length",
            "abs",
          ].includes(f.funcname[0].String.sval),
        "function",
      );
      for (const arg of f.args ?? []) expression(arg);
      if (f.agg_filter) expression(f.agg_filter);
    } else allow(false, "unsupported expression");
  }
  for (const { ResTarget: t } of select.targetList) {
    keys(t, "val name location");
    if (t.name) outputs.add(t.name);
    expression(t.val);
  }
  for (const term of [
    ...joins,
    ...(select.groupClause ?? []),
    select.whereClause,
    select.havingClause,
    select.limitCount,
    select.limitOffset,
  ])
    if (term) expression(term);
  for (const { SortBy: s } of select.sortClause ?? []) {
    allow(!s.useOp, "ORDER BY operator");
    expression(s.node, true);
  }
  allow(
    params.size === suite.cases[0].values.length &&
      [...params].every((p) => p >= 1 && p <= params.size),
    "use the same contiguous parameters as the fixture",
  );
  return boundaries;
}

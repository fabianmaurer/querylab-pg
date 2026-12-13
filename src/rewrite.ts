import { parse } from "libpg-query";
import {
  check,
  hash,
  sql,
  fixture,
  render,
  save,
  type Candidate,
} from "./core.js";
import { clone, using, type Lab } from "./postgres.js";
import { checks } from "./checks.js";

// Keep projection, ordering (including tie breaks), grouping and limit fixed.
// Only typed column/parameter comparisons joined by AND may vary.
async function tree(text: string) {
  check(!text.includes("\0"));
  const result = await parse(text);
  check(result.stmts?.length === 1);
  const select = (result.stmts[0].stmt as any).SelectStmt;
  check(select?.whereClause);
  return JSON.parse(
    JSON.stringify(select, (key, value) =>
      key === "location" ? undefined : value,
    ),
  );
}
export async function validate(spec: Candidate) {
  for (const [q, text] of Object.entries(spec.rewrites))
    try {
      const { whereClause, ...rest } = await tree(text),
        { whereClause: original, ...fixed } = await tree(sql[q]);
      check(hash(rest) === hash(fixed));
      function terms(node: any): string[] {
        if (node.BoolExpr) {
          check(node.BoolExpr.boolop === "AND_EXPR");
          return node.BoolExpr.args.flatMap(terms);
        }
        const a = node.A_Expr;
        check(
          a?.kind === "AEXPR_OP" &&
            a.name.length === 1 &&
            ["=", "<", ">", "<=", ">="].includes(a.name[0].String.sval),
        );
        let left = a.lexpr,
          right = a.rexpr;
        const date = { names: [{ String: { sval: "date" } }], typemod: -1 };
        if (left.TypeCast) {
          check(hash(left.TypeCast.typeName) === hash(date));
          left = left.TypeCast.arg;
        }
        check(left.ColumnRef && right.TypeCast);
        if (right.TypeCast.arg.TypeCast) {
          check(
            hash(right.TypeCast.typeName) ===
              hash({
                names: [
                  { String: { sval: "pg_catalog" } },
                  { String: { sval: "timestamp" } },
                ],
                typemod: -1,
              }),
          );
          right = right.TypeCast.arg;
        }
        check(right.TypeCast.arg.ParamRef);
        return [hash([left, right])];
      }
      check(hash(terms(whereClause).sort()) === hash(terms(original).sort()));
    } catch {
      throw Error("UNSUPPORTED_SQL " + q);
    }
}
export async function edges(l: Lab, spec: Candidate, path: string) {
  await clone(
    l,
    async () => {
      await using(l, "trial", async (c) => {
        await c.query(fixture("schema.sql"));
        await c.query(fixture("tiny/load.sql"));
        await c.query(
          "ALTER TABLE bench.trips ALTER COLUMN total DROP NOT NULL; UPDATE bench.trips SET total=NULL WHERE id=2; GRANT USAGE ON SCHEMA bench TO reader; GRANT SELECT ON bench.trips TO reader",
        );
      });
      const expected = await using(l, "trial", (c) => checks(c), "reader");
      await using(l, "trial", async (c) => {
        for (const i of spec.indexes) await c.query(render(i).sql);
      });
      const actual = await using(
        l,
        "trial",
        (c) => checks(c, { ...sql, ...spec.rewrites }),
        "reader",
      );
      save(path + "/edges.json", { expected, actual });
      for (const [k, v] of Object.entries(actual))
        check(
          v.digest === expected[k].digest,
          "CASE_MISMATCH edge " +
            k +
            " expected " +
            expected[k].count +
            " received " +
            v.count,
        );
    },
    "postgres",
  );
}

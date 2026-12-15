import { parse } from "libpg-query";
import {
  check,
  cap,
  hash,
  sql,
  fixture,
  render,
  save,
  type Candidate,
} from "./core.js";
import { clone, using, type Lab } from "./postgres.js";
import { checks } from "./checks.js";

// Compare complete parse trees apart from source offsets.
async function tree(text: string) {
  check(!text.includes("\0"));
  const result = await parse(text);
  check(result.stmts?.length === 1);
  const select = (result.stmts[0].stmt as any).SelectStmt;
  check(select);
  return JSON.parse(
    JSON.stringify(select, (key, value) =>
      key === "location" ? undefined : value,
    ),
  );
}
// R3 may aggregate a filtered day/total projection. Match the entire query
// against fixed templates, ignoring only the unreferenced table alias.
let derivedForms: Promise<Set<string>> | undefined;
async function settlementForms() {
  const forms = new Set<string>();
  const payment = "pay = $1::integer";
  for (const [column, cast] of [
    ["pickup::date", ""],
    ["pickup", ""],
    ["pickup", "::timestamp"],
  ]) {
    const dates = `${column} >= $2::date${cast} AND ${column} < $3::date${cast}`;
    for (const condition of [
      `${payment} AND ${dates}`,
      `CASE WHEN ${payment} THEN ${dates} END`,
      `CASE WHEN ${payment} THEN ${dates} ELSE false END`,
    ]) {
      for (const offset of ["", "OFFSET 0"]) {
        forms.add(
          hash(
            await tree(`SELECT day, count(*) AS trips, sum(total) AS revenue
          FROM (SELECT pickup::date AS day, total FROM bench.trips
                WHERE ${condition} ${offset}) AS filtered
          GROUP BY day ORDER BY day`),
          ),
        );
      }
    }
  }
  return forms;
}
export async function validate(spec: Candidate) {
  for (const [q, text] of Object.entries(spec.rewrites))
    try {
      const parsed = await tree(text);
      const derived = parsed.fromClause?.[0]?.RangeSubselect;
      if (q === "R3" && derived) {
        check(derived.alias?.aliasname);
        derived.alias.aliasname = "filtered";
        derivedForms ??= settlementForms();
        check((await derivedForms).has(hash(parsed)));
        continue;
      }
      const { whereClause, ...rest } = parsed,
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
type Results = Awaited<ReturnType<typeof checks>>;
async function fixtureResults(
  l: Lab,
  spec: Candidate,
  edge: boolean,
  guard = () => {},
) {
  return clone(
    l,
    async () => {
      if (edge)
        await using(l, "trial", async (c) => {
          await c.query(fixture("schema.sql"));
          await c.query(fixture("tiny/load.sql"));
          await c.query(
            "ALTER TABLE bench.trips ALTER COLUMN total DROP NOT NULL; UPDATE bench.trips SET total=NULL WHERE id=2; GRANT USAGE ON SCHEMA bench TO reader; GRANT SELECT ON bench.trips TO reader",
          );
        });
      const expected: Results = edge
        ? await using(
            l,
            "trial",
            (c) => checks(c, sql, undefined, [], guard),
            "reader",
          )
        : l.meta.checks;
      if (spec.indexes.length)
        await using(l, "trial", async (c) => {
          for (const i of spec.indexes) {
            guard();
            await c.query(render(i).sql);
          }
        });
      guard();
      const actual = await using(
        l,
        "trial",
        (c) => checks(c, { ...sql, ...spec.rewrites }, undefined, [], guard),
        "reader",
      );
      return { expected, actual };
    },
    edge ? "postgres" : "base",
  );
}

function differences({
  expected,
  actual,
}: {
  expected: Results;
  actual: Results;
}) {
  return Object.entries(actual).flatMap(([caseId, v]) => {
    const ref = expected[caseId];
    check(ref, "SOURCE_MISMATCH");
    return ref.digest === v.digest
      ? []
      : [{ caseId, expectedRows: ref.count, actualRows: v.count }];
  });
}

export async function edges(l: Lab, spec: Candidate, path: string) {
  const result = await fixtureResults(l, spec, true);
  save(path + "/edges.json", result);
  const first = differences(result)[0];
  if (first)
    throw Error(
      `CASE_MISMATCH edge ${first.caseId} expected ${first.expectedRows} received ${first.actualRows}`,
    );
}

// A standalone result check never creates a scored job or a proposal.
export async function validateCandidate(
  l: Lab,
  spec: Candidate,
  signal?: AbortSignal,
) {
  const start = performance.now();
  function guard() {
    check(!signal?.aborted, "CANCELLED");
    check(performance.now() - start < cap.wall, "TIMEOUT");
  }
  guard();
  await validate(spec);
  const checked = { edge: 0, public: 0 };
  const summary = () => ({
    fixture: l.fixture,
    checked,
    performanceMeasured: false as const,
    elapsedMs: Math.round(performance.now() - start),
  });
  try {
    for (const dataset of ["edge", "public"] as const) {
      guard();
      const result = await fixtureResults(l, spec, dataset === "edge", guard);
      guard();
      checked[dataset] = Object.keys(result.actual).length;
      const mismatches = differences(result);
      if (mismatches.length)
        return {
          ...summary(),
          valid: false as const,
          code: "CASE_MISMATCH" as const,
          dataset,
          mismatches,
        };
    }
    return { ...summary(), valid: true as const };
  } catch (e) {
    if ((e as { code?: string }).code === "57014") throw Error("TIMEOUT");
    throw e;
  }
}

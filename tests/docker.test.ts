import { test, expect } from "vitest";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const cli = resolve(process.env.PACKED || "dist/cli.js");
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const cwd = mkdtempSync(join(tmpdir(), "QueryLab spaces "));
const run = (...args: string[]) =>
  JSON.parse(
    execFileSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" }),
  );
const example = (n: string) =>
  JSON.parse(readFileSync("examples/" + n + ".json", "utf8"));
test("one-call MCP verification across projects, generated fixtures and CLI replay", async () => {
  const root = resolve(cli, "../..");
  const args = JSON.parse(readFileSync(join(root, "server.json"), "utf8"))
    .packages[0].packageArguments;
  expect(args).toEqual([
    { type: "positional", valueHint: "command", value: "mcp" },
  ]);
  const billing = join(root, "examples/billing");
  const read = (key: string) =>
    readFileSync(join(billing, key + ".sql"), "utf8").trim();
  const input = {
    schema: read("schema"),
    original: read("original"),
    candidate: read("proposed"),
  };
  const client = new Client({ name: "no-config", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [cli, args[0].value],
        cwd,
      }),
    );
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(["verify_rewrite"]);
    const verify = (request: typeof input) =>
      client.callTool(
        { name: "verify_rewrite", arguments: request },
        undefined,
        { timeout: 120000 },
      );
    for (const invalid of [
      { ...input, schema: input.schema + " DROP TABLE app.teams;" },
      { ...input, schema: "CREATE TABLE app.teams(id integer CHECK (id > 0))" },
      { ...input, candidate: "DELETE FROM app.invoices" },
      { ...input, candidate: "SELECT pg_sleep(2) FROM app.invoices" },
      { ...input, candidate: "SELECT relname FROM pg_catalog.pg_class" },
      ...[
        "SELECT pg_sleep(1) FROM app.invoices i WHERE i.team_id=t.id",
        "SELECT 1 FROM app.invoices i WHERE pg_sleep(1) IS NULL",
        "SELECT 1 FROM app.invoices i WHERE EXISTS (SELECT 1 FROM app.teams x WHERE x.id=t.id)",
        "SELECT 1 FROM app.invoices t WHERE t.id=1",
        "SELECT 1 FROM app.invoices i WHERE i.id=t.id FOR UPDATE",
        "SELECT 1 FROM app.invoices i JOIN app.teams j ON j.id=i.team_id JOIN app.teams k ON k.id=j.id WHERE i.team_id=t.id",
      ].map((inner) => ({
        ...input,
        candidate:
          "SELECT t.id FROM app.teams t WHERE EXISTS (" +
          inner +
          ") AND t.id > $1 ORDER BY t.id",
      })),
      {
        ...input,
        candidate:
          "SELECT t.id FROM app.teams t WHERE (SELECT 1 FROM app.invoices i WHERE i.team_id=t.id)=$1 ORDER BY t.id",
      },
    ]) {
      expect((await verify(invalid)).isError).toBe(true);
    }
    const broken = await verify(input);
    expect(broken.structuredContent).toMatchObject({
      valid: false,
      equivalentOnTestedInputs: false,
      difference: { column: "invoices", expected: "1", actual: "0" },
      counterexample: { truncated: false, parameters: ["2025-01-01"] },
    });
    const witness = broken.structuredContent!.counterexample as any;
    expect(
      witness.tables
        .find((t: any) => t.name === "invoices")
        .rows.some((r: unknown[]) => r[3] === null),
    ).toBe(true);
    expect(witness.originalResult.values[0]).toBe(
      witness.candidateResult.values[0],
    );
    const repair = await verify({ ...input, candidate: read("fixed") });
    expect(repair.structuredContent).toMatchObject({
      valid: true,
      suiteHash: broken.structuredContent!.suiteHash,
    });
    expect(repair.structuredContent!.checked).toBeGreaterThan(1);
    const another = await verify({
      schema: "CREATE TABLE invoices(id integer PRIMARY KEY, paid_on date)",
      original: "SELECT count(id) FROM invoices",
      candidate: "SELECT count(paid_on) FROM invoices",
    });
    expect(another.structuredContent).toMatchObject({
      valid: false,
      generated: { cases: 1, tables: [{ name: "invoices" }] },
      counterexample: { parameters: [] },
    });
    const cursor = {
      schema:
        "CREATE TABLE users(id text PRIMARY KEY); CREATE TABLE attrs(uid text PRIMARY KEY REFERENCES users(id))",
      original:
        "SELECT u.id FROM users u WHERE u.id > 'm' AND NOT EXISTS (SELECT 1 FROM attrs a WHERE a.uid=u.id) ORDER BY u.id",
      candidate: "SELECT u.id FROM users u WHERE u.id > 'm' ORDER BY u.id",
    };
    expect((await verify(cursor)).structuredContent).toMatchObject({
      status: "different",
      valid: false,
    });
    const noRows = "SELECT u.id FROM users u WHERE u.id<>u.id";
    expect(
      (await verify({ ...cursor, original: noRows, candidate: noRows }))
        .structuredContent,
    ).toMatchObject({
      status: "inconclusive",
      valid: null,
      equivalentOnTestedInputs: null,
      nonemptyChecks: 0,
    });
  } finally {
    await client.close();
  }
  const files = (name: string) => join(billing, name + ".sql");
  const empty = join(cwd, "empty-check.sql");
  writeFileSync(empty, "SELECT id FROM teams WHERE id<>id");
  const noEvidence = spawnSync(
    process.execPath,
    [
      cli,
      "verify",
      "--schema",
      files("schema"),
      "--original",
      empty,
      "--candidate",
      empty,
    ],
    { cwd, encoding: "utf8" },
  );
  expect(noEvidence.status, noEvidence.stderr).toBe(3);
  expect(JSON.parse(noEvidence.stdout)).toMatchObject({
    status: "inconclusive",
    valid: null,
  });
  const savedEmpty = join(cwd, "empty-suite.json");
  const emptySuite = run(
    "generate",
    "--schema",
    files("schema"),
    "--original",
    empty,
  );
  writeFileSync(savedEmpty, JSON.stringify(emptySuite));
  writeFileSync(empty, emptySuite.baseline);
  const replay = spawnSync(
    process.execPath,
    [cli, "check", "--suite", savedEmpty, "--file", empty],
    { cwd, encoding: "utf8" },
  );
  expect(replay.status, replay.stderr).toBe(3);
  expect(JSON.parse(replay.stdout)).toMatchObject({
    status: "inconclusive",
    valid: null,
  });
  const generated = run(
    "generate",
    "--schema",
    files("schema"),
    "--original",
    files("original"),
  );
  expect(generated.tables[1].columns[1].references).toEqual({
    table: "teams",
    column: "id",
  });
  const args2 = [
    "verify",
    "--schema",
    files("schema"),
    "--original",
    files("original"),
    "--candidate",
    files("proposed"),
  ];
  const result = spawnSync(process.execPath, [cli, ...args2], {
    cwd,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ valid: false, checked: 1 });
  const ddl = join(cwd, "dump.sql"),
    original = join(cwd, "before.sql");
  writeFileSync(
    ddl,
    [
      "\\restrict abc123",
      "SET statement_timeout = 0;",
      "SELECT pg_catalog.set_config('search_path', '', false);",
      'CREATE TABLE public."Item" (id bigint NOT NULL, sku varchar(30) NOT NULL, amount numeric(12,2));',
      'ALTER TABLE ONLY public."Item" ADD CONSTRAINT item_pk PRIMARY KEY (id);',
      'CREATE UNIQUE INDEX skus ON public."Item" (sku);',
      "\\unrestrict abc123",
    ].join("\n"),
  );
  writeFileSync(
    original,
    '/* µ */ SELECT id FROM public."Item" WHERE amount > $1 ORDER BY id LIMIT 4',
  );
  const items = run("generate", "--schema", ddl, "--original", original);
  expect(items.baseline).toContain('FROM app."Item"');
  expect(items.tables[0].columns).toMatchObject([
    { primaryKey: true },
    { unique: true },
    { type: "numeric", modifiers: [12, 2] },
  ]);
  const bindings = join(cwd, "keys.json");
  writeFileSync(
    bindings,
    JSON.stringify([{ name: "large", values: ["9007199254740993"] }]),
  );
  writeFileSync(
    ddl,
    "CREATE TABLE owners(id bigint PRIMARY KEY); CREATE TABLE assets(id int PRIMARY KEY, owner bigint NOT NULL REFERENCES owners(id));",
  );
  writeFileSync(
    original,
    "SELECT o.id FROM owners o WHERE EXISTS (SELECT 1 FROM assets a WHERE a.owner=o.id AND a.owner >= $1)",
  );
  const weaker = join(cwd, "after.sql");
  writeFileSync(weaker, readFileSync(original, "utf8").replace(">=", ">"));
  const large = spawnSync(
    process.execPath,
    [
      cli,
      "verify",
      "--schema",
      ddl,
      "--original",
      original,
      "--candidate",
      weaker,
      "--cases",
      bindings,
    ],
    { cwd, encoding: "utf8" },
  );
  expect(large.status, large.stderr).toBe(1);
  expect(JSON.parse(large.stdout)).toMatchObject({
    status: "different",
    difference: { expected: "9007199254740993" },
  });
  expect(run("cleanup")).toEqual([]);
}, 240000);

test("project fixture from installed CLI through MCP and CI, including a hidden join regression", async () => {
  const dir = join(cwd, run("init").directory);
  const suite = join(dir, "suite.json");
  const sql = (name: string) => readFileSync(join(dir, name + ".sql"), "utf8");
  const check = (name: string) =>
    spawnSync(
      process.execPath,
      [cli, "check", "--suite", suite, "--file", join(dir, name + ".sql")],
      { cwd, encoding: "utf8" },
    );
  const original = readFileSync(suite, "utf8");
  expect(spawnSync(process.execPath, [cli, "init"], { cwd }).status).toBe(1);
  expect(readFileSync(suite, "utf8")).toBe(original);
  const client = new Client({ name: "suite-test", version: "1" });
  const manifest = JSON.parse(
    readFileSync(resolve(cli, "../../server.json"), "utf8"),
  );
  const [command] = manifest.packages[0].packageArguments;
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [cli, command.value, "--suite", suite],
        cwd,
      }),
    );
    expect(client.getServerVersion()?.version).toBe(version);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
      "check_rewrite",
      "inspect_suite",
    ]);
    const meta = await client.callTool({
      name: "inspect_suite",
      arguments: {},
    });
    expect(meta.structuredContent).toMatchObject({
      cases: ["january", "quarter"],
      mutations: false,
      mutationMode: "auto",
      mutationHint: expect.any(String),
      removeOne: true,
    });
    expect(JSON.stringify(meta)).not.toContain("2025-01-03");
    const call = (sql: string) =>
      client.callTool({ name: "check_rewrite", arguments: { sql } });
    for (const query of [
      sql("broken") + " DROP TABLE app.orders",
      "SELECT count(*) FROM pg_catalog.pg_class WHERE oid=$1 ORDER BY 1",
      "SELECT pg_sleep($1) FROM app.orders ORDER BY 1",
      "WITH x AS (DELETE FROM app.orders) SELECT id FROM app.orders WHERE id=$1 ORDER BY id",
      "SELECT id INTO temp FROM app.orders WHERE id=$1 ORDER BY id",
      "SELECT id FROM app.orders WHERE id=$1 ORDER BY id FOR UPDATE",
      "SELECT id FROM app.orders WHERE id=$1 ORDER BY id USING OPERATOR(pg_catalog.<)",
      "SELECT id FROM app.orders WHERE id=$1",
    ])
      expect((await call(query)).isError, query).toBe(true);
    const broken = await call(sql("broken"));
    expect(broken.structuredContent).toMatchObject({
      valid: false,
      case: "january",
      checked: 7,
      planned: 12,
      omitted: { table: "app.orders", row: 1 },
      difference: { kind: "row_count", expectedRows: 2, actualRows: 1 },
    });
    expect(broken.structuredContent!.difference).not.toHaveProperty("expected");
    const fixed = await call(sql("rewrite"));
    expect(fixed.structuredContent).toMatchObject({
      valid: true,
      checked: 12,
      planned: 12,
    });
    const cliResult = check("rewrite");
    expect(cliResult.status, cliResult.stderr).toBe(0);
    expect(JSON.parse(cliResult.stdout)).toEqual(fixed.structuredContent);
    const invalid = check("broken");
    expect(invalid.status).toBe(1);
    expect(JSON.parse(invalid.stdout)).toEqual(broken.structuredContent);
  } finally {
    await client.close();
  }
  const fixture = {
    baseline:
      "SELECT sku FROM app.items WHERE units >= $1::integer ORDER BY sku",
    tables: [
      {
        name: "items",
        columns: [
          { name: "sku", type: "text" },
          { name: "units", type: "integer" },
        ],
        rows: [
          ["one", 1],
          ["two", 2],
          ["two", 2],
          [null, 1],
        ],
      },
    ],
    cases: [{ name: "stock", values: [1] }],
    order: "multiset",
  };
  writeFileSync(suite, JSON.stringify(fixture));
  const review = (text: string) => {
    writeFileSync(join(dir, "review.sql"), text);
    return check("review");
  };
  expect(review(fixture.baseline + " DESC").status).toBe(0);
  expect(
    JSON.parse(
      review(fixture.baseline.replace("SELECT", "SELECT DISTINCT")).stdout,
    ),
  ).toMatchObject({
    valid: false,
    difference: { expectedRows: 4, actualRows: 3 },
  });
  const wrong = review("SELECT id FROM app.items WHERE units >= $1::integer");
  expect(wrong.status).toBe(2);
  expect(wrong.stderr).toContain("UNSUPPORTED_SQL");
  writeFileSync(
    suite,
    JSON.stringify({ ...fixture, order: "ordered", showValues: true }),
  );
  expect(JSON.parse(review(fixture.baseline + " DESC").stdout)).toMatchObject({
    valid: false,
    difference: {
      kind: "value_or_order",
      position: 1,
      column: "sku",
      expected: "one",
      actual: null,
    },
  });
  writeFileSync(
    suite,
    JSON.stringify({
      ...fixture,
      baseline: "SELECT units FROM app.items",
      cases: [{ name: "all", values: [] }],
    }),
  );
  expect(
    JSON.parse(review("SELECT units::bigint AS units FROM app.items").stdout),
  ).toMatchObject({
    valid: false,
    difference: {
      kind: "columns",
      expected: ["units", 23],
      actual: ["units", 20],
    },
  });
  expect(run("cleanup")).toEqual([]);
}, 240000);
test("paid-only invoice review and constraint-aware counterexamples through MCP and CLI", async () => {
  const billing = resolve(cli, "../../examples/billing");
  const input = join(billing, "suite.json");
  const seed = JSON.parse(readFileSync(input, "utf8"));
  expect(seed).not.toHaveProperty("mutations");
  expect(seed.tables[1].rows.every((r: unknown[]) => r[3] !== null)).toBe(true);
  const client = new Client({ name: "billing-review", version: "1" });
  const review = async (file: string) => {
    const sql = readFileSync(join(billing, file + ".sql"), "utf8");
    const result = await client.callTool({
      name: "check_rewrite",
      arguments: { sql },
    });
    expect(result.isError).toBeFalsy();
    return result.structuredContent!;
  };
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [cli, "mcp", "--suite", input],
        cwd,
      }),
    );
    const meta = await client.callTool({
      name: "inspect_suite",
      arguments: {},
    });
    expect(meta.structuredContent).toMatchObject({
      mutations: true,
      mutationMode: "auto",
      removeOne: true,
    });
    expect(JSON.stringify(meta)).not.toContain("2025-01-03");
    const bad = await review("proposed");
    expect(bad).toMatchObject({
      valid: false,
      checked: 6,
      case: "all",
      omitted: null,
      mutation: {
        kind: "null",
        table: "app.invoices",
        column: "paid_on",
        row: 1,
      },
      difference: { column: "invoices", expected: "1", actual: "0" },
    });
    const fixed = await review("fixed");
    expect(fixed).toMatchObject({
      valid: true,
      checked: 128,
      planned: 128,
      suiteHash: bad.suiteHash,
      coverage: {
        plannedVariants: { omit: 5, null: 4 },
        constraintSkips: 3,
        truncated: true,
      },
    });
  } finally {
    await client.close();
  }
  const suite = join(cwd, "billing.json"),
    file = join(cwd, "candidate.sql");
  const check = (data: unknown, sql: string, status: number) => {
    writeFileSync(suite, JSON.stringify(data));
    writeFileSync(file, sql);
    const p = spawnSync(
      process.execPath,
      [cli, "check", "--suite", suite, "--file", file],
      { cwd, encoding: "utf8" },
    );
    expect(p.status, p.stderr).toBe(status);
    return JSON.parse(status === 2 ? p.stderr : p.stdout);
  };
  const proposal = readFileSync(join(billing, "proposed.sql"), "utf8");
  expect(check({ ...seed, mutations: false }, proposal, 0)).toMatchObject({
    valid: true,
    mutationMode: "off",
    checked: 24,
    coverage: { constraintSkips: 3, truncated: false },
  });
  const sparse = JSON.parse(JSON.stringify(seed));
  for (const table of sparse.tables)
    table.columns = table.columns.map(
      ({ name, type }: { name: string; type: string }) => ({ name, type }),
    );
  expect(check(sparse, proposal, 0)).toMatchObject({
    valid: true,
    checked: 36,
    mutations: false,
    mutationHint: expect.any(String),
  });
  sparse.tables[1].columns[3].nullable = true;
  expect(check(sparse, proposal, 1)).toMatchObject({
    valid: false,
    mutationMode: "auto",
    mutation: { kind: "null", column: "paid_on" },
    coverage: { plannedVariants: { boundary: 0, null: 4 } },
  });
  seed.tables[1].rows[0][1] = 99;
  expect(check(seed, proposal, 2).error).toContain("23503");
  const stock = {
    baseline: "SELECT units FROM app.stock WHERE units >= $1::integer",
    order: "multiset",
    mutations: true,
    tables: [
      {
        name: "stock",
        columns: [
          { name: "sku", type: "text", unique: true, nullable: false },
          { name: "units", type: "integer", nullable: false },
        ],
        rows: [
          ["first", 11],
          ["second", 12],
        ],
      },
    ],
    cases: [{ name: "threshold", values: [10] }],
  };
  const edge = check(stock, stock.baseline.replace(">=", ">"), 1);
  expect(edge).toMatchObject({
    mutation: { kind: "boundary", column: "units", offset: 0, parameter: 1 },
    difference: { expectedRows: 2, actualRows: 1 },
  });
  expect(edge.difference).not.toHaveProperty("expected");
  expect(
    check(stock, stock.baseline.replace("SELECT", "SELECT DISTINCT"), 1),
  ).toMatchObject({
    mutation: { kind: "duplicate", column: "units" },
    difference: { expectedRows: 2, actualRows: 1 },
  });
  stock.tables[0].rows[1][0] = "first";
  expect(check(stock, stock.baseline, 2).error).toContain("23505");
}, 240000);

test("disposable tiny demo", () => {
  let r = run("demo", "--fixture", "tiny");
  expect(r.arms[0].count).toBe(50);
  expect(r.arms[1].digest).toBe(r.arms[0].digest);
  expect(run("cleanup")).toEqual([]);
}, 120000);
test("official client, negative controls, fresh trials, reconnect, CLI parity and proposal", async () => {
  const labId = "space",
    args = [cli, "mcp", "--lab", labId];
  run("lab", "create", "--fixture", "tiny", "--name", labId, "--indexed");
  let client: Client;
  async function open() {
    client = new Client({ name: "e2e", version: "1" });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args, cwd }),
    );
    expect(client.getServerVersion()?.version).toBe(version);
    expect((await client.listTools()).tools.length).toBeGreaterThanOrEqual(8);
  }
  const send = async (name: string, args: any) =>
    client.callTool({ name, arguments: args });
  async function ok(name: string, args: any) {
    const r = await send(name, args);
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(8192);
    return r.structuredContent as any;
  }
  async function wait(jobId: string) {
    for (let i = 0; i < 2; i++) {
      let j = await ok("get_job", { jobId, waitMs: 25000, compact: true });
      expect(j.history).toBeUndefined();
      if (["complete", "failed", "cancelled", "interrupted"].includes(j.state))
        return j;
    }
    throw Error("poll timeout");
  }
  try {
    await open();
    const inspection = await ok("inspect_lab", { labId });
    expect(inspection.indexes).toHaveLength(2);
    expect(inspection.writeFloors["read-heavy"]).toBe(0.8);
    const runs = () =>
      existsSync(join(cwd, "runs")) ? readdirSync(join(cwd, "runs")) : [];
    const before = runs();
    const validate = (candidate: unknown) =>
      ok("validate_candidate", { labId, candidate });
    const rejection = await validate(example("wrong"));
    expect(rejection).toMatchObject({
      valid: false,
      code: "CASE_MISMATCH",
      dataset: "edge",
      checked: { edge: 21, public: 0 },
    });
    expect(rejection.mismatches.some((m: any) => m.caseId === "R3_4W")).toBe(
      true,
    );
    expect(
      (
        await send("validate_candidate", {
          labId: "other",
          candidate: example("empty"),
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await send("validate_candidate", {
          labId,
          candidate: { indexes: [], rewrites: { R3: "SELECT 1; SELECT 2" } },
        })
      ).isError,
    ).toBe(true);
    expect(await validate(example("date"))).toMatchObject({
      valid: true,
      checked: { edge: 21, public: 21 },
      performanceMeasured: false,
    });
    const badCli = spawnSync(
      process.execPath,
      [
        cli,
        "candidate",
        "validate",
        "--lab",
        labId,
        "--file",
        resolve("examples/wrong.json"),
      ],
      { cwd, encoding: "utf8" },
    );
    expect(badCli.status).toBe(1);
    expect(JSON.parse(badCli.stdout).mismatches).toEqual(rejection.mismatches);
    expect(runs()).toEqual(before);
    expect(
      (await send("inspect_lab", { labId, unexpected: true })).isError,
    ).toBeTruthy();
    const { experimentId, limits } = await ok("create_experiment", {
      labId,
      workloadProfile: "read-heavy",
      workloadId: "mixed",
      seed: 42,
    });
    expect(limits.minWriteRatio).toBe(0.8);
    const enqueue = (candidate: any) =>
      ok("submit_candidate", { experimentId, candidate, mode: "smoke" });
    const item = example("candidate"),
      x = item.indexes[0];
    const derived = `SELECT day, count(*) AS trips, sum(total) AS revenue
      FROM (SELECT pickup::date AS day, total FROM bench.trips
      WHERE pay = $1::integer AND pickup >= $2::date AND pickup < $3::date OFFSET 0) AS d
      GROUP BY day ORDER BY day`;
    for (const candidate of [
      { ...item, indexes: [x, x, x] },
      { ...item, indexes: [{ ...x, keys: [...x.keys, x.keys[0]] }] },
      ...[
        "select pg_sleep(1)",
        "select * from pg_catalog.pg_class",
        "select 1; select 2",
        "with t as (delete from bench.trips returning *) select * from t",
        "select id into foo from bench.trips",
        "select * from bench.trips for update",
        example("date").rewrites.R3.replace("$2", "1"),
        derived.replace("OFFSET 0", "OFFSET 1"),
        derived.replace("bench.trips", "bench.trips CROSS JOIN bench.trips x"),
        derived.replace("total FROM", "abs(total) AS total FROM"),
        derived.replace("OFFSET 0", "FOR UPDATE"),
        derived + "; SELECT 1",
      ].map((R3) => ({ indexes: [], rewrites: { R3 } })),
    ]) {
      expect(
        (
          await send("submit_candidate", {
            experimentId,
            candidate,
            mode: "smoke",
          })
        ).isError,
      ).toBeTruthy();
    }
    const review = await ok("create_experiment", {
      labId,
      workloadId: "mixed",
      seed: 42,
    });
    for (const R3 of [
      derived,
      derived
        .replace("pay = $1::integer AND", "CASE WHEN pay = $1::integer THEN")
        .replace("OFFSET 0", "ELSE false END OFFSET 0"),
    ]) {
      const j = await ok("submit_candidate", {
        experimentId: review.experimentId,
        candidate: { indexes: [], rewrites: { R3 } },
        mode: "smoke",
      });
      expect((await wait(j.jobId)).state).toBe("complete");
    }
    const bad = await enqueue(example("wrong"));
    expect((await wait(bad.jobId)).error).toMatch(/CASE_MISMATCH edge/);
    const cancel = await enqueue(example("both"));
    const active = await ok("get_job", {
      jobId: cancel.jobId,
      waitMs: 1,
      compact: true,
    });
    expect(active.state).toMatch(/queued|preparing|validating|measuring/);
    expect(
      (await send("validate_candidate", { labId, candidate: item }))
        .structuredContent,
    ).toMatchObject({ code: "LAB_BUSY" });
    const busy = spawnSync(
      process.execPath,
      [cli, "experiment", "create", "--lab", labId],
      { cwd, encoding: "utf8" },
    );
    expect(busy.stderr).toMatch(/LAB_BUSY/);
    const waiting = wait(cancel.jobId);
    await ok("cancel_job", { jobId: cancel.jobId });
    expect((await waiting).state).toBe("cancelled");
    expect((await wait((await enqueue(example("both"))).jobId)).state).toBe(
      "complete",
    );
    let last;
    for (const n of [
      "empty",
      "cover",
      "arrivals",
      "settlement",
      "date",
      "candidate",
    ]) {
      const job = await enqueue(example(n));
      last = await wait(job.jobId);
      expect(last.state, JSON.stringify(last)).toBe("complete");
    }
    expect((await enqueue(item)).jobId).toBe(last.jobId);
    await client!.close();
    await open();
    expect((await ok("get_job", { jobId: last.jobId })).outcome).toBe(
      last.outcome,
    );
    let full = await ok("compare_candidates", { experimentId }),
      raw = "";
    while (full.pageId) {
      raw += full.jsonFragment;
      full = await ok("read_page", { pageId: full.pageId });
    }
    expect(
      JSON.parse(raw + full.jsonFragment).alternatives.length,
    ).toBeGreaterThan(5);
    const comparison = run("compare", "--experiment", experimentId, "--json");
    const compact = await ok("compare_candidates", {
      experimentId,
      compact: true,
    });
    expect(compact).toEqual(
      run("compare", "--experiment", experimentId, "--compact"),
    );
    expect(compact.decision).toBe("keep");
    expect(compact.warning).toContain("exploratory");
    expect(
      compact.candidates.find(
        (row: any) => row.candidateId === last.candidateId,
      ).speedup.low,
    ).toBeUndefined();
    expect(
      (await send("get_job", { jobId: last.jobId, waitMs: 300001 })).isError,
    ).toBe(true);
    expect(
      run("job", "get", "--job", last.jobId, "--compact", "--wait-ms", "500"),
    ).toEqual(await wait(last.jobId));
    let r = await ok("compare_candidates", {
      experimentId,
      candidateIds: [last.candidateId],
    });
    if (r.pageId) {
      let parts = "";
      while (r.pageId) {
        parts += r.jsonFragment;
        r = await ok("read_page", { pageId: r.pageId });
      }
      r = JSON.parse(parts + r.jsonFragment);
    }
    expect(r.decision).toBe(comparison.decision);
    expect(r.workloadProfile).toBe("read-heavy");
    expect(
      comparison.alternatives.find((a: any) => a.changes === 0).added,
    ).toBe(0);
    const accepted =
      comparison.alternatives.find(
        (a: any) => a.changes && a.outcome === "provisional",
      ) || comparison.alternatives.find((a: any) => a.changes === 0);
    const proposal = await ok("export_proposal", {
      experimentId,
      candidateId: accepted.candidateId,
    });
    expect(proposal.status).toBe("UNCONFIRMED");
    expect(existsSync(join(cwd, proposal.artifacts[0]))).toBe(true);
    expect(
      (
        await ok("inspect_workload", {
          labId,
          experimentId,
          candidateId: last.candidateId,
          caseId: "R1_132M",
        })
      ).diagnostics.A.R1_132M.plan.scans.length,
    ).toBeGreaterThan(0);
  } finally {
    await client!?.close();
    run("lab", "stop", "--name", labId);
  }
}, 300000);
test("expired work, result caps, interrupted worker, explicit recovery and fresh baseline", async () => {
  const lab = "restart";
  const launch = (env: Record<string, string>, ...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
  const file = resolve("examples/candidate.json");
  run("lab", "create", "--name", lab);
  try {
    for (const [limits, expected] of [
      [{ QUERYLAB_WALL: "1" }, "TIMEOUT"],
      [{ QUERYLAB_BYTES: "32" }, "BUDGET"],
    ] as const) {
      const exp = JSON.parse(
        launch(limits, "experiment", "create", "--lab", lab).stdout,
      );
      const p = launch(
        limits,
        "candidate",
        "run",
        "--experiment",
        exp.experimentId,
        "--mode",
        "smoke",
        "--file",
        file,
      );
      expect(JSON.parse(p.stdout).error).toMatch(expected);
    }
    const { experimentId: e } = run("experiment", "create", "--lab", lab);
    const args = [
      "candidate",
      "run",
      "--experiment",
      e,
      "--mode",
      "smoke",
      "--file",
      file,
    ];
    const child = spawn(process.execPath, [cli, ...args], {
      cwd,
      stdio: "ignore",
    });
    let jobId;
    for (let i = 0; i < 150; i++) {
      const dir = join(cwd, "runs", e, "candidates");
      const { readdirSync } = await import("node:fs");
      const entry = readdirSync(dir)[0];
      if (entry && existsSync(join(dir, entry, "job.json"))) {
        const j = JSON.parse(
          readFileSync(join(dir, entry, "job.json"), "utf8"),
        );
        if (existsSync(join(cwd, ".querylab/jobs", j.jobId + ".json"))) {
          jobId = j.jobId;
          break;
        }
      }
      await delay(50);
    }
    expect(jobId).toBeTruthy();
    await new Promise<void>((yes) => {
      child.once("exit", () => yes());
      child.kill();
    });
    expect(run("job", "get", "--job", jobId).state).toBe("interrupted");
    expect(run(...args).state).toBe("complete");
    run("lab", "stop", "--name", lab);
    const renewed = run("lab", "recreate", "--experiment", e);
    expect(renewed.experimentId).not.toBe(e);
    expect(launch({}, ...args).stderr).toContain("SOURCE_MISMATCH");
  } finally {
    if (run("cleanup").some((l: any) => l.lab === lab))
      run("lab", "stop", "--name", lab);
  }
}, 180000);

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createLab, stopLab } from "../../dist/index.js";
import { save, id, sql, check } from "../../dist/core.js";
import { using, clone } from "../../dist/postgres.js";
import { ready } from "../../dist/jobs.js";
import { primeComparison } from "../../dist/neutral.js";
const lab = "engine-" + id();
check(process.env.QUERYLAB_COMPARISON_IMAGE);
await createLab(lab, "tlc-2024-01", false, "reference");
try {
  const l = ready(lab);
  await clone(l, async () => {
    await using(
      l,
      "trial",
      async (c) => {
        console.log(
          (await c.query("SELECT extname,extversion FROM pg_extension")).rows,
        );
      },
      "reader",
    );
    await primeComparison(l);
    const client = new Client({ name: "operator-preflight", version: "1" });
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: ["scripts/smoke/pro.mjs", lab],
        }),
      );
      const tools = (await client.listTools()).tools.map((t) => t.name);
      console.log(tools);
      const query = sql.R2.slice(sql.R2.indexOf("SELECT"))
        .replace("$1", "132")
        .replace("$2", "'2024-01-08'")
        .replace("$3", "'2024-01-15'");
      const results = [];
      for (const [name, args] of [
        [
          "execute_sql",
          { sql: "SELECT current_user, count(*) FROM bench.trips" },
        ],
        ["explain_query", { sql: query }],
        [
          "explain_query",
          {
            sql: query,
            hypothetical_indexes: [
              { table: "trips", columns: ["pu", "pickup"] },
            ],
          },
        ],
        [
          "analyze_query_indexes",
          { queries: [query], max_index_size_mb: 192, method: "dta" },
        ],
        ["get_top_queries", { sort_by: "total_time", limit: 3 }],
        ["analyze_workload_indexes", { max_index_size_mb: 256, method: "dta" }],
        ["analyze_db_health", { health_type: "index" }],
      ]) {
        const t = Date.now();
        const result = await client.callTool(
          { name, arguments: args },
          undefined,
          { timeout: 120000 },
        );
        const output = result.content
          .map((r) => r.text)
          .join(" ")
          .replace(/[a-f0-9]{64}/g, "[redacted]");
        results.push({ name, args, ms: Date.now() - t, output });
        console.log(name, Date.now() - t, output.slice(0, 320));
        save(".querylab/pro-preflight.json", { tools, results });
      }
    } finally {
      await client.close();
    }
  });
} finally {
  await stopLab(lab);
}

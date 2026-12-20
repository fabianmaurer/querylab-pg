import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  schemas,
  call,
  descriptions,
  bounded,
  safe,
  type Operation,
} from "./api.js";
import { ready } from "./jobs.js";
import { version } from "./core.js";
import {
  checkRewrite,
  describeSuite,
  rewriteSchema,
  suiteError,
  type Suite,
} from "./suite.js";
import { z } from "zod";
import { verifySchema, verifyRewrite } from "./generate.js";

export async function serveSuite(suite?: Suite) {
  const server = new McpServer({
    name: suite ? "querylab-review" : "querylab-verify",
    version,
  });
  const controller = new AbortController();
  server.server.onclose = () => controller.abort();
  const response = (data: Record<string, unknown>, isError = false) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
    isError,
  });
  let busy = false;
  if (!suite) {
    server.registerTool(
      "verify_rewrite",
      {
        description:
          "Check a PostgreSQL SELECT rewrite, including EXISTS (SELECT 1 FROM ... WHERE ...). Provide schema DDL, original and candidate inline. Runs synthetic data in local Docker. Inspect status, counterexample and coverage. Inconclusive means all rows were empty. Retry with matching cases. Agreement covers tested inputs only. No real data, credentials, file paths or timing tests.",
        inputSchema: verifySchema,
      },
      async (input, extra) => {
        if (busy) return response({ error: "LAB_BUSY" }, true);
        busy = true;
        try {
          return response(
            await verifyRewrite(
              input,
              AbortSignal.any([controller.signal, extra.signal]),
            ),
          );
        } catch (error) {
          return response({ error: suiteError(error) }, true);
        } finally {
          busy = false;
        }
      },
    );
    await server.connect(new StdioServerTransport());
    return;
  }
  const metadata = describeSuite(suite);
  const serialized = JSON.stringify(metadata);
  server.registerTool(
    "inspect_suite",
    {
      description:
        "Confirm the baseline and check constraints, cases, ordering and mutationHint. In auto mode, declare nullable on fixture columns from the schema to generate edge cases. For large suites pass nextOffset as offset and concatenate jsonFragment values.",
      inputSchema: z.strictObject({
        offset: z.number().int().min(0).optional(),
      }),
    },
    async ({ offset = 0 }) => {
      if (Buffer.byteLength(serialized) < 3000) return response(metadata);
      if (offset >= serialized.length)
        return response({ error: "INVALID_SPEC" }, true);
      const end = offset + 700;
      return response({
        jsonFragment: serialized.slice(offset, end),
        ...(end < serialized.length ? { nextOffset: end } : {}),
      });
    },
  );
  server.registerTool(
    "check_rewrite",
    {
      description:
        "Compare one SELECT to the suite baseline. Preserve app-qualified tables and parameter numbers. Read status even on tool success. Inconclusive means every result was empty. Inspect case, mutation or omitted row and difference on failure. Check mutationHint and coverage.truncated before relying on a pass. No timing data.",
      inputSchema: rewriteSchema,
    },
    async ({ sql }, extra) => {
      if (busy) return response({ error: "LAB_BUSY" }, true);
      busy = true;
      try {
        return response(
          await checkRewrite(
            suite,
            sql,
            AbortSignal.any([controller.signal, extra.signal]),
          ),
        );
      } catch (err) {
        return response({ error: suiteError(err) }, true);
      } finally {
        busy = false;
      }
    },
  );
  await server.connect(new StdioServerTransport());
}
export async function serve(scope: string) {
  ready(scope);
  const server = new McpServer({ name: "querylab", version });
  for (const op of Object.keys(schemas) as Operation[]) {
    server.registerTool(
      op,
      { description: descriptions[op], inputSchema: schemas[op] as any },
      async (args: unknown, extra: { signal: AbortSignal }) => {
        try {
          const result = bounded(
            await call(
              op,
              args,
              scope,
              true,
              op === "validate_candidate" || op === "get_job"
                ? extra.signal
                : undefined,
            ),
            scope,
          );
          if (op === "validate_candidate") {
            const text = result.valid
              ? `Results match for ${result.checked.edge} edge and ${result.checked.public} public cases. Performance was not measured.`
              : `CASE_MISMATCH on ${result.dataset} cases ${result.mismatches.map((m: { caseId: string }) => m.caseId).join(", ")}. Review the rewrite.`;
            return {
              content: [{ type: "text" as const, text }],
              structuredContent: result,
            };
          }
          let text = op + " completed.";
          if (result.pageId) text = "Continue with read_page.";
          else if (result.jobId) {
            text =
              result.state === "complete"
                ? "Trial complete (" +
                  result.outcome +
                  "). Check the experiment decision with compare_candidates compact=true."
                : ["failed", "cancelled", "interrupted"].includes(result.state)
                  ? "Job " +
                    result.state +
                    ". Review the error before retrying."
                  : "Job " +
                    result.state +
                    ". Use get_job with waitMs=45000 and compact=true.";
          } else if (op === "compare_candidates") {
            text =
              result.decision === "keep"
                ? "Keep the baseline. " +
                  (result.reason ?? "Check calibration and trial outcomes.")
                : "Review candidate " +
                  result.decision +
                  ". Use export_proposal for review SQL.";
          } else if (op === "export_proposal")
            text = "Review only. Status " + result.status + ".";
          return {
            content: [
              {
                type: "text" as const,
                text,
              },
            ],
            structuredContent: result,
          };
        } catch (e) {
          const code = safe(e);
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: code + ". Inspect the lab and input schema.",
              },
            ],
            structuredContent: { code },
          };
        }
      },
    );
  }
  await server.connect(new StdioServerTransport());
}

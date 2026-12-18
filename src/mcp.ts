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

export async function serveSuite(suite: Suite) {
  const server = new McpServer({ name: "querylab-review", version });
  const controller = new AbortController();
  server.server.onclose = () => controller.abort();
  const response = (data: Record<string, unknown>, isError = false) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
    isError,
  });
  let busy = false;
  const metadata = describeSuite(suite);
  const serialized = JSON.stringify(metadata);
  server.registerTool(
    "inspect_suite",
    {
      description:
        "Inspect the baseline, fixture schema and cases before rewriting. For a large suite concatenate jsonFragment values using nextOffset.",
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
        "Compare a proposed SELECT with the fixed baseline on disposable PostgreSQL. Returns the first mismatch or number of matching fixture checks. No performance claim. Preserve app-qualified tables and parameter numbers.",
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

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
export async function serve(scope: string) {
  ready(scope);
  const server = new McpServer({ name: "querylab", version: "0.1.0" });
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
              op === "validate_candidate" ? extra.signal : undefined,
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
          const next = result.pageId
            ? "read_page"
            : op === "submit_candidate" || op === "cancel_job"
              ? "get_job"
              : op === "create_experiment"
                ? "submit_candidate"
                : op === "compare_candidates"
                  ? "export_proposal"
                  : "compare_candidates";
          return {
            content: [
              {
                type: "text" as const,
                text: op + " completed. Suggested operation " + next,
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

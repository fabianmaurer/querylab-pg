import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { execFile } from "node:child_process";
const [box, epoch, seconds = "900"] = process.argv.slice(2);
if (!/^ql-agent-[a-f0-9]{32}$/.test(box)) throw Error("Invalid sandbox");
const server = new McpServer({ name: "workspace", version: "1.0.0" });
server.registerTool(
  "shell",
  {
    description:
      "Execute a shell command in your isolated Linux /work directory. Files persist. Includes editor via heredocs, Node, Python, psql, pgbench and neutral. Returns elapsed budget.",
    inputSchema: { command: z.string().min(1).max(60000) },
  },
  ({ command }) =>
    new Promise((resolve) => {
      const proc = execFile(
        "docker",
        ["exec", "-i", box, "timeout", "840", "sh", "-s"],
        { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 850000 },
        (err, out, stderr) => {
          const text = (
            "elapsed " +
            Math.floor((Date.now() - Number(epoch)) / 1000) +
            "s / " +
            seconds +
            "s, exit " +
            (err?.code ?? 0) +
            "\n" +
            out +
            stderr
          )
            .replace(/[0-9a-f]{64}/g, "[redacted]")
            .slice(0, 20000);
          resolve({ content: [{ type: "text", text }] });
        },
      );
      proc.stdin.on("error", () => {});
      proc.stdin.end(command + "\n");
    }),
);
await server.connect(new StdioServerTransport());

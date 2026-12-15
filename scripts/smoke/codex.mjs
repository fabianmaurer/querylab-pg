import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
export function agent(box, start, lab, prompt, proLab, seconds = 900) {
  const cwd = mkdtempSync(join(tmpdir(), "ql-session-"));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^OPENAI_|^CODEX_|^QUERYLAB_|^PG/i.test(k),
    ),
  );
  const flags = [
    "exec",
    "--ephemeral",
    "--ignore-user-config",
    "--skip-git-repo-check",
    "--json",
    "--sandbox",
    "read-only",
    "-m",
    "gpt-6.2-sol",
    "-c",
    'model_reasoning_effort="medium"',
    "-c",
    'approval_policy="never"',
    "-c",
    'forced_login_method="chatgpt"',
    "-c",
    'web_search="disabled"',
  ];
  for (const f of [
    "shell_tool",
    "unified_exec",
    "apps",
    "plugins",
    "computer_use",
    "memories",
    "multi_agent",
    "image_generation",
    "view_image",
  ])
    flags.push("--disable", f);
  function mcp(name, args) {
    for (const [k, v] of Object.entries({
      command: process.execPath,
      args,
      cwd: process.cwd(),
      tool_timeout_sec: 900,
      required: true,
      default_tools_approval_mode: "approve",
    })) {
      flags.push(
        "-c",
        "mcp_servers." + name + "." + k + "=" + JSON.stringify(v),
      );
    }
  }
  mcp("workspace", [
    resolve("scripts/smoke/shell.mjs"),
    box,
    String(start),
    String(seconds),
  ]);
  if (lab) mcp("querylab", [resolve("dist/cli.js"), "mcp", "--lab", lab]);
  if (lab && process.env.QUERYLAB_COMPARISON_IMAGE)
    flags.push(
      "-c",
      "mcp_servers.querylab.env.QUERYLAB_COMPARISON_IMAGE=" +
        JSON.stringify(process.env.QUERYLAB_COMPARISON_IMAGE),
    );
  if (proLab) mcp("postgres_pro", [resolve("scripts/smoke/pro.mjs"), proLab]);
  const child = spawn("codex.exe", [...flags, "-"], {
    cwd,
    env,
    windowsHide: true,
  });
  child.stdin.on("error", () => {});
  child.stdin.end(prompt);
  return child;
}

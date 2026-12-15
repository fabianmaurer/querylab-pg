// Connect the read-only local third-party server to one operator-owned clone.
// Credentials stay out of Codex flags, tool results and agent files.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { check, hash, name } from "../../dist/core.js";
import { ready } from "../../dist/jobs.js";
const lab = ready(name.parse(process.argv[2]));
check(/^engine-[a-f0-9]{32}$/.test(lab.lab));
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    /^(SystemRoot|Path|Temp|Tmp|SystemDrive|WINDIR|LOCALAPPDATA|USERPROFILE|APPDATA)$/i.test(
      k,
    ),
  ),
);
const child = spawn(
  resolve(".querylab/pro/Scripts/postgres-mcp.exe"),
  ["--access-mode=restricted", "--transport=stdio"],
  {
    env: {
      ...env,
      PYTHONUTF8: "1",
      DATABASE_URI:
        "postgresql://reader:" +
        hash([lab.secret, "reader"]) +
        "@127.0.0.1:" +
        lab.port +
        "/trial",
    },
    stdio: ["inherit", "inherit", "ignore"],
    windowsHide: true,
  },
);
child.on("exit", (code) => (process.exitCode = code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill());

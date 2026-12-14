// Runs as an unprivileged user in a networkless workspace. The operator
// connects this one TCP listener only to the disposable reader database.
const net = require("node:net"),
  fs = require("node:fs"),
  rl = require("node:readline");
const channels = new Map();
let seq = 0;
const send = (x) => process.stdout.write(JSON.stringify(x) + "\n");
function listener(port, kind) {
  net
    .createServer((s) => {
      const id = ++seq;
      channels.set(id, s);
      s.on("error", () => {});
      s.on("close", () => {
        channels.delete(id);
        send({ id, end: true });
      });
      if (kind === "pg") {
        send({ id, open: true });
        s.on("data", (d) => send({ id, data: d.toString("base64") }));
      } else {
        let b = "";
        s.on("data", (d) => {
          b += d;
          if (b.length > 65536) s.destroy();
          else if (b.includes("\n")) {
            try {
              send({ id, kind, args: JSON.parse(b) });
            } catch {
              s.destroy();
            }
          }
        });
      }
    })
    .listen(port, "127.0.0.1");
}
function command(name, port, help) {
  const content =
    '#!/usr/bin/env node\nconst a=process.argv.slice(2);if(!a.length||a.includes("--help")){console.log(' +
    JSON.stringify(help) +
    ");process.exit()}\n" +
    (name === "neutral"
      ? "const args=JSON.parse(a[0])"
      : 'if(a[1]!=="--file")throw Error("use OP --file input.json"); const args={op:a[0],input:JSON.parse(require("fs").readFileSync(a[2],"utf8"))}') +
    '\nconst s=require("net").connect(' +
    port +
    ',"127.0.0.1",()=>s.write(JSON.stringify(args)+"\\n"));s.pipe(process.stdout)';
  fs.writeFileSync("/tmp/" + name, content, { mode: 0o700 });
}
rl.createInterface({ input: process.stdin }).on("line", (line) => {
  const x = JSON.parse(line);
  if (x.init) {
    for (const [f, v] of Object.entries(x.files)) fs.writeFileSync(f, v);
    fs.writeFileSync(
      "/home/node/.pgpass",
      "127.0.0.1:5432:trial:reader:" + x.password + "\n",
      { mode: 0o600 },
    );
    listener(5432, "pg");
    listener(5440, "neutral");
    command(
      "neutral",
      5440,
      'neutral followed by one quoted JSON request, e.g. neutral \'{"op":"reset"}\'',
    );
    if (x.cli) {
      listener(5441, "cli");
      command("querylab", 5441, x.cli);
    }
    setImmediate(() => send({ ready: true }));
  } else {
    const s = channels.get(x.id);
    if (s && x.data) s.write(Buffer.from(x.data, "base64"));
    if (s && x.end)
      s.end(x.result === undefined ? "" : JSON.stringify(x.result) + "\n");
  }
});

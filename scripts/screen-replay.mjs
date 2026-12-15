// Descriptive replay of early write windows. No database or model needed.
import { readdirSync, existsSync } from "node:fs";
import { read, load, check, armDigest, hash } from "../dist/core.js";
import { geo, mean, quant } from "../dist/stats.js";

const observations = [];
const before = Number(process.argv[2] ?? Infinity);
check(before > 0, "Optional cutoff is a job start time in Unix milliseconds.");
for (const dir of readdirSync("runs")) {
  const root = "runs/" + dir;
  if (!existsSync(root + "/manifest.json")) continue;
  const m = load(root + "/manifest.json");
  if (
    m.version !== 3 ||
    m.fixture !== "tlc-2024-01" ||
    m.confirmationWrites !== 100
  )
    continue;
  for (const id of readdirSync(root + "/candidates")) {
    const path = root + "/candidates/" + id;
    const job = load(path + "/job.json");
    if (
      job.state !== "complete" ||
      job.mode !== "confirm" ||
      job.started >= before
    )
      continue;
    const evidence = load(path + "/evidence.json");
    check(hash(evidence) === job.evidence && hash(m) === job.manifest);
    const ratios = evidence.arms.map((arms, i) => {
      function batches(label) {
        const arm = path + "/trials/" + i + "/" + label;
        check(armDigest(arm) === arms[label]);
        const ms = read(arm + "/timings.ndjson")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((r) => r.batch >= 5)
          .map((r) => r.ms);
        check(ms.length === 100 && ms.every((v) => v > 0));
        return ms;
      }
      const a = batches("A"),
        b = batches("B");
      return [20, 100].map((n) => mean(a.slice(0, n)) / mean(b.slice(0, n)));
    });
    check(ratios.length === 6);
    const baseline = geo(ratios.slice(2).map((r) => r[1]));
    observations.push(
      [ratios[0][0], ratios[0][1], geo([ratios[0][1], ratios[1][1]])].map(
        (value) => ({
          error: Math.abs(value - baseline),
          earlyMiss: value < 0.9 && baseline >= 0.9,
          earlyPass: value >= 0.9 && baseline < 0.9,
        }),
      ),
    );
  }
}
check(
  observations.length,
  "No completed six-pair TLC confirmations with 100 batches.",
);
for (const [i, window] of ["1 x 20", "1 x 100", "2 x 100"].entries()) {
  const errors = observations.map((row) => row[i].error);
  console.log({
    window,
    n: errors.length,
    median: quant(errors, 0.5),
    mean: mean(errors),
    earlyMiss: observations.filter((row) => row[i].earlyMiss).length,
    earlyPass: observations.filter((row) => row[i].earlyPass).length,
  });
}

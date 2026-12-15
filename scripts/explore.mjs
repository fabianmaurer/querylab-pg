// Repository-only, sequential development campaign. No model or downloads.
import { freemem, setPriority, constants } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { existsSync } from "node:fs";
import { createLab, stopLab, call } from "../dist/index.js";
import {
  check,
  id,
  load,
  save,
  render,
  candidateSchema,
} from "../dist/core.js";
import { locked, ready, run } from "../dist/jobs.js";
import { clone, using } from "../dist/postgres.js";
import { ids, writeProbe } from "../dist/measure.js";
import { geo, mean, speedupFloor } from "../dist/stats.js";

const labId = "development-" + id();
const names = [
  "pickup-zone",
  "pickup-time",
  "both-zones",
  "settlement",
  "settlement-lower",
  "zone-settlement",
];
const candidates = Object.fromEntries(
  ["empty", ...names].map((n) => [
    n,
    candidateSchema.parse(load("examples/" + n + ".json")),
  ]),
);
setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL);
const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => controller.abort());
function guard() {
  check(!controller.signal.aborted, "CANCELLED");
  check(freemem() >= 1024 ** 3, "Low memory. Stopping before more trials.");
}

// The only varying statement is the update. Each set gets its own fresh clone.
// Reverse the four treatments on the second pass to expose order effects.
async function sensitivity(dir) {
  await locked(labId, async () => {
    const lab = ready(labId),
      keys = await ids(lab),
      rows = [];
    const treatments = ["empty", "both-zones"].flatMap((n) =>
      [true, false].map((touchDest) => ({ n, touchDest })),
    );
    for (let pass = 0; pass < 2; pass++) {
      for (const { n, touchDest } of pass
        ? [...treatments].reverse()
        : treatments) {
        guard();
        await clone(lab, async () => {
          await using(lab, "trial", async (c) => {
            await c.query(
              "ALTER TABLE bench.trips SET (autovacuum_enabled=false)",
            );
            for (const i of candidates[n].indexes) await c.query(render(i).sql);
          });
          const samples = [];
          const { batches, writeCounters } = await writeProbe(
            lab,
            keys,
            100,
            guard,
            (row) => samples.push(row),
            touchDest,
          );
          rows.push({
            pass,
            n,
            touchDest,
            rowsSec: 200000 / mean(batches),
            writeCounters,
            samples,
          });
        });
      }
    }
    const ratio = (touch) =>
      geo(
        [0, 1].map((pass) => {
          const get = (n) =>
            rows.find(
              (r) => r.pass === pass && r.n === n && r.touchDest === touch,
            ).rowsSec;
          return get("both-zones") / get("empty");
        }),
      );
    const summary = {
      scored: false,
      standard: ratio(true),
      totalOnly: ratio(false),
    };
    save(dir + "/sensitivity.json", { summary, rows });
    console.log("Diagnostic only", summary);
  });
}

async function campaign() {
  const { experimentId } = await call("create_experiment", {
    labId,
    workloadId: "mixed",
    seed: 42,
  });
  const dir = run(experimentId);
  console.log("Experiment", experimentId);
  save(dir + "/exploration.json", {
    candidates,
    selection:
      "Recheck the fastest write-only miss above 1.05 if it outranks all eligible scouts. Confirm the fastest eligible result on fresh pairs.",
  });
  async function measure(name, mode) {
    guard();
    const job = await call(
      "submit_candidate",
      { experimentId, candidate: candidates[name], mode },
      controller.signal,
    );
    check(job.state === "complete", job.error || "Incomplete trial");
    const row = load(job.artifact);
    console.log(
      name,
      mode,
      row.outcome,
      row.reasons,
      row.speed.estimate,
      row.write.estimate,
      row.added,
    );
    await wait(1000);
    return { name, ...row };
  }
  await measure("empty", "confirm");
  if (
    (await call("compare_candidates", { experimentId })).calibration.status !==
    "stable"
  )
    throw Error("NOISY. Retry on a quiet host.");
  const scouts = [];
  for (const name of names) scouts.push(await measure(name, "scout"));
  const ranked = scouts
    .filter((r) => r.speed.estimate > speedupFloor)
    .sort((a, b) => b.speed.estimate - a.speed.estimate || a.added - b.added);
  let best = ranked.find((r) => r.outcome === "provisional");
  const miss = ranked.find(
    (r) => r.reasons.length === 1 && r.reasons[0] === "write throughput",
  );
  if (miss && (!best || miss.speed.estimate > best.speed.estimate)) {
    const retry = await measure(miss.name, "screen");
    if (
      retry.outcome === "provisional" &&
      retry.speed.estimate > (best?.speed.estimate ?? speedupFloor)
    )
      best = retry;
  }
  if (best) await measure(best.name, "confirm");
  const comparison = await call("compare_candidates", { experimentId });
  console.log("Decision", comparison.decision);
  if (comparison.decision !== "keep")
    await call("export_proposal", {
      experimentId,
      candidateId: comparison.decision,
    });
  await sensitivity(dir);
}

guard();
check(
  freemem() >= 2 * 1024 ** 3,
  "Wait for at least 2 GiB available memory before starting this campaign.",
);
check(existsSync(".querylab/tlc/trips.csv"), "Prepare the TLC cache first.");
await createLab(labId, "tlc-2024-01", false, "background");
const monitor = setInterval(() => {
  if (freemem() < 1024 ** 3) controller.abort();
}, 1000);
try {
  await campaign();
} finally {
  clearInterval(monitor);
  await stopLab(labId);
}

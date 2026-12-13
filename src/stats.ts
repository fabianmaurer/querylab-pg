import { z } from "zod";
import { cases, shares } from "./workload.js";
import { cap, type Candidate } from "./core.js";
export const modeSchema = z.enum(["smoke", "scout", "confirm", "extended"]);
export type Mode = z.infer<typeof modeSchema>;
export const limitsSchema = z.strictObject({
  maxIndexes: z.number().int().nonnegative().max(cap.indexes),
  maxAddedBytes: z.number().int().nonnegative(),
  minWriteRatio: z.number().nonnegative(),
  protectedQueries: z.array(z.string().regex(/^R[1-5]$/)).max(5),
  maxReadRatio: z.number().positive(),
  absoluteSlackMs: z.number().nonnegative(),
});
export type Limits = z.infer<typeof limitsSchema>;
export const defaults: Limits = {
  maxIndexes: Math.min(2, cap.indexes),
  maxAddedBytes: 256 * 2 ** 20,
  minWriteRatio: 0.9,
  protectedQueries: Object.keys(shares),
  maxReadRatio: 1.2,
  absoluteSlackMs: 2,
};
export function random(seed: number) {
  return () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
export function shuffle<T>(a: T[], rng: () => number) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export function schedule(seed: number, mode: Mode, list = cases) {
  const [pairs, blocks, writes] = {
    smoke: [1, 1, 5],
    scout: [1, 3, 20],
    confirm: [6, 10, 100],
    extended: [12, 10, 100],
  }[mode];
  const rng = random(seed),
    offset = Number(rng() < 0.5);
  return Array.from({ length: pairs }, (_, p) => {
    const cycle: Record<string, number> = {};
    const reads = Array.from({ length: blocks + 1 }, (_, block) =>
      shuffle(
        Object.entries(shares).flatMap(([q, n]) => Array<string>(n).fill(q)),
        rng,
      ).map((q) => {
        const choices = list.filter((t) => t.q === q && t.timed);
        cycle[q] ??= 0;
        return { ...choices[cycle[q]++ % choices.length], block };
      }),
    ).flat();
    return { order: (p + offset) % 2 ? "AB" : "BA", reads, writes };
  });
}
export const mean = (a: number[]) => a.reduce((s, n) => s + n, 0) / a.length;
export const geo = (a: number[]) => Math.exp(mean(a.map(Math.log)));
export const quant = (a: number[], p: number) =>
  a.slice().sort((x, y) => x - y)[Math.ceil(a.length * p) - 1];
export function stats(a: number[]) {
  return {
    n: a.length,
    mean: mean(a),
    p50: quant(a, 0.5),
    p95: quant(a, 0.95),
    exploratory: a.length < 100,
  };
}
export function interval(a: number[], seed: number) {
  const rng = random(seed);
  const samples = Array.from({ length: 10000 }, () =>
    geo(a.map(() => a[Math.floor(rng() * a.length)])),
  );
  return {
    estimate: geo(a),
    low: quant(samples, 0.025),
    high: quant(samples, 0.975),
    pairs: a,
  };
}
export type Metrics = {
  groups: Record<string, ReturnType<typeof stats>>;
  weightedMs: number;
  rowsSec: number;
  added: number;
};
export function score(
  pairs: Record<string, Metrics>[],
  limits: Limits,
  seed: number,
  spec: Candidate,
) {
  const speed = interval(
    pairs.map(({ A, B }) => A.weightedMs / B.weightedMs),
    seed,
  );
  const write = interval(
    pairs.map(({ A, B }) => B.rowsSec / A.rowsSec),
    seed,
  );
  let added = Math.max(...pairs.map((p) => p.B.added)),
    reasons: string[] = [];
  if (added > limits.maxAddedBytes) reasons.push("storage");
  if (write.estimate < limits.minWriteRatio) reasons.push("write throughput");
  const queries = Object.fromEntries(
    Object.keys(pairs[0].A.groups).map((q) => {
      const a = pairs.map((p) => p.A.groups[q].mean),
        b = pairs.map((p) => p.B.groups[q].mean);
      const ratio = geo(b.map((v, i) => v / a[i])),
        deltaMs = mean(b) - mean(a);
      if (
        limits.protectedQueries.includes(q) &&
        ratio > limits.maxReadRatio &&
        deltaMs > limits.absoluteSlackMs
      )
        reasons.push(q + " regression");
      return [q, { baselineMs: mean(a), candidateMs: mean(b), ratio, deltaMs }];
    }),
  );
  const changes = spec.indexes.length + Object.keys(spec.rewrites).length;
  const noisy =
    !changes &&
    (reasons.length > 0 ||
      speed.low > 1.05 ||
      speed.high < 1 / 1.05 ||
      speed.high / speed.low > 1.1);
  const outcome = noisy
    ? "inconclusive"
    : reasons.length
      ? "rejected"
      : pairs.length < 6
        ? "provisional"
        : changes && speed.low > 1.05 && write.low >= limits.minWriteRatio
          ? "confirmed"
          : "inconclusive";
  if (noisy) reasons.push("NOISY");
  else if (!reasons.length && outcome !== "confirmed")
    reasons.push(
      pairs.length < 6
        ? "exploration only"
        : !changes
          ? "unchanged control"
          : "interval does not establish benefit",
    );
  return {
    outcome,
    reasons,
    speed,
    write,
    added,
    changes,
    queries,
    baselineMs: mean(pairs.map((p) => p.A.weightedMs)),
    candidateMs: mean(pairs.map((p) => p.B.weightedMs)),
  };
}

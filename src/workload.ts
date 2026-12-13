import { sql } from "./core.js";
export const shares: Record<string, number> = {
  R1: 7,
  R2: 4,
  R3: 4,
  R4: 3,
  R5: 2,
};
const windows: Record<string, string[]> = {
  M: ["2024-01-01", "2024-02-01"],
  W: ["2024-01-08", "2024-01-15"],
  D: ["2024-01-15", "2024-01-16"],
};
export type Case = { q: string; key: string; values: string[]; timed: boolean };
export const cases: Case[] = [
  "132M 161D 7W 245M -1M",
  "132W 7M 200M -1D",
  "1M 4W 0D -1D",
  "236M 237D 7W -1M",
  "1 2 3 -1",
].flatMap((s, i) =>
  s.split(" ").map((k) => ({
    q: "R" + (i + 1),
    key: "R" + (i + 1) + "_" + k,
    values: i === 4 ? [k] : [k.slice(0, -1), ...windows[k.slice(-1)]],
    timed: k[0] !== "-",
  })),
);
export const workload = {
  version: 1,
  sql,
  shares,
  cases,
  ordered: true,
  types: Object.fromEntries(
    Object.keys(sql).map((q) => [
      q,
      q === "R5"
        ? ["bigint"]
        : ["integer", ...Array(2).fill(q === "R3" ? "date" : "timestamp")],
    ]),
  ),
};

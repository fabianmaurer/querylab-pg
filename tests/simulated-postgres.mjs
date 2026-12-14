// Only copied into the isolated CLI test. Logical clock ticks exercise decisions.
// No network, customer data or database. Never package or use for benchmarks.
import { checks } from "./checks.js";
import { labPath, save } from "./core.js";
export const image = "SIMULATION-ONLY";
let tick = 0,
  index = "";
performance.now = () => tick;
const client = {
  async query(stmt) {
    if (typeof stmt === "object") {
      tick += index ? 1 : 2;
      return { fields: [{ name: "fixture", dataTypeID: 23 }], rows: [["1"]] };
    }
    tick += stmt.startsWith("UPDATE") && index.includes('"dest"') ? 4 : 1;
    if (stmt.startsWith("CREATE INDEX")) index = stmt;
    if (stmt.startsWith("SELECT id FROM"))
      return {
        rows: Array.from({ length: 21000 }, (_, i) => ({ id: String(i + 1) })),
      };
    return {
      rowCount: 100,
      rows: [
        {
          bytes: 8192,
          lsn: "0/0",
          "QUERY PLAN": [{ Plan: { "Node Type": "Simulation" } }],
        },
      ],
    };
  },
};
export async function create(lab, fixture) {
  const l = {
    lab,
    fixture,
    status: "ready",
    created: Date.now(),
    meta: { source: image, checks: await checks(client) },
  };
  save(labPath(lab), l);
  return l;
}
export async function clone(l, fn) {
  index = "";
  return fn();
}
export async function using(l, db, fn) {
  return fn(client);
}
export function resources() {
  return { profile: "simulation", cpu: 1, memory: 0 };
}
export function verify() {}
export function verifyLimits() {}
export function stop() {}
export function doctor() {}

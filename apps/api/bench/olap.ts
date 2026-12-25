/**
 * Latency of the cube's queries on a generated dataset, through the API's result cache.
 * Also times the worst case: each user opening a different cube at once, nothing cached.
 *
 *   npm -w apps/api run bench                   # retail-enterprise, xl (60M sales lines), 10 users
 *   npm -w apps/api run bench -- large 4        # scale, users
 *
 * Set DATASETS_DIR to keep the generated file and reuse it.
 */
import os from "os";
import { buildAggregateSql, buildModel, type AggregateRequest } from "../src/lib/automodel.js";
import { invalidateCache } from "../src/lib/cache.js";
import { DuckDbConnector } from "../src/lib/connectors/connectors.js";
import { awaitGeneration, datasetPath, getDef, jobFor, readMeta, startGeneration, type Scale } from "../src/lib/datasets/index.js";
import { rollupFor, runAggregate } from "../src/lib/rollup.js";

const KEY = "retail-enterprise";
const SECONDS = 60;
/** Pause between a user's clicks. */
const THINK_MS = 1000;
const scale = (process.argv[2] ?? "xl") as Scale;
const users = Number(process.argv[3] ?? 10);
if (!process.env.DATASETS_DIR) throw new Error("Set DATASETS_DIR, so the benchmark never replaces your own datasets");

if (readMeta(KEY)?.scale !== scale) {
  startGeneration(KEY, scale, () => {});
  await awaitGeneration();
  const error = jobFor(KEY)?.error;
  if (error) throw new Error(error);
}
const meta = readMeta(KEY)!;
const fact = getDef(KEY)!.factHint;

const connector = new DuckDbConnector({ path: datasetPath(KEY) });
const model = await buildModel(KEY, connector, { fact });
const { x, y, z, measure } = model.defaults;
const month = model.dimensions.find((d) => d.kind === "time" && d.grain === "month")!.key;

// Real members to slice by, so filters hit data.
const members = (await connector.query(buildAggregateSql(model, { dims: [x], measures: ["count"] }, connector.dialect))).rows
  .map((r) => r[0])
  .filter((v) => v !== null)
  .map(String);
const pick = (i: number) => members[i % members.length];

const shapes: Record<string, (i: number) => AggregateRequest> = {
  "cube (3 dims)": () => ({ dims: [x, y, z], measures: [measure] }),
  "slice (2 dims, 1 filter)": (i) => ({ dims: [y, z], measures: [measure], filters: [{ dim: x, value: pick(i) }] }),
  "trend by month (1 filter)": (i) => ({ dims: [month], measures: [measure], filters: [{ dim: x, value: pick(i) }] }),
  "breakdown (1 dim)": () => ({ dims: [y], measures: [measure, "count"], order: { by: "measure", dir: "desc" }, limit: 14 })
};
const names = Object.keys(shapes);
const timings = new Map<string, number[]>(names.map((n) => [n, []]));

const source = { id: KEY, role: "admin", connector };
const timed = async (req: AggregateRequest) => {
  const t0 = performance.now();
  const { scanned } = await runAggregate(source, model, req);
  return { ms: performance.now() - t0, scanned: scanned !== null };
};

let scans = 0;
const deadline = performance.now() + SECONDS * 1000;
await Promise.all(
  Array.from({ length: users }, async (_, u) => {
    for (let i = u; performance.now() < deadline; i++) {
      const name = names[i % names.length];
      const { ms, scanned } = await timed(shapes[name](i));
      timings.get(name)!.push(ms);
      if (scanned) scans++;
      await new Promise((r) => setTimeout(r, THINK_MS));
    }
  })
);

const axes = model.dimensions.filter((d) => d.key !== "__all" && d.key !== x && d.key !== z);
const cubes = axes
  .map((d) => ({ dims: [x, d.key, z], measures: [measure] }))
  .filter((r) => rollupFor(model, r))
  .slice(0, users);
invalidateCache();
const cold = (await Promise.all(cubes.map(timed))).map((r) => r.ms);
await connector.close();

const quantile = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.ceil(q * xs.length) - 1];
const row = (name: string, xs: number[]) => ({ query: name, n: xs.length, "p50 ms": Math.round(quantile(xs, 0.5)), "p95 ms": Math.round(quantile(xs, 0.95)) });
const rows = meta.tables.find((t) => t.name === fact)!.rows;
console.log(`${rows.toLocaleString("en")} ${getDef(KEY)!.unit}, ${users} users, ${SECONDS} s, ${os.cpus()[0].model} (${os.cpus().length} cores)`);
console.log(`cube: ${x} × ${y} × ${z}, measure ${measure}`);
console.table([...names.map((n) => row(n, timings.get(n)!)), row("all", [...timings.values()].flat()), row("different cubes at once, nothing cached", cold)]);
console.log(`${scans} scans of the data in ${SECONDS} s`);

/**
 * Enterprise-scale sample datasets, generated in-process with DuckDB.
 *
 * Every dataset is built with deterministic SQL (hash-based randomness, ASOF
 * joins against weighted calendars and dimension tables), so tens of millions
 * of rows take seconds to a few minutes and the same scale always yields the
 * same data. A build writes to a temp file and is renamed into place, so the
 * previous copy keeps serving queries until the new one is ready.
 */
import { existsSync, promises as fs, readFileSync, statSync } from "fs";
import path from "path";
import { resolveRepoPath } from "../paths.js";
import { closeDuckFile } from "../connectors/connectors.js";
import { retail } from "./retail.js";
import { saas } from "./saas.js";
import { logistics } from "./logistics.js";
import { SCALES, type DatasetDef, type Scale } from "./types.js";

export { SCALES, type Scale };

export const CATALOG: DatasetDef[] = [retail, saas, logistics];

export type DatasetMeta = {
  key: string;
  scale: Scale;
  generatedAt: string;
  durationMs: number;
  tables: { name: string; rows: number }[];
  totalRows: number;
  bytes: number;
};

export type JobState = {
  key: string;
  scale: Scale;
  status: "running" | "done" | "failed";
  progress: number;
  step: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
};

const jobs = new Map<string, JobState>();
let running: Promise<void> | null = null;

export function datasetsDir(): string {
  return process.env.DATASETS_DIR ?? path.join(resolveRepoPath("data"), "datasets");
}

export const datasetPath = (key: string) => path.join(datasetsDir(), `${key}.duckdb`);
const metaPath = (key: string) => path.join(datasetsDir(), `${key}.json`);

export const getDef = (key: string) => CATALOG.find((d) => d.key === key);

export function readMeta(key: string): DatasetMeta | null {
  try {
    if (!existsSync(datasetPath(key))) return null;
    // Synchronous so the source registry, which lists datasets, stays synchronous.
    const raw = readFileSync(metaPath(key), "utf8");
    return JSON.parse(raw) as DatasetMeta;
  } catch {
    return null;
  }
}

export function jobFor(key: string): JobState | undefined {
  return jobs.get(key);
}

export function catalogView() {
  return CATALOG.map((d) => {
    const meta = readMeta(d.key);
    return {
      key: d.key,
      name: d.name,
      domain: d.domain,
      description: d.description,
      unit: d.unit,
      factHint: d.factHint,
      scales: SCALES.map((s) => ({ scale: s, rows: d.scales[s] })),
      generated: meta,
      job: jobs.get(d.key) ?? null
    };
  });
}

/**
 * Start building a dataset. Resolves once the job is queued; progress is read
 * with `jobFor`. `onReady` runs after the file is swapped into place.
 */
export function startGeneration(key: string, scale: Scale, onReady: (key: string) => Promise<void> | void): JobState {
  const def = getDef(key);
  if (!def) throw new Error(`Unknown dataset: ${key}`);
  if (!SCALES.includes(scale)) throw new Error(`Unknown scale: ${scale}`);
  if (running) {
    const busy = [...jobs.values()].find((j) => j.status === "running");
    throw new Error(`Another dataset is being generated (${busy ? getDef(busy.key)?.name : "unknown"}); try again when it finishes`);
  }
  const job: JobState = { key, scale, status: "running", progress: 0, step: "Starting", startedAt: new Date().toISOString() };
  jobs.set(key, job);
  running = generate(def, scale, job)
    .then(async () => {
      job.status = "done";
      job.progress = 1;
      job.step = "Ready";
      job.finishedAt = new Date().toISOString();
      await onReady(key);
    })
    .catch((err) => {
      job.status = "failed";
      job.error = err instanceof Error ? err.message : String(err);
      job.finishedAt = new Date().toISOString();
    })
    .finally(() => {
      running = null;
    });
  return job;
}

/** Wait for the current build, if any (tests and shutdown). */
export async function awaitGeneration(): Promise<void> {
  await running;
}

async function generate(def: DatasetDef, scale: Scale, job: JobState): Promise<void> {
  const started = Date.now();
  const dir = datasetsDir();
  await fs.mkdir(dir, { recursive: true });
  const final = datasetPath(def.key);
  const tmp = `${final}.building`;
  await fs.rm(tmp, { force: true });
  await fs.rm(`${tmp}.wal`, { force: true });

  const n = def.scales[scale];
  const steps = def.steps(n);
  const total = steps.reduce((a, s) => a + s.weight, 0);
  const { DuckDBInstance } = await import("@duckdb/node-api");
  const spill = path.join(dir, "tmp");
  await fs.mkdir(spill, { recursive: true });
  const instance = await DuckDBInstance.create(tmp, {
    preserve_insertion_order: "false",
    temp_directory: spill
  });
  let tables: { name: string; rows: number }[] = [];
  try {
    const conn = await instance.connect();
    let done = 0;
    for (const step of steps) {
      job.step = step.label;
      await conn.run(step.sql);
      done += step.weight;
      job.progress = Math.min(0.97, done / total);
    }
    job.step = "Indexing and compacting";
    await conn.run("CHECKPOINT");
    const res = await conn.runAndReadAll(
      "SELECT table_name, estimated_size FROM duckdb_tables() WHERE schema_name = 'main' AND NOT temporary ORDER BY table_name"
    );
    tables = (res.getRowsJS() as unknown[][]).map((r) => ({ name: String(r[0]), rows: Number(r[1]) }));
    conn.closeSync();
  } finally {
    instance.closeSync();
  }

  // Swap the new file in. Open read-only handles on the old file are released
  // first so the next query reopens the new one.
  await closeDuckFile(final);
  await fs.rename(tmp, final);
  await fs.rm(`${tmp}.wal`, { force: true });
  const meta: DatasetMeta = {
    key: def.key,
    scale,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    tables,
    totalRows: tables.reduce((a, t) => a + t.rows, 0),
    bytes: statSync(final).size
  };
  await fs.writeFile(metaPath(def.key), JSON.stringify(meta, null, 2));
}

export async function deleteDataset(key: string): Promise<void> {
  if (jobs.get(key)?.status === "running") throw new Error("This dataset is still being generated");
  await closeDuckFile(datasetPath(key));
  await fs.rm(datasetPath(key), { force: true });
  await fs.rm(`${datasetPath(key)}.wal`, { force: true });
  await fs.rm(metaPath(key), { force: true });
  jobs.delete(key);
}

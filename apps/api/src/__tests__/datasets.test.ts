import { describe, it, expect, beforeAll, afterAll } from "vitest";
import os from "os";
import path from "path";
import { mkdtempSync, rmSync } from "fs";
import { DuckDbConnector, closeDuckFile } from "../lib/connectors/connectors.js";
import { buildAggregateSql, buildModel } from "../lib/automodel.js";
import { CATALOG, awaitGeneration, datasetPath, jobFor, readMeta, startGeneration } from "../lib/datasets/index.js";

const SCALED_TABLE: Record<string, string> = { "retail-enterprise": "sales", "saas-metrics": "usage_events", "logistics-network": "shipments" };
const HEADLINE: Record<string, string> = { "retail-enterprise": "sum:net_revenue", "saas-metrics": "sum:amount", "logistics-network": "sum:revenue" };
const dir = mkdtempSync(path.join(os.tmpdir(), "trace-datasets-"));

beforeAll(() => {
  process.env.DATASETS_DIR = dir;
});
afterAll(async () => {
  for (const d of CATALOG) await closeDuckFile(datasetPath(d.key));
  rmSync(dir, { recursive: true, force: true });
});

// Shrink the catalog's "small" scale so the suite stays fast.
for (const d of CATALOG) d.scales.small = d.key === "logistics-network" ? 20_000 : 40_000;

describe.each(CATALOG.map((d) => [d.key, d] as const))("generated dataset %s", (key, def) => {
  let connector: DuckDbConnector;

  beforeAll(async () => {
    startGeneration(key, "small", () => {});
    await awaitGeneration();
    expect(jobFor(key)?.error).toBeUndefined();
    connector = new DuckDbConnector({ path: datasetPath(key) });
  }, 120_000);

  afterAll(() => connector.close());

  it("writes the file and metadata with a plausible row count", () => {
    const meta = readMeta(key)!;
    expect(meta.scale).toBe("small");
    const scaled = meta.tables.find((t) => t.name === SCALED_TABLE[key])!;
    // The scaled table follows the requested size within the generators' random spread.
    expect(scaled.rows).toBeGreaterThan(def.scales.small * 0.7);
    expect(scaled.rows).toBeLessThan(def.scales.small * 1.6);
    expect(meta.tables.length).toBeGreaterThanOrEqual(10);
  });

  it("is deterministic: the same scale yields the same rows", async () => {
    const first = (await connector.query(`SELECT COUNT(*) FROM ${def.factHint}`)).rows[0][0];
    await connector.close();
    startGeneration(key, "small", () => {});
    await awaitGeneration();
    const again = new DuckDbConnector({ path: datasetPath(key) });
    expect((await again.query(`SELECT COUNT(*) FROM ${def.factHint}`)).rows[0][0]).toBe(first);
    await again.close();
  }, 120_000);

  it("has no orphaned foreign keys on the fact table", async () => {
    const tables = await connector.introspect();
    const fact = tables.find((t) => t.name === def.factHint)!;
    expect(fact.foreignKeys.length).toBeGreaterThanOrEqual(2);
    for (const fk of fact.foreignKeys) {
      const res = await connector.query(
        `SELECT COUNT(*) FROM ${def.factHint} f LEFT JOIN ${fk.refTable} r ON r.${fk.refColumn} = f.${fk.column} WHERE f.${fk.column} IS NOT NULL AND r.${fk.refColumn} IS NULL`
      );
      expect(res.rows[0][0], `${fk.column} → ${fk.refTable}`).toBe(0);
    }
  });

  it("is read-only and cannot read files from the host", async () => {
    await expect(connector.query("CREATE TABLE evil AS SELECT 1")).rejects.toThrow();
    await expect(connector.query("SELECT * FROM read_csv('/etc/hosts')")).rejects.toThrow(/file system|permission/i);
    await expect(connector.query("SET enable_external_access = true")).rejects.toThrow();
  });

  it("chooses sensible headline measures and axes (no summed prices, no yes/no flags)", async () => {
    const model = await buildModel(key, connector, {});
    expect(model.measures[0].key).toBe(HEADLINE[key]);
    expect(model.measures.map((m) => m.key).filter((k) => k.startsWith("sum:"))).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/price|rate|_days$/)])
    );
    const axes = [model.defaults.x, model.defaults.y, model.defaults.z].map((k) => model.dimensions.find((d) => d.key === k)!);
    expect(axes.filter((d) => d.flag)).toEqual([]);
  }, 60_000);

  it("feeds the automatic model: picks the intended fact, joins, measures and drill paths", async () => {
    const model = await buildModel(key, connector, {});
    expect(model.fact.table).toBe(def.factHint);
    expect(model.joins.length).toBeGreaterThanOrEqual(3);
    expect(model.measures.length).toBeGreaterThanOrEqual(3);
    const sql = buildAggregateSql(model, { dims: [model.dimensions.find((d) => d.kind === "category")!.key], measures: [model.measures[0].key], limit: 5 }, connector.dialect);
    const res = await connector.query(sql);
    expect(res.rows.length).toBeGreaterThan(0);
  }, 60_000);
});

describe("generation guards", () => {
  it("refuses to start a second build while one is running", async () => {
    const [a, b] = CATALOG;
    startGeneration(a.key, "small", () => {});
    expect(() => startGeneration(b.key, "small", () => {})).toThrow(/being generated/);
    await awaitGeneration();
  }, 120_000);

  it("rejects unknown datasets and scales", () => {
    expect(() => startGeneration("nope", "small", () => {})).toThrow(/Unknown dataset/);
    expect(() => startGeneration(CATALOG[0].key, "gigantic" as never, () => {})).toThrow(/Unknown scale/);
  });
});

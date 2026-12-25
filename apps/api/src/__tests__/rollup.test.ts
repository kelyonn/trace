import { describe, it, expect } from "vitest";
import type { AutoModel } from "../lib/automodel.js";
import type { Connector } from "../lib/connectors/types.js";
import { duckdbDialect } from "../lib/connectors/dialects.js";
import { runAggregate } from "../lib/rollup.js";

const dim = (key: string) => ({ key, alias: "f", cardinality: 5, sql: key });
const model = {
  dialect: "duckdb",
  fact: { table: "t" },
  joins: [],
  dimensions: [dim("a"), dim("b")],
  measures: [{ key: "count", sql: "COUNT(*)", aliases: ["f"] }]
} as unknown as AutoModel;

describe("scan queue", () => {
  it("runs DuckDB scans one at a time, and a failed one doesn't block the next", async () => {
    let running = 0;
    let most = 0;
    const connector = {
      dialect: duckdbDialect,
      query: async (sql: string) => {
        most = Math.max(most, ++running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        if (sql.includes("SELECT a")) throw new Error("boom");
        return { columns: [{ name: "d0", type: "varchar" }, { name: "m0", type: "bigint" }], rows: [["x", 2]] };
      }
    } as unknown as Connector;
    const source = { id: "queue-test", role: "admin", connector };
    const [failed, ok] = await Promise.allSettled([
      runAggregate(source, model, { dims: ["a"], measures: ["count"] }),
      runAggregate(source, model, { dims: ["b"], measures: ["count"] })
    ]);
    expect(failed.status).toBe("rejected");
    expect(ok).toMatchObject({ status: "fulfilled", value: { rows: [["x", 2]] } });
    expect(most).toBe(1);
  });
});

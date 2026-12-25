/**
 * Runs aggregate queries through the result cache.
 *
 * On DuckDB sources, a query that only filters, sorts or limits is answered from
 * a rollup: one scan grouped by every dimension the query names, filters included.
 * Slicing a cube by another member then reads that rollup, not the fact table.
 * Requests that need a scan already in progress wait for it, and scans of one source take turns.
 */
import { buildAggregateSql, type AggregateRequest, type AutoModel } from "./automodel.js";
import { getCached, makeCacheKey, setCached, type QueryPayload } from "./cache.js";
import type { Connector } from "./connectors/types.js";

const MAX_ROWS = 100000;
const MAX_CELLS = 50000;
/** Members to expect of a time dimension, whose cardinality isn't profiled (about ten years). */
const GRAIN_MEMBERS = { year: 10, quarter: 40, month: 120 };

const inflight = new Map<string, Promise<QueryPayload>>();
/** The end of each DuckDB source's queue of scans. */
const queues = new Map<string, Promise<void>>();

/** One DuckDB scan uses every core, so side by side they only slow each other down: they take turns. */
function inTurn<T>(connector: Connector, sourceId: string, run: () => Promise<T>): Promise<T> {
  if (connector.dialect.name !== "duckdb") return run();
  const turn = (queues.get(sourceId) ?? Promise.resolve()).then(run);
  queues.set(sourceId, turn.then(() => {}, () => {}));
  return turn;
}

export type AggregateResult = QueryPayload & {
  /** The SQL that ran for this request, or null if a cached or running scan answered it. */
  scanned: string | null;
};

/** The rollup that can answer `req`, or null if it has to be queried directly. */
export function rollupFor(model: AutoModel, req: AggregateRequest): AggregateRequest | null {
  // shortcut: DuckDB only, because filtering here matches its case-sensitive text comparison; add other engines once their collations are handled.
  if (model.dialect !== "duckdb") return null;
  // Averages and distinct counts can't be added up from partial groups.
  if (!req.measures.every((m) => m === "count" || m.startsWith("sum:"))) return null;
  const dims = [...new Set([...req.dims, ...(req.filters ?? []).map((f) => f.dim)])].sort();
  const cells = dims.reduce((n, key) => {
    const d = model.dimensions.find((x) => x.key === key);
    return n * (d?.cardinality ?? (d?.grain ? GRAIN_MEMBERS[d.grain] : Infinity));
  }, 1);
  return cells <= MAX_CELLS ? { dims, measures: [...new Set(req.measures)].sort() } : null;
}

/** Answers `req` from its rollup's rows, as DuckDB would. */
export function fromRollup(rollup: AggregateRequest, data: QueryPayload, req: AggregateRequest): QueryPayload {
  const dimAt = req.dims.map((d) => rollup.dims.indexOf(d));
  const measureAt = req.measures.map((m) => rollup.dims.length + rollup.measures.indexOf(m));
  const filters = (req.filters ?? []).map((f) => ({ at: rollup.dims.indexOf(f.dim), value: f.value }));

  const groups = new Map<string, unknown[]>();
  // Without dimensions, SQL returns one row even when nothing matches.
  if (!req.dims.length) groups.set("[]", req.measures.map((m) => (m === "count" ? 0 : null)));
  for (const row of data.rows) {
    if (!filters.every((f) => row[f.at] === f.value)) continue;
    const labels = dimAt.map((i) => row[i]);
    const key = JSON.stringify(labels);
    let out = groups.get(key);
    if (!out) groups.set(key, (out = [...labels, ...req.measures.map(() => null)]));
    for (const [i, at] of measureAt.entries()) {
      const v = row[at];
      if (v !== null) out[labels.length + i] = Number(out[labels.length + i] ?? 0) + Number(v);
    }
  }

  let rows = [...groups.values()];
  if (req.order) {
    const at = (req.order.by === "measure" ? req.dims.length : 0) + (req.order.index ?? 0);
    const sign = req.order.dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      const [x, y] = [a[at] as string | number | null, b[at] as string | number | null];
      if (x === y) return 0;
      if (x === null) return 1; // NULLS LAST in both directions
      if (y === null) return -1;
      return x < y ? -sign : sign;
    });
  }
  if (req.limit) rows = rows.slice(0, Math.max(1, Math.floor(req.limit)));

  const columns = [
    ...dimAt.map((at, i) => ({ name: `d${i}`, type: data.columns[at].type })),
    ...measureAt.map((at, i) => ({ name: `m${i}`, type: data.columns[at].type }))
  ];
  return { columns, rows, rowCount: rows.length };
}

export async function runAggregate(
  source: { id: string; role: string; connector: Connector },
  model: AutoModel,
  req: AggregateRequest
): Promise<AggregateResult> {
  const { id, role, connector } = source;
  const scan = async (sql: string): Promise<AggregateResult> => {
    const key = makeCacheKey(id, role, sql);
    // Nothing may be awaited between this check and inflight.set, or two requests could both scan.
    const hit = getCached(key) ?? inflight.get(key);
    if (hit) return { ...(await hit), scanned: null };
    const running = inTurn(connector, id, () => connector.query(sql, MAX_ROWS))
      .then(({ columns, rows }) => {
        const payload = { columns, rows, rowCount: rows.length };
        setCached(key, payload);
        return payload;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, running);
    return { ...(await running), scanned: sql };
  };

  const rollup = rollupFor(model, req);
  if (rollup) {
    const data = await scan(buildAggregateSql(model, rollup, connector.dialect));
    // Cardinalities are sampled, so a rollup can still turn out too big to be complete.
    if (data.rowCount < MAX_ROWS) return { ...fromRollup(rollup, data, req), scanned: data.scanned };
  }
  return scan(buildAggregateSql(model, req, connector.dialect));
}

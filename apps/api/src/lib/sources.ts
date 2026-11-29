/**
 * Data source registry. Sources are hot-swappable: they can be added, edited,
 * tested, activated and removed at runtime without restarting the API.
 *
 * - Each signed-in user has their own active source (carried in the request
 *   scope); the server-wide default applies when nobody is signed in.
 * - Connectors are reference-counted: a swap, edit or removal retires the old
 *   connector, which closes once its in-flight queries finish. Idle external
 *   connectors are closed after a while and reopen on next use.
 * - Generated enterprise datasets (DuckDB files) appear as built-in sources
 *   as soon as they exist.
 */
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import type { Connector, SourceKind } from "./connectors/types.js";
import {
  DuckDbConnector,
  MysqlConnector,
  PgliteConnector,
  PostgresConnector,
  SqliteConnector,
  TrinoConnector,
  type DuckDbConfig,
  type MysqlConfig,
  type PostgresConfig,
  type SqliteConfig,
  type TrinoConfig
} from "./connectors/connectors.js";
import { getEmbeddedDb } from "./embedded.js";
import { getFilesDb } from "./uploads.js";
import { ensureFleetSample, fleetSamplePath } from "./samples.js";
import { dataDir } from "./store.js";
import { currentScope } from "./request-scope.js";
import { CATALOG, datasetPath, readMeta } from "./datasets/index.js";

export type SourceConfig = {
  id: string;
  name: string;
  kind: SourceKind;
  config: Record<string, unknown>;
  builtin?: boolean;
  /** Requires a verified Keycloak JWT before it can be activated (FR-2). */
  requiresAuth?: boolean;
  /** Set for generated datasets: the catalog key. */
  dataset?: string;
  /** Preferred fact table when the client does not pick one. */
  defaultFact?: string;
  description?: string;
  createdAt: string;
  updatedAt?: string;
};

export type SourceStatus = "connected" | "auth_required" | "error" | "available";

export const KIND_LABELS: Record<SourceKind, string> = {
  demo: "Demo (embedded Postgres)",
  files: "Uploaded files",
  postgres: "PostgreSQL",
  mysql: "MySQL / MariaDB",
  sqlite: "SQLite",
  trino: "Trino",
  duckdb: "DuckDB"
};

const trinoUrl = process.env.TRINO_URL ?? "http://localhost:8080";
const IDLE_CLOSE_MS = Number(process.env.SOURCE_IDLE_CLOSE_MS ?? 10 * 60 * 1000);

const BUILTINS: SourceConfig[] = [
  { id: "demo", name: "Retail demo", kind: "demo", config: {}, builtin: true, createdAt: "2024-01-01T00:00:00Z" },
  { id: "files", name: "Uploaded files", kind: "files", config: {}, builtin: true, createdAt: "2024-01-01T00:00:00Z" },
  {
    id: "fleet-sample",
    name: "Fleet trips (SQLite sample)",
    kind: "sqlite",
    config: { path: "(generated on first use)" },
    builtin: true,
    createdAt: "2024-01-01T00:00:00Z"
  },
  {
    id: "trino-local",
    name: "Trino (docker compose)",
    kind: "trino",
    config: { url: trinoUrl, catalog: "postgres", schema: "public" },
    builtin: true,
    createdAt: "2024-01-01T00:00:00Z"
  }
];

export const datasetSourceId = (key: string) => `ds-${key}`;

/** Generated datasets that exist on disk, as sources. */
function datasetSources(): SourceConfig[] {
  const out: SourceConfig[] = [];
  for (const def of CATALOG) {
    const meta = readMeta(def.key);
    if (!meta) continue;
    out.push({
      id: datasetSourceId(def.key),
      name: def.name,
      kind: "duckdb",
      config: { path: datasetPath(def.key), scale: meta.scale, rows: meta.totalRows },
      builtin: true,
      dataset: def.key,
      defaultFact: def.factHint,
      description: def.description,
      createdAt: meta.generatedAt
    });
  }
  return out;
}

type Tracked = { connector: Connector; inflight: number; lastUsed: number; retired: boolean };

let custom: SourceConfig[] = [];
let defaultId = "demo";
const connectors = new Map<string, Tracked>();
const lastError = new Map<string, string>();
const listeners = new Set<(id: string) => void>();
const sourcesFile = () => path.join(dataDir, "sources.json");

export function allSources(): SourceConfig[] {
  return [...BUILTINS, ...datasetSources(), ...custom];
}

export function getSource(id: string): SourceConfig | undefined {
  return allSources().find((s) => s.id === id);
}

/** The server-wide default source (used when a request has no user selection). */
export function defaultSourceId(): string {
  return getSource(defaultId) ? defaultId : "demo";
}

/** The source the current request runs against. */
export function activeSourceId(): string {
  const scoped = currentScope()?.sourceId;
  if (scoped && getSource(scoped)) return scoped;
  return defaultSourceId();
}

export function onSourceChange(fn: (id: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function createConnector(kind: SourceKind, config: Record<string, unknown>): Connector {
  switch (kind) {
    case "demo":
      return new PgliteConnector("demo", () => getEmbeddedDb());
    case "files":
      return new PgliteConnector("files", () => getFilesDb());
    case "postgres":
      return new PostgresConnector(config as PostgresConfig);
    case "mysql":
      return new MysqlConnector(config as MysqlConfig);
    case "sqlite":
      return new SqliteConnector(config as SqliteConfig);
    case "trino":
      return new TrinoConnector(config as TrinoConfig);
    case "duckdb":
      return new DuckDbConnector(config as DuckDbConfig);
    default:
      throw new Error(`Unsupported source kind: ${kind as string}`);
  }
}

const isShared = (c: Connector) => c.kind === "demo" || c.kind === "files";

/** Wraps a connector so every call is counted; a retired connector closes once idle. */
function track(inner: Connector): Tracked {
  const t: Tracked = { connector: inner, inflight: 0, lastUsed: Date.now(), retired: false };
  const wrap =
    <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      t.inflight++;
      t.lastUsed = Date.now();
      try {
        return await fn(...a);
      } finally {
        t.inflight--;
        t.lastUsed = Date.now();
        if (t.retired && t.inflight === 0) void inner.close();
      }
    };
  t.connector = {
    kind: inner.kind,
    dialect: inner.dialect,
    query: wrap((sql: string, max?: number) => inner.query(sql, max)),
    introspect: wrap(() => inner.introspect()),
    explain: wrap((sql: string) => inner.explain(sql)),
    ping: wrap(() => inner.ping()),
    close: () => inner.close()
  };
  return t;
}

export function connectorFor(id: string): Connector {
  const existing = connectors.get(id);
  if (existing && !existing.retired) return existing.connector;
  const src = getSource(id);
  if (!src) throw new Error(`Unknown data source: ${id}`);
  const inner = id === "fleet-sample" ? lazySample() : createConnector(src.kind, src.config);
  const t = track(inner);
  connectors.set(id, t);
  return t.connector;
}

/** Retire a source's connector: it stops taking new work and closes when idle. */
export function resetConnector(id: string): void {
  const t = connectors.get(id);
  if (!t) return;
  connectors.delete(id);
  t.retired = true;
  if (t.inflight === 0 && !isShared(t.connector)) void t.connector.close();
}

/** Close external connectors nobody has used for a while; they reopen on demand. */
function reapIdle(): void {
  const now = Date.now();
  for (const [id, t] of connectors) {
    if (isShared(t.connector) || t.inflight > 0) continue;
    if (now - t.lastUsed > IDLE_CLOSE_MS) resetConnector(id);
  }
}
const reaper = setInterval(reapIdle, 60_000);
reaper.unref();

export function connectorStats(id: string): { open: boolean; inflight: number; lastUsed: string | null } {
  const t = connectors.get(id);
  return { open: !!t, inflight: t?.inflight ?? 0, lastUsed: t ? new Date(t.lastUsed).toISOString() : null };
}

/** The fleet sample file is generated the first time it is used. */
function lazySample(): Connector {
  const inner = createConnector("sqlite", { path: fleetSamplePath() });
  const ready = () => ensureFleetSample();
  return {
    kind: inner.kind,
    dialect: inner.dialect,
    query: async (sql, max) => (await ready(), inner.query(sql, max)),
    introspect: async () => (await ready(), inner.introspect()),
    explain: async (sql) => (await ready(), inner.explain(sql)),
    ping: async () => (await ready(), inner.ping()),
    close: () => inner.close()
  };
}

export function activeConnector(): Connector {
  return connectorFor(activeSourceId());
}

export async function testConnector(c: Connector): Promise<{ ok: true; tables: number; ms: number } | { ok: false; error: string }> {
  const started = Date.now();
  try {
    await c.ping();
    const tables = await c.introspect();
    return { ok: true, tables: tables.length, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Ping a source and record the outcome; throws when it cannot be reached. */
export async function checkSource(id: string): Promise<void> {
  const c = connectorFor(id);
  try {
    await c.ping();
    lastError.delete(id);
  } catch (err) {
    lastError.set(id, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

/**
 * Make `id` the server-wide default. Per-user selection is stored with the
 * user's account; this is what everyone else (and anonymous mode) sees.
 */
export async function activateSource(id: string): Promise<void> {
  if (!getSource(id)) throw new Error(`Unknown data source: ${id}`);
  await checkSource(id);
  defaultId = id;
  await persist();
}

export async function addSource(input: {
  name: string;
  kind: SourceKind;
  config: Record<string, unknown>;
  requiresAuth?: boolean;
}): Promise<SourceConfig> {
  if (input.kind === "demo" || input.kind === "files") throw new Error("Built-in source kinds cannot be added");
  const src: SourceConfig = {
    id: `${input.kind}-${randomUUID().slice(0, 8)}`,
    name: input.name.trim() || KIND_LABELS[input.kind],
    kind: input.kind,
    config: input.config,
    requiresAuth: input.requiresAuth,
    createdAt: new Date().toISOString()
  };
  custom.push(src);
  await persist();
  return src;
}

/**
 * Edit a custom source. Omitted secrets (password, token) keep their stored
 * value so clients can save without re-entering them. The old connector is
 * retired so the next query uses the new settings.
 */
export async function updateSource(
  id: string,
  patch: { name?: string; config?: Record<string, unknown>; requiresAuth?: boolean }
): Promise<SourceConfig> {
  const src = custom.find((s) => s.id === id);
  if (!src) throw new Error(getSource(id) ? "Built-in sources cannot be edited" : `Unknown data source: ${id}`);
  if (patch.name !== undefined) src.name = patch.name.trim() || src.name;
  if (patch.requiresAuth !== undefined) src.requiresAuth = patch.requiresAuth;
  if (patch.config) {
    const next = { ...patch.config };
    for (const [k, v] of Object.entries(src.config)) {
      if (SECRET_KEYS.test(k) && (next[k] === undefined || next[k] === "" || next[k] === MASK)) next[k] = v;
    }
    src.config = next;
  }
  src.updatedAt = new Date().toISOString();
  resetConnector(id);
  lastError.delete(id);
  await persist();
  listeners.forEach((fn) => fn(id));
  return src;
}

/** Merge a stored source's secrets into a config being tested from the edit form. */
export function withStoredSecrets(id: string | undefined, config: Record<string, unknown>): Record<string, unknown> {
  const src = id ? custom.find((s) => s.id === id) : undefined;
  if (!src) return config;
  const next = { ...config };
  for (const [k, v] of Object.entries(src.config)) {
    if (SECRET_KEYS.test(k) && (next[k] === undefined || next[k] === "" || next[k] === MASK)) next[k] = v;
  }
  return next;
}

export async function removeSource(id: string): Promise<void> {
  const src = getSource(id);
  if (!src) throw new Error(`Unknown data source: ${id}`);
  if (src.builtin) throw new Error("Built-in sources cannot be removed");
  custom = custom.filter((s) => s.id !== id);
  resetConnector(id);
  lastError.delete(id);
  if (defaultId === id) defaultId = "demo";
  await persist();
  listeners.forEach((fn) => fn(id));
}

export function sourceStatus(src: SourceConfig): SourceStatus {
  if (lastError.has(src.id)) return "error";
  if (src.id === activeSourceId()) return "connected";
  if (src.requiresAuth) return "auth_required";
  return "available";
}

export function sourceError(id: string): string | undefined {
  return lastError.get(id);
}

const SECRET_KEYS = /password|secret|token/i;
const MASK = "••••••";

/** Config safe to send to clients: secrets and credentials in URLs are masked. */
export function redact(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    if (SECRET_KEYS.test(k) && v) out[k] = MASK;
    else if (typeof v === "string" && /:\/\/[^/]*:[^@/]+@/.test(v)) out[k] = v.replace(/(:\/\/[^:/]+:)[^@/]+@/, `$1${MASK}@`);
    else out[k] = v;
  }
  return out;
}

async function persist(): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(sourcesFile(), JSON.stringify({ activeId: defaultId, sources: custom }, null, 2), { mode: 0o600 });
}

export async function initSources(defaultActive?: string): Promise<void> {
  try {
    const raw = JSON.parse(await fs.readFile(sourcesFile(), "utf8")) as { activeId?: string; sources?: SourceConfig[] };
    custom = (raw.sources ?? []).filter((s) => s && s.id && s.kind);
    if (raw.activeId && getSource(raw.activeId)) defaultId = raw.activeId;
  } catch {
    custom = [];
  }
  if (defaultActive && getSource(defaultActive)) defaultId = defaultActive;
}

/** Test helper: reset registry state. */
export function __resetSources(): void {
  custom = [];
  defaultId = "demo";
  connectors.clear();
  lastError.clear();
}

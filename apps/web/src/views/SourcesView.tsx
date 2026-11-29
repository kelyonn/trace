import { useCallback, useEffect, useRef, useState } from "react";
import type { Requester } from "../lib/api";
import type { AuthState } from "../hooks/useAuth";
import { formatNumber } from "../lib/format";
import type { StatusPayload } from "../lib/api";

export type SourceItem = {
  id: string;
  name: string;
  kind: "demo" | "files" | "postgres" | "mysql" | "sqlite" | "trino" | "duckdb";
  kindLabel: string;
  builtin: boolean;
  requiresAuth: boolean;
  status: "connected" | "auth_required" | "error" | "available";
  error: string | null;
  config: Record<string, unknown>;
  dataset: string | null;
  description: string | null;
  isDefault: boolean;
  connection: { open: boolean; inflight: number; lastUsed: string | null };
  updatedAt: string | null;
};

type Kind = "postgres" | "mysql" | "sqlite" | "trino" | "duckdb";

type Scale = "small" | "medium" | "large" | "xl";
type DatasetItem = {
  key: string;
  name: string;
  domain: string;
  description: string;
  unit: string;
  sourceId: string;
  scales: { scale: Scale; rows: number }[];
  generated: { scale: Scale; generatedAt: string; durationMs: number; totalRows: number; bytes: number; tables: { name: string; rows: number }[] } | null;
  job: { status: "running" | "done" | "failed"; progress: number; step: string; scale: Scale; error?: string } | null;
};

const SCALE_LABEL: Record<Scale, string> = { small: "Small", medium: "Medium", large: "Large", xl: "XL" };
const compact = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${+(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const bytesLabel = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);

type Props = {
  request: Requester;
  status: StatusPayload | null;
  sources: SourceItem[];
  activeSourceId: string | null;
  onActivate: (id: string) => Promise<void>;
  onChanged: () => void;
  onUploaded: (table: string) => void;
  onToast: (kind: "ok" | "bad" | "info", text: string) => void;
  canManage: boolean;
  accountsOn: boolean;
  apiKey: string;
  role: string;
  authState: AuthState;
  onApiKeyChange: (v: string) => void;
  onRoleChange: (v: string) => void;
  onLogin: () => void;
  onLogout: () => void;
};

const FIELDS: Record<Kind, { key: string; label: string; placeholder?: string; type?: string; wide?: boolean }[]> = {
  postgres: [
    { key: "connectionString", label: "Connection string (or fill the fields below)", placeholder: "postgres://user:pass@host:5432/db", wide: true },
    { key: "host", label: "Host", placeholder: "localhost" },
    { key: "port", label: "Port", placeholder: "5432", type: "number" },
    { key: "database", label: "Database" },
    { key: "schema", label: "Schema", placeholder: "public" },
    { key: "user", label: "User" },
    { key: "password", label: "Password", type: "password" }
  ],
  mysql: [
    { key: "connectionString", label: "Connection string (or fill the fields below)", placeholder: "mysql://user:pass@host:3306/db", wide: true },
    { key: "host", label: "Host", placeholder: "localhost" },
    { key: "port", label: "Port", placeholder: "3306", type: "number" },
    { key: "database", label: "Database", wide: true },
    { key: "user", label: "User" },
    { key: "password", label: "Password", type: "password" }
  ],
  sqlite: [{ key: "path", label: "Path to the .sqlite / .db file on the API server", placeholder: "/data/warehouse.sqlite", wide: true }],
  duckdb: [{ key: "path", label: "Path to the .duckdb file on the API server (opened read-only)", placeholder: "/data/warehouse.duckdb", wide: true }],
  trino: [
    { key: "url", label: "Coordinator URL", placeholder: "http://localhost:8080", wide: true },
    { key: "catalog", label: "Catalog", placeholder: "hive" },
    { key: "schema", label: "Schema", placeholder: "default" },
    { key: "user", label: "User", placeholder: "trace" }
  ]
};

const KIND_LABEL: Record<Kind, string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL / MariaDB",
  sqlite: "SQLite file",
  duckdb: "DuckDB file",
  trino: "Trino"
};

const describe = (s: SourceItem) => {
  const c = s.config;
  if (s.kind === "demo") return "Synthetic retail data in an embedded Postgres";
  if (s.kind === "files") return "CSV and JSON uploads, stored as tables";
  if (c.connectionString) return String(c.connectionString);
  if (s.dataset) return `${compact(Number(c.rows ?? 0))} rows generated · ${s.description ?? ""}`;
  if (s.kind === "sqlite" || s.kind === "duckdb") return String(c.path ?? "");
  if (s.kind === "trino") return `${c.url} · ${c.catalog}.${c.schema}`;
  return [c.user ? `${c.user}@` : "", c.host ?? "", c.port ? `:${c.port}` : "", c.database ? `/${c.database}` : ""].join("");
};

const SourcesView = (p: Props) => {
  const [kind, setKind] = useState<Kind>("postgres");
  const [name, setName] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  const [ssl, setSsl] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [over, setOver] = useState(false);
  const [uploaded, setUploaded] = useState<{ table: string; rows: number; columns: { name: string; type: string }[] }[]>([]);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [editing, setEditing] = useState<SourceItem | null>(null);
  const [datasets, setDatasets] = useState<DatasetItem[]>([]);
  const [scaleFor, setScaleFor] = useState<Record<string, Scale>>({});
  const request = p.request;
  const onChanged = p.onChanged;
  const lastDone = useRef<Record<string, string>>({});

  const loadDatasets = useCallback(async () => {
    try {
      const r = await request<{ items: DatasetItem[] }>("/datasets");
      setDatasets(r.items);
      // A build just finished: the new source needs to appear in the list.
      let finished = false;
      for (const d of r.items) {
        const stamp = d.generated?.generatedAt ?? "";
        if (lastDone.current[d.key] !== undefined && lastDone.current[d.key] !== stamp) finished = true;
        lastDone.current[d.key] = stamp;
      }
      if (finished) onChanged();
    } catch {
      /* the list is optional */
    }
  }, [request, onChanged]);

  useEffect(() => {
    void loadDatasets();
  }, [loadDatasets]);

  const building = datasets.some((d) => d.job?.status === "running");
  useEffect(() => {
    if (!building) return;
    const t = setInterval(() => void loadDatasets(), 1500);
    return () => clearInterval(t);
  }, [building, loadDatasets]);

  const generate = async (d: DatasetItem) => {
    const scale = scaleFor[d.key] ?? d.generated?.scale ?? "small";
    const rows = d.scales.find((x) => x.scale === scale)?.rows ?? 0;
    if (d.generated && !window.confirm(`Regenerate ${d.name} at ${SCALE_LABEL[scale]} (${compact(rows)} ${d.unit})? The current copy keeps serving queries until the new one is ready.`)) return;
    try {
      await request(`/datasets/${d.key}/generate`, { body: { scale, activate: true } });
      p.onToast("info", `Generating ${d.name}: ${compact(rows)} ${d.unit}`);
      await loadDatasets();
    } catch (err) {
      p.onToast("bad", err instanceof Error ? err.message : String(err));
    }
  };

  const deleteDataset = async (d: DatasetItem) => {
    if (!window.confirm(`Delete the generated ${d.name} database? You can generate it again later.`)) return;
    try {
      await request(`/datasets/${d.key}`, { method: "DELETE" });
      p.onToast("ok", `Deleted ${d.name}`);
      await loadDatasets();
      p.onChanged();
    } catch (err) {
      p.onToast("bad", err instanceof Error ? err.message : String(err));
    }
  };

  const reconnect = async (s: SourceItem) => {
    setBusy(`re:${s.id}`);
    try {
      const r = await request<{ ms: number }>(`/data-sources/${s.id}/reconnect`, { body: {} });
      p.onToast("ok", `Reconnected to ${s.name} in ${r.ms} ms`);
      p.onChanged();
    } catch (err) {
      p.onToast("bad", err instanceof Error ? err.message : String(err));
      p.onChanged();
    } finally {
      setBusy(null);
    }
  };

  const makeDefault = async (s: SourceItem) => {
    try {
      await request(`/data-sources/${s.id}/activate`, { body: { makeDefault: true } });
      p.onToast("ok", `${s.name} is now the default for everyone`);
      p.onChanged();
    } catch (err) {
      p.onToast("bad", err instanceof Error ? err.message : String(err));
    }
  };

  const startEdit = (s: SourceItem) => {
    setEditing(s);
    setKind(s.kind as Kind);
    setName(s.name);
    const f: Record<string, string> = {};
    for (const [k, v] of Object.entries(s.config)) if (typeof v === "string" || typeof v === "number") f[k] = String(v);
    setForm(f);
    setSsl(!!s.config.ssl);
    setTest(null);
  };

  const cancelEdit = () => {
    setEditing(null);
    setForm({});
    setName("");
    setTest(null);
  };

  const config = () => {
    const out: Record<string, unknown> = {};
    for (const f of FIELDS[kind]) {
      const v = (form[f.key] ?? "").trim();
      if (!v) continue;
      out[f.key] = f.type === "number" ? Number(v) : v;
    }
    if ((kind === "postgres" || kind === "mysql") && ssl) out.ssl = true;
    return out;
  };

  const runTest = async () => {
    setBusy("test");
    setTest(null);
    try {
      const r = await p.request<{ ok: boolean; tables?: number; ms?: number; error?: string }>("/data-sources/test", { body: { kind, config: config(), id: editing?.id } });
      setTest(r.ok ? { ok: true, text: `Connected in ${r.ms ?? "?"} ms · ${r.tables} tables visible` } : { ok: false, text: r.error ?? "Connection failed" });
    } catch (err) {
      setTest({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    setTest(null);
    try {
      if (editing) {
        await p.request(`/data-sources/${editing.id}`, { method: "PATCH", body: { name: name || editing.name, config: config() } });
        p.onToast("ok", `Saved ${name || editing.name}`);
        setEditing(null);
      } else {
        await p.request("/data-sources", { body: { name: name || KIND_LABEL[kind], kind, config: config(), activate: true } });
        p.onToast("ok", `Connected to ${name || KIND_LABEL[kind]}`);
      }
      setForm({});
      setName("");
      p.onChanged();
    } catch (err) {
      setTest({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (s: SourceItem) => {
    if (!window.confirm(`Remove “${s.name}”? Its saved connection settings will be deleted.`)) return;
    try {
      await p.request(`/data-sources/${s.id}`, { method: "DELETE" });
      p.onToast("ok", `Removed ${s.name}`);
      p.onChanged();
    } catch (err) {
      p.onToast("bad", err instanceof Error ? err.message : String(err));
    }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const file of Array.from(files)) {
      setBusy(`upload:${file.name}`);
      try {
        const content = await file.text();
        const r = await p.request<{ table: string; rows: number; columns: { name: string; type: string }[] }>(
          "/data-sources/files/upload",
          { body: { filename: file.name, content, activate: true } }
        );
        setUploaded((u) => [r, ...u.filter((x) => x.table !== r.table)]);
        p.onUploaded(r.table);
        p.onToast("ok", `Loaded ${file.name} as “${r.table}” (${formatNumber(r.rows)} rows)`);
      } catch (err) {
        p.onToast("bad", `${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    setBusy(null);
    p.onChanged();
  };

  const st = p.status?.source;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Sources</h1>
          <p>Connect any database, generate an enterprise-scale dataset, or upload a file. Switching sources re-derives the model, overview and cube{p.accountsOn ? " for you; others keep their own choice" : ""}.</p>
        </div>
      </div>

      <div className="sources-layout">
        <div style={{ display: "grid", gap: 16 }}>
          <section className="card">
            <div className="card-header">
              <div>
                <h2>Connections</h2>
                <p className="card-sub">One source is active at a time. Every query is read-only.</p>
              </div>
            </div>
            <div>
              {p.sources.map((s) => {
                const active = s.id === p.activeSourceId;
                return (
                  <div key={s.id} className={active ? "source-row active" : "source-row"}>
                    <span className={s.status === "error" ? "dot bad" : active ? "dot ok" : "dot"} />
                    <div style={{ minWidth: 0 }}>
                      <div className="source-name">
                        {s.name}
                        {s.isDefault ? <span className="pill" style={{ marginLeft: 8 }}>default</span> : null}
                        {s.dataset ? <span className="pill accent" style={{ marginLeft: 8 }}>generated</span> : null}
                      </div>
                      <div className="source-meta">
                        {s.kindLabel} · {describe(s)}
                      </div>
                      {s.error ? <div className="source-error">{s.error}</div> : null}
                    </div>
                    <div className="button-row">
                      {!active ? (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy === s.id}
                          onClick={async () => {
                            setBusy(s.id);
                            await p.onActivate(s.id);
                            setBusy(null);
                          }}
                        >
                          {busy === s.id ? <span className="spinner" /> : null}
                          {s.requiresAuth ? "Sign in & use" : "Use"}
                        </button>
                      ) : null}
                      {p.canManage && !["demo", "files"].includes(s.kind) ? (
                        <button type="button" className="btn" disabled={busy === `re:${s.id}`} onClick={() => void reconnect(s)} title="Drop the pooled connection and reconnect">
                          {busy === `re:${s.id}` ? <span className="spinner" /> : null} Reconnect
                        </button>
                      ) : null}
                      {p.canManage && p.accountsOn && !s.isDefault ? (
                        <button type="button" className="btn" onClick={() => void makeDefault(s)} title="New and signed-out visitors start here">
                          Make default
                        </button>
                      ) : null}
                      {p.canManage && !s.builtin ? (
                        <>
                          <button type="button" className="btn" onClick={() => startEdit(s)}>
                            Edit
                          </button>
                          <button type="button" className="btn" onClick={() => void remove(s)} aria-label={`Remove ${s.name}`}>
                            Remove
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
            {st ? (
              <p className="status-meta">
                Active: <b>{st.name}</b> · {st.tables.length} tables · {formatNumber(st.totalRows)} rows
                {st.error ? ` · ${st.error}` : ""}
              </p>
            ) : null}
          </section>

          <section className="card">
            <div className="card-header">
              <div>
                <h2>Enterprise datasets</h2>
                <p className="card-sub">
                  Generate a realistic warehouse in seconds, up to tens of millions of rows. Each one is a relational star or snowflake schema; Trace models it automatically.
                </p>
              </div>
            </div>
            <div className="dataset-list">
              {datasets.map((d) => {
                const scale = scaleFor[d.key] ?? d.generated?.scale ?? "small";
                const job = d.job?.status === "running" ? d.job : null;
                const failed = d.job?.status === "failed" ? d.job : null;
                const active = d.sourceId === p.activeSourceId;
                return (
                  <div key={d.key} className="dataset">
                    <div className="dataset-head">
                      <div style={{ minWidth: 0 }}>
                        <div className="source-name">
                          {d.name} <span className="pill">{d.domain}</span>
                        </div>
                        <div className="source-meta">{d.description}</div>
                      </div>
                      {d.generated ? (
                        <div className="dataset-stats">
                          <b>{compact(d.generated.totalRows)}</b> rows · {d.generated.tables.length} tables · {bytesLabel(d.generated.bytes)}
                        </div>
                      ) : null}
                    </div>
                    {job ? (
                      <div className="progress" role="progressbar" aria-valuenow={Math.round(job.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                        <div className="progress-bar" style={{ width: `${Math.max(3, job.progress * 100)}%` }} />
                        <span>
                          {Math.round(job.progress * 100)}% · {job.step}
                        </span>
                      </div>
                    ) : (
                      <div className="dataset-actions">
                        {p.canManage ? (
                          <>
                            <div className="seg" role="group" aria-label={`Size of ${d.name}`}>
                              {d.scales.map((x) => (
                                <button key={x.scale} type="button" className={scale === x.scale ? "on" : ""} onClick={() => setScaleFor((m) => ({ ...m, [d.key]: x.scale }))} title={`${x.rows.toLocaleString("en-US")} ${d.unit}`}>
                                  {SCALE_LABEL[x.scale]} · {compact(x.rows)}
                                </button>
                              ))}
                            </div>
                            <button type="button" className="button ghost" disabled={building} onClick={() => void generate(d)}>
                              {d.generated ? "Regenerate" : "Generate"}
                            </button>
                          </>
                        ) : null}
                        {d.generated && !active ? (
                          <button
                            type="button"
                            className="button"
                            onClick={async () => {
                              setBusy(d.sourceId);
                              await p.onActivate(d.sourceId);
                              setBusy(null);
                            }}
                          >
                            Use
                          </button>
                        ) : null}
                        {active ? <span className="pill ok">in use</span> : null}
                        {d.generated && p.canManage ? (
                          <button type="button" className="btn" onClick={() => void deleteDataset(d)}>
                            Delete
                          </button>
                        ) : null}
                      </div>
                    )}
                    {failed ? <p className="test-result bad">Generation failed: {failed.error}</p> : null}
                    {d.generated && !job ? (
                      <p className="muted small">
                        {SCALE_LABEL[d.generated.scale]} build, generated in {(d.generated.durationMs / 1000).toFixed(1)} s ·{" "}
                        {d.generated.tables.slice().sort((a, b) => b.rows - a.rows).slice(0, 3).map((t) => `${t.name} ${compact(t.rows)}`).join(" · ")}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>

          {p.canManage ? (
          <section className="card">
            <div className="card-header">
              <div>
                <h2>Upload data</h2>
                <p className="card-sub">CSV or JSON. Column types are inferred; each file becomes a table you can join and explore.</p>
              </div>
            </div>
            <label
              className={over ? "dropzone over" : "dropzone"}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                void upload(e.dataTransfer.files);
              }}
            >
              <input ref={fileRef} type="file" accept=".csv,.json,.tsv,.txt" multiple onChange={(e) => void upload(e.target.files)} />
              {busy?.startsWith("upload:") ? (
                <>
                  <span className="spinner" /> Loading {busy.slice(7)}…
                </>
              ) : (
                <>
                  <span className="status-title">Drop files here</span>
                  <span className="muted small">or click to choose · up to 500k rows per file</span>
                </>
              )}
            </label>
            {uploaded.length ? (
              <ul className="model-list" style={{ marginTop: 12 }}>
                {uploaded.map((u) => (
                  <li key={u.table}>
                    <span>
                      <b className="mono">{u.table}</b> · {formatNumber(u.rows)} rows
                    </span>
                    <code>{u.columns.map((c) => `${c.name} ${c.type}`).join(", ")}</code>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
          ) : null}
        </div>

        <div style={{ display: "grid", gap: 16 }}>
          {p.canManage ? (
          <section className="card">
            <div className="card-header">
              <div>
                <h2>{editing ? `Edit ${editing.name}` : "Add a connection"}</h2>
                <p className="card-sub">
                  {editing ? "Leave the password blank to keep the saved one." : "Credentials stay on the API server and are never sent back in full."}
                </p>
              </div>
            </div>
            <div className="form-grid">
              <label>
                Engine
                <select
                  value={kind}
                  disabled={!!editing}
                  onChange={(e) => {
                    setKind(e.target.value as Kind);
                    setForm({});
                    setTest(null);
                  }}
                >
                  {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Name
                <input value={name} placeholder={KIND_LABEL[kind]} onChange={(e) => setName(e.target.value)} />
              </label>
              {FIELDS[kind].map((f) => (
                <label key={f.key} className={f.wide ? "wide" : undefined}>
                  {f.label}
                  <input
                    type={f.type === "password" ? "password" : "text"}
                    inputMode={f.type === "number" ? "numeric" : undefined}
                    value={form[f.key] ?? ""}
                    placeholder={f.placeholder}
                    autoComplete="off"
                    onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                  />
                </label>
              ))}
              {kind === "postgres" || kind === "mysql" ? (
                <label className="wide" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input type="checkbox" checked={ssl} onChange={(e) => setSsl(e.target.checked)} /> Use SSL
                </label>
              ) : null}
            </div>
            {test ? <p className={test.ok ? "test-result ok" : "test-result bad"} style={{ marginTop: 12 }}>{test.text}</p> : null}
            <div className="button-row" style={{ marginTop: 12 }}>
              {editing ? (
                <button type="button" className="button subtle" onClick={cancelEdit}>
                  Cancel
                </button>
              ) : null}
              <button type="button" className="button ghost" onClick={() => void runTest()} disabled={!!busy}>
                {busy === "test" ? <span className="spinner" /> : null} Test connection
              </button>
              <button type="button" className="button" onClick={() => void save()} disabled={!!busy}>
                {busy === "save" ? <span className="spinner" /> : null} {editing ? "Save changes" : "Save and use"}
              </button>
            </div>
          </section>
          ) : null}

          {!p.accountsOn ? (
          <section className="card">
            <div className="card-header">
              <div>
                <h2>Access</h2>
                <p className="card-sub">Your role drives OPA policy and PII masking.</p>
              </div>
            </div>
            <div className="access-grid">
              <label>
                API key
                <input type="password" value={p.apiKey} onChange={(e) => p.onApiKeyChange(e.target.value)} placeholder="Empty for local dev" />
              </label>
              <label>
                Role
                <select value={p.role} onChange={(e) => p.onRoleChange(e.target.value)}>
                  <option value="user">user · PII hidden</option>
                  <option value="admin">admin · full access</option>
                </select>
              </label>
            </div>
            <div className="button-row" style={{ marginTop: 12 }}>
              {p.authState.status === "authenticated" ? (
                <>
                  <span className="pill ok">Signed in via Keycloak</span>
                  <button type="button" className="button ghost" onClick={p.onLogout}>
                    Sign out
                  </button>
                </>
              ) : (
                <button type="button" className="button ghost" onClick={p.onLogin}>
                  Sign in with Keycloak
                </button>
              )}
            </div>
          </section>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default SourcesView;

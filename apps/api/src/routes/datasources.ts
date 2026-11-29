import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID } from "crypto";
import type { SourceKind } from "../lib/connectors/types.js";
import {
  KIND_LABELS,
  activateSource,
  activeSourceId,
  addSource,
  allSources,
  checkSource,
  connectorStats,
  createConnector,
  datasetSourceId,
  defaultSourceId,
  getSource,
  redact,
  removeSource,
  resetConnector,
  sourceError,
  sourceStatus,
  testConnector,
  updateSource,
  withStoredSecrets
} from "../lib/sources.js";
import { invalidateModels } from "../lib/model-cache.js";
import { authMode, setUserSource } from "../lib/accounts.js";
import { currentScope } from "../lib/request-scope.js";
import { SCALES, catalogView, deleteDataset, getDef, startGeneration, type Scale } from "../lib/datasets/index.js";
import { loadTable, parseUpload, dropTable } from "../lib/uploads.js";
import { addAudit } from "../lib/store.js";
import { evaluatePolicy } from "../lib/policy.js";
import { verifyJwt } from "../lib/auth.js";

const EXTERNAL_KINDS: SourceKind[] = ["postgres", "mysql", "sqlite", "trino", "duckdb"];

/**
 * Admins manage sources. With accounts on, that is the admin role; in open
 * mode (TRACE_AUTH=off) anyone may unless AUTH_REQUIRED is set.
 */
const canManage = (role: string) =>
  role === "admin" ||
  process.env.ALLOW_USER_SOURCES === "true" ||
  (authMode() === "off" && process.env.AUTH_REQUIRED !== "true");

const forbid = (message: string) => ({ error: { code: "FORBIDDEN", message } });

function extractBearer(authHeader: string | undefined): string {
  return (authHeader ?? "").replace(/^Bearer\s+/i, "").trim();
}

const view = (s: ReturnType<typeof allSources>[number]) => ({
  id: s.id,
  name: s.name,
  type: s.kind,
  kind: s.kind,
  kindLabel: KIND_LABELS[s.kind],
  builtin: !!s.builtin,
  requiresAuth: !!s.requiresAuth,
  status: sourceStatus(s),
  error: sourceError(s.id) ?? null,
  config: redact(s.config),
  dataset: s.dataset ?? null,
  description: s.description ?? null,
  isDefault: s.id === defaultSourceId(),
  connection: connectorStats(s.id),
  createdAt: s.createdAt,
  updatedAt: s.updatedAt ?? null
});

const configSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    connectionString: { type: "string", maxLength: 2000 },
    host: { type: "string", maxLength: 255 },
    port: { type: "integer", minimum: 1, maximum: 65535 },
    database: { type: "string", maxLength: 255 },
    user: { type: "string", maxLength: 255 },
    password: { type: "string", maxLength: 1000 },
    schema: { type: "string", maxLength: 255 },
    ssl: { type: "boolean" },
    path: { type: "string", maxLength: 2000 },
    url: { type: "string", maxLength: 2000 },
    catalog: { type: "string", maxLength: 255 },
    threads: { type: "integer", minimum: 1, maximum: 256 }
  }
} as const;

export default async function datasourceRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get("/api/v1/data-sources", async (request) => ({
    activeSourceId: activeSourceId(),
    defaultSourceId: defaultSourceId(),
    canManage: canManage(request.trace.role),
    kinds: EXTERNAL_KINDS.map((k) => ({ kind: k, label: KIND_LABELS[k] })),
    items: allSources().map(view)
  }));

  fastify.post<{ Body: { kind: SourceKind; config: Record<string, unknown>; id?: string } }>(
    "/api/v1/data-sources/test",
    {
      schema: {
        body: {
          type: "object",
          required: ["kind", "config"],
          properties: { kind: { type: "string", enum: EXTERNAL_KINDS }, config: configSchema, id: { type: "string", maxLength: 80 } }
        }
      }
    },
    async (request, reply) => {
      if (!canManage(request.trace.role)) return reply.status(403).send(forbid("Only admins can test connections"));
      // Editing a saved source: blank secret fields reuse the stored ones.
      const connector = createConnector(request.body.kind, withStoredSecrets(request.body.id, request.body.config));
      try {
        return await testConnector(connector);
      } finally {
        await connector.close();
      }
    }
  );

  fastify.post<{ Body: { name: string; kind: SourceKind; config: Record<string, unknown>; requiresAuth?: boolean; activate?: boolean } }>(
    "/api/v1/data-sources",
    {
      schema: {
        body: {
          type: "object",
          required: ["name", "kind", "config"],
          properties: {
            name: { type: "string", maxLength: 120 },
            kind: { type: "string", enum: EXTERNAL_KINDS },
            config: configSchema,
            requiresAuth: { type: "boolean" },
            activate: { type: "boolean" }
          }
        }
      }
    },
    async (request, reply) => {
      const { role } = request.trace;
      if (!canManage(role)) {
        return reply.status(403).send({ error: { code: "FORBIDDEN", message: "Only admins can add data sources" } });
      }
      const probe = createConnector(request.body.kind, request.body.config);
      const test = await testConnector(probe);
      await probe.close();
      if (!test.ok) {
        return reply.status(400).send({ error: { code: "CONNECTION_FAILED", message: "Could not connect", details: test.error } });
      }
      const src = await addSource(request.body);
      addAudit({ id: randomUUID(), action: "source", dataSourceId: src.id, timestamp: new Date().toISOString(), detail: `added ${src.name}` });
      if (request.body.activate) await selectSource(request, src.id);
      return { ...view(src), tables: test.tables };
    }
  );

  fastify.patch<{ Params: { id: string }; Body: { name?: string; config?: Record<string, unknown>; requiresAuth?: boolean } }>(
    "/api/v1/data-sources/:id",
    {
      schema: {
        body: {
          type: "object",
          properties: { name: { type: "string", maxLength: 120 }, config: configSchema, requiresAuth: { type: "boolean" } }
        }
      }
    },
    async (request, reply) => {
      if (!canManage(request.trace.role)) return reply.status(403).send(forbid("Only admins can edit data sources"));
      const existing = getSource(request.params.id);
      if (!existing) return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Data source not found" } });
      if (request.body.config) {
        const probe = createConnector(existing.kind, withStoredSecrets(existing.id, request.body.config));
        const test = await testConnector(probe);
        await probe.close();
        if (!test.ok) {
          return reply.status(400).send({ error: { code: "CONNECTION_FAILED", message: "Could not connect with the new settings", details: test.error } });
        }
      }
      try {
        const src = await updateSource(request.params.id, request.body);
        invalidateModels(src.id);
        addAudit({ id: randomUUID(), action: "source", dataSourceId: src.id, timestamp: new Date().toISOString(), detail: `edited ${src.name}` });
        return view(src);
      } catch (err) {
        return reply.status(400).send({ error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) } });
      }
    }
  );

  /** Drop the pooled connection and reconnect, e.g. after a database restart. */
  fastify.post<{ Params: { id: string } }>("/api/v1/data-sources/:id/reconnect", async (request, reply) => {
    const src = getSource(request.params.id);
    if (!src) return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Data source not found" } });
    resetConnector(src.id);
    invalidateModels(src.id);
    const started = Date.now();
    try {
      await checkSource(src.id);
      return { ok: true, ms: Date.now() - started, source: view(src) };
    } catch (err) {
      return reply.status(502).send({
        error: { code: "CONNECTION_FAILED", message: `Could not reach ${src.name}`, details: err instanceof Error ? err.message : String(err) }
      });
    }
  });

  fastify.delete<{ Params: { id: string } }>("/api/v1/data-sources/:id", async (request, reply) => {
    if (!canManage(request.trace.role)) {
      return reply.status(403).send({ error: { code: "FORBIDDEN", message: "Only admins can remove data sources" } });
    }
    try {
      const name = getSource(request.params.id)?.name;
      await removeSource(request.params.id);
      invalidateModels(request.params.id);
      addAudit({ id: randomUUID(), action: "source", dataSourceId: request.params.id, timestamp: new Date().toISOString(), detail: `removed ${name}` });
      return { ok: true, activeSourceId: activeSourceId() };
    } catch (err) {
      return reply.status(400).send({ error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) } });
    }
  });

  fastify.post<{ Params: { id: string }; Body: { makeDefault?: boolean } | undefined }>(
    "/api/v1/data-sources/:id/activate",
    {
      schema: {
        params: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
        body: { type: ["object", "null"], properties: { makeDefault: { type: "boolean" } } }
      }
    },
    async (request, reply) => {
      const { id } = request.params;
      const { role } = request.trace;
      const source = getSource(id);
      if (!source) return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Data source not found" } });

      const allowed = await evaluatePolicy({ role, action: "activate_source" });
      if (!allowed) return reply.status(403).send({ error: { code: "FORBIDDEN", message: "Cannot activate this data source" } });

      if (source.requiresAuth) {
        const token = extractBearer(request.headers.authorization as string | undefined);
        const jwtOk = token ? await verifyJwt(token) : false;
        if (!jwtOk) {
          return reply.status(401).send({ error: { code: "AUTH_REQUIRED", message: "Sign in with Keycloak to connect to this data source" } });
        }
      }

      const makeDefault = !!request.body?.makeDefault;
      if (makeDefault && !canManage(role)) return reply.status(403).send(forbid("Only admins can change the default source"));
      try {
        await selectSource(request, id, makeDefault);
      } catch (err) {
        return reply.status(502).send({
          error: { code: "CONNECTION_FAILED", message: `Could not connect to ${source.name}`, details: err instanceof Error ? err.message : String(err) }
        });
      }
      addAudit({
        id: randomUUID(),
        action: "activate_source",
        dataSourceId: id,
        timestamp: new Date().toISOString(),
        detail: makeDefault ? `${source.name} (default for everyone)` : source.name
      });
      return { activeSourceId: id, defaultSourceId: defaultSourceId(), status: "connected" };
    }
  );

  // File uploads: CSV / JSON become tables in the "files" workspace.
  fastify.post<{ Body: { filename: string; content: string; table?: string; activate?: boolean } }>(
    "/api/v1/data-sources/files/upload",
    {
      bodyLimit: Number(process.env.UPLOAD_MAX_BYTES ?? 60 * 1024 * 1024),
      schema: {
        body: {
          type: "object",
          required: ["filename", "content"],
          properties: {
            filename: { type: "string", maxLength: 255 },
            content: { type: "string" },
            table: { type: "string", maxLength: 60 },
            activate: { type: "boolean" }
          }
        }
      }
    },
    async (request, reply) => {
      if (!canManage(request.trace.role)) return reply.status(403).send(forbid("Only admins can upload files"));
      try {
        const parsed = parseUpload(request.body.filename, request.body.content);
        const loaded = await loadTable(request.body.table || request.body.filename, parsed);
        invalidateModels("files");
        addAudit({ id: randomUUID(), action: "schema", dataSourceId: "files", timestamp: new Date().toISOString(), detail: `uploaded ${loaded.table} (${loaded.rows} rows)` });
        if (request.body.activate !== false) await selectSource(request, "files");
        return loaded;
      } catch (err) {
        return reply.status(400).send({ error: { code: "UPLOAD_FAILED", message: "Could not load the file", details: err instanceof Error ? err.message : String(err) } });
      }
    }
  );

  fastify.delete<{ Params: { table: string } }>("/api/v1/data-sources/files/tables/:table", async (request, reply) => {
    if (!canManage(request.trace.role)) return reply.status(403).send(forbid("Only admins can remove uploaded tables"));
    await dropTable(request.params.table);
    invalidateModels("files");
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Generated enterprise datasets
  // -------------------------------------------------------------------------

  fastify.get("/api/v1/datasets", async (request) => ({
    canManage: canManage(request.trace.role),
    scales: SCALES,
    items: catalogView().map((d) => ({ ...d, sourceId: datasetSourceId(d.key) }))
  }));

  fastify.post<{ Params: { key: string }; Body: { scale: Scale; activate?: boolean } }>(
    "/api/v1/datasets/:key/generate",
    {
      schema: {
        body: { type: "object", required: ["scale"], properties: { scale: { type: "string", enum: SCALES }, activate: { type: "boolean" } } }
      }
    },
    async (request, reply) => {
      if (!canManage(request.trace.role)) return reply.status(403).send(forbid("Only admins can generate datasets"));
      const def = getDef(request.params.key);
      if (!def) return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Unknown dataset" } });
      const scope = currentScope();
      const userId = scope?.userId;
      const sourceId = datasetSourceId(def.key);
      try {
        const job = startGeneration(def.key, request.body.scale, async () => {
          // The file was swapped in: drop pooled handles and cached models on the old copy.
          resetConnector(sourceId);
          invalidateModels(sourceId);
          addAudit({
            id: randomUUID(),
            action: "dataset",
            dataSourceId: sourceId,
            timestamp: new Date().toISOString(),
            detail: `generated ${def.name} (${request.body.scale}, ${def.scales[request.body.scale].toLocaleString("en-US")} ${def.unit})`,
            actor: scope?.actor
          });
          if (request.body.activate) {
            if (userId) await setUserSource(userId, sourceId);
            else if (authMode() === "off") await activateSource(sourceId);
          }
        });
        return reply.status(202).send({ job, sourceId });
      } catch (err) {
        return reply.status(409).send({ error: { code: "BUSY", message: err instanceof Error ? err.message : String(err) } });
      }
    }
  );

  fastify.delete<{ Params: { key: string } }>("/api/v1/datasets/:key", async (request, reply) => {
    if (!canManage(request.trace.role)) return reply.status(403).send(forbid("Only admins can delete datasets"));
    const def = getDef(request.params.key);
    if (!def) return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Unknown dataset" } });
    const sourceId = datasetSourceId(def.key);
    try {
      resetConnector(sourceId);
      await deleteDataset(def.key);
      invalidateModels(sourceId);
      addAudit({ id: randomUUID(), action: "dataset", dataSourceId: sourceId, timestamp: new Date().toISOString(), detail: `deleted ${def.name}` });
      return { ok: true, activeSourceId: activeSourceId() };
    } catch (err) {
      return reply.status(409).send({ error: { code: "BUSY", message: err instanceof Error ? err.message : String(err) } });
    }
  });
}

/**
 * Switch the caller to a source. Signed-in users switch only themselves (their
 * choice is saved with the account); in open mode, or with makeDefault, the
 * server-wide default changes.
 */
async function selectSource(request: FastifyRequest, id: string, makeDefault = false): Promise<void> {
  const userId = request.trace.user?.id;
  await checkSource(id);
  if (userId) {
    await setUserSource(userId, id);
    const scope = currentScope();
    if (scope) scope.sourceId = id;
  }
  if (!userId || makeDefault) await activateSource(id);
}

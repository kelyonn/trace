# Trace MVP Status

Maps PRD functional requirements (FR-1 through FR-10) to implementation. Last updated for `v0.1.0-mvp` completion pass.

| FR | Requirement | Status | Where |
|----|-------------|--------|-------|
| FR-1 | UI lists configured data sources with status | **Done** | `GET /api/v1/data-sources`; Sources view (add, test, activate, remove, upload) |
| FR-2 | Selecting a source triggers auth; on success schema loads | **Done** | `auth_required` sources require Keycloak JWT on activate; pending source resumed after PKCE (`useAuth`, `activateSource`) |
| FR-3 | Visual / semantic builder or raw SQL against active source | **Done** | `POST /api/v1/query`, semantic builder, visual builder |
| FR-4 | Results streamed to 3-D viewer (P95 ≤ 2s @ 50M rows) | **Done** for the benchmarked workload | SSE `POST /queries` + `GET /queries/:id/stream`, `?stream=true` on sync query; cube viewer live. On 60M sales lines with ten users slicing the same data, P95 is 0.2 s. Ten *different* cubes opened at the same moment still take up to 9.3 s (see below) |
| FR-5 | All data-fetch ops audited | **Done** | `lib/store.ts` audit log, `GET /api/v1/audit` |
| FR-6 | Central policy engine (OPA) | **Done** | `services/policy/policy.rego`, `OPA_ENABLED`, `evaluatePolicy` on query/schema/export/activate; `getMaskColumns` from OPA |
| FR-7 | Export respects same constraints as source | **Done** | Export gated on admin + query policy on SQL |
| FR-8 | macOS / Windows / Linux + Docker + WebGL | **Done** | Docker Compose, Three.js cube |
| FR-9 | Query history, replay, explain | **Done** | History panel, `POST /api/v1/explain` |
| FR-10 | 2-D fallback when 3-D cannot sustain FPS | **Done** | `CubeViewer` Vega-Lite heatmap when FPS &lt; 20 |

### Query latency at 60M rows

`npm -w apps/api run bench` generates the XL retail dataset (59.9M sales lines, 2.8 GB) and sends it the cube's queries for 60 seconds, the way the API does. Each user pauses for a second between clicks. On an Apple M5 with 16 GB, P95:

| Query | 1 user | 10 users |
|---|---|---|
| Cube, 3 dimensions | 0.87 s | 0.09 s |
| Slice, 2 dimensions and a filter | 0.86 s | under 1 ms |
| Monthly trend with a filter | 1.01 s | 1.02 s |
| Breakdown, 1 dimension | 0.18 s | 0.18 s |
| **All** | **0.87 s** | **0.18 s** |
| Ten different cubes at once, nothing cached | | 9.3 s |

Ten users do better than one because they share results: a scan is kept for 30 seconds (`CACHE_TTL_MS`), and over the minute the data was scanned six times in both runs.

- **One scan answers many clicks.** A query that only filters, sorts or limits is answered from a summary grouped by every dimension it names (`apps/api/src/lib/rollup.ts`). Changing the slice doesn't read the sales table again.
- **Scans take turns.** One scan uses every core. Ten at once took about 20 s each; in a queue the first finishes in under a second and the last in 9.3 s.

**Where 2 s is still missed:** several people opening different cubes at the same moment. Each needs its own scan of about 0.9 s, so roughly the third in the queue already waits longer than 2 s. Averages and distinct counts are cached but not summarised, so each new slice of those is a scan. Summaries apply to DuckDB sources only.

Without the summaries and the queue, and with no pause between clicks, ten users had a P95 of 10.5 s.

## Platform features (plan phases 1–8)

| Phase | Feature | Status |
|-------|---------|--------|
| 1 | Modular API, tests, CI, infra dedup | **Done** |
| 2 | Tracked docs, `.env.example`, READMEs | **Done** |
| 3 | `@trace/shared-types`, semantic model | **Done** |
| 4 | OPA policies + sidecar + API integration | **Done** |
| 5 | Keycloak realm, PKCE web, JWT + API key auth | **Done** |
| 6 | SSE streaming with single-use tickets for EventSource | **Done** |
| 7 | `CubeViewer`, `pivot.ts`, drill-through, Vega fallback | **Done** |
| 8 | WORKING/TESTING/pilot docs, `v0.1.0-mvp` tag | **Done** |

## Auth modes

| Mode | Env | Behavior |
|------|-----|----------|
| Local dev (default) | `AUTH_REQUIRED=false` | No credential required; optional `x-trace-role` + API key |
| API key | `AUTH_REQUIRED=true` | Bearer must match `API_KEY` |
| Keycloak | `KEYCLOAK_ENABLED=true` | Valid JWT sets role from `realm_access.roles`; API key still accepted when `AUTH_REQUIRED=true` |
| SSE | Single-use ticket | `POST /queries` needs a sign-in and returns a query id that opens the stream once, so no token goes in the URL |

## Data sources

Hot-swappable connectors: PostgreSQL, MySQL/MariaDB, SQLite, Trino, CSV/JSON uploads, plus the built-in retail demo and fleet SQLite sample. Each source gets an automatically inferred semantic model (`apps/api/src/lib/automodel.ts`) that drives the overview, the cube and the query builder.

## Out of scope (deferred)

- Snowflake / BigQuery / SQL Server connectors (reachable today through Trino catalogs)
- Vault secrets rotation
- Kubernetes manifests (`infra/k8s/README.md`)
- OpenTelemetry tracing

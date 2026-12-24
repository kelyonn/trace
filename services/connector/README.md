# Connectors

There is no separate connector service: the adapters run inside the API. The interface is `Connector` in [`apps/api/src/lib/connectors/types.ts`](../../apps/api/src/lib/connectors/types.ts), and each source implements it in `connectors.ts` next to it.

| Method | Does |
|---|---|
| `ping()` | tests the connection |
| `introspect()` | lists tables with columns, keys and row counts |
| `query(sql, maxRows)` | runs SQL, capped at `maxRows` rows |
| `explain(sql)` | returns the query plan |
| `close()` | releases the connection or pool |

Postgres, MySQL/MariaDB, SQLite, DuckDB, Trino and the embedded Postgres (demo and uploaded files) are implemented. Snowflake, BigQuery and SQL Server are reachable through Trino catalogs.

## Adding a connector

1. Add a `Dialect` in `dialects.ts` if the SQL differs.
2. Implement `Connector` in `connectors.ts`.
3. Add the kind to `SourceKind` and create it in `apps/api/src/lib/sources.ts`.
4. Add a test in `apps/api/src/__tests__/`.

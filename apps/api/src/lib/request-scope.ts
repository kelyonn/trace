/**
 * Per-request scope carried through async work with AsyncLocalStorage. It holds
 * who is asking and which data source they have selected, so library code
 * (`activeSourceId()`, `activeConnector()`, the model cache) resolves the
 * caller's own source without threading it through every function.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export type RequestScope = {
  userId?: string;
  /** For the audit log: an email, "api-key", a Keycloak subject or "anonymous". */
  actor?: string;
  /** The data source this request runs against; falls back to the server default. */
  sourceId?: string;
};

const storage = new AsyncLocalStorage<RequestScope>();

export const currentScope = (): RequestScope | undefined => storage.getStore();

export function runInScope<T>(scope: RequestScope, fn: () => T): T {
  return storage.run(scope, fn);
}

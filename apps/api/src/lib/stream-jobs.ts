import { randomUUID } from "crypto";
import { currentScope, type RequestScope } from "./request-scope.js";

export type StreamJob = {
  sql: string;
  role: string;
  maskColumns: string[];
  /** Who queued the job and against which source, captured from the authenticated POST. */
  scope?: RequestScope;
};

/**
 * Queued queries waiting for their stream. The id is the stream's credential:
 * a random UUID handed only to the authenticated caller that queued it, valid
 * once and for STREAM_TICKET_TTL_MS. EventSource cannot send headers, so this
 * replaces passing the bearer token in the stream URL, where it would end up
 * in proxy and server logs.
 */
export const pendingQueries = new Map<string, StreamJob>();

export const STREAM_TICKET_TTL_MS = 60_000;

export function enqueueStreamJob(job: StreamJob): string {
  const id = randomUUID();
  pendingQueries.set(id, { ...job, scope: job.scope ?? { ...currentScope() } });
  setTimeout(() => pendingQueries.delete(id), STREAM_TICKET_TTL_MS).unref?.();
  return id;
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authenticate, getRoleFromToken, isPublicPath, keycloakEnabled, verifyJwtPayload } from "./auth.js";
import { getMaskColumns } from "./policy.js";
import { authMode, isSessionToken, publicUser, resolveSession, type PublicUser } from "./accounts.js";
import { currentScope, runInScope } from "./request-scope.js";

export type TraceContext = {
  role: string;
  maskColumns: string[];
  /** The signed-in account, when TRACE_AUTH=accounts and a session token was sent. */
  user?: PublicUser;
  sessionId?: string;
  actor: string;
};

declare module "fastify" {
  interface FastifyRequest {
    trace: TraceContext;
  }
}

/** Routes reachable without signing in (they implement their own checks). */
const OPEN_AUTH_ROUTES = new Set(["/api/v1/auth/config", "/api/v1/auth/login", "/api/v1/auth/signup", "/api/v1/auth/setup"]);
/** Routes a user who must change their password may still call. */
const PASSWORD_CHANGE_ROUTES = new Set(["/api/v1/auth/me", "/api/v1/auth/password", "/api/v1/auth/logout", "/api/v1/auth/config"]);

const pathOf = (url: string) => url.split("?")[0] ?? url;

/**
 * A query's event stream. EventSource cannot send an Authorization header, so
 * the stream is authorised by its query id instead: a single-use, short-lived
 * ticket issued only to the authenticated caller (see lib/stream-jobs.ts).
 * Tokens are never accepted in the URL, where they would be logged.
 */
const STREAM_PATH = /^\/api\/v1\/queries\/[^/]+\/stream$/;

function bearer(request: FastifyRequest): string {
  const header = (request.headers.authorization as string | undefined) ?? "";
  return header.replace(/^Bearer\s+/i, "").trim();
}

const deny = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.status(status).send({ error: { code, message } });

/** Legacy open mode (TRACE_AUTH=off): optional API key / Keycloak, role from the x-trace-role header. */
export async function buildTraceContext(request: FastifyRequest): Promise<TraceContext> {
  const headers = request.headers as Record<string, unknown>;
  const token = bearer(request);
  const role = await getRoleFromToken(token ? `Bearer ${token}` : "", headers["x-trace-role"]);
  const maskColumns = await getMaskColumns(role);
  return { role, maskColumns, actor: "anonymous" };
}

/** Attach auth + trace context hooks to a Fastify instance (call on the same scope as routes). */
export function attachTraceHooks(fastify: FastifyInstance): void {
  // Fastify 5 types the default by the decorated property; it is set in the preHandler below.
  fastify.decorateRequest("trace", null as unknown as TraceContext);

  // Every request runs in its own async scope, so library code can resolve the caller's source.
  fastify.addHook("onRequest", (_request, _reply, done) => {
    runInScope({}, () => done());
  });

  fastify.addHook("preHandler", async (request: FastifyRequest, reply: FastifyReply) => {
    const path = pathOf(request.url);
    const scope = currentScope();

    if (STREAM_PATH.test(path)) {
      // The route checks the ticket and restores the caller's role and scope from it.
      request.trace = { role: "viewer", maskColumns: [], actor: "stream" };
      return;
    }

    if (authMode() === "off") {
      if (!isPublicPath(request.url)) {
        const auth = await authenticate((request.headers.authorization as string | undefined) ?? "");
        if (!auth.ok) return deny(reply, 401, "UNAUTHORIZED", auth.message ?? "Authentication required");
      }
      request.trace = await buildTraceContext(request);
      return;
    }

    // Accounts mode.
    const token = bearer(request);
    if (token && isSessionToken(token)) {
      const resolved = resolveSession(token);
      if (resolved) {
        const { user, session } = resolved;
        if (scope) {
          scope.userId = user.id;
          scope.actor = user.email;
          scope.sourceId = user.sourceId;
        }
        request.trace = {
          role: user.role,
          maskColumns: await getMaskColumns(user.role),
          user: publicUser(user),
          sessionId: session.id,
          actor: user.email
        };
        if (user.mustChangePassword && !PASSWORD_CHANGE_ROUTES.has(path) && !OPEN_AUTH_ROUTES.has(path)) {
          return deny(reply, 403, "PASSWORD_CHANGE_REQUIRED", "Set a new password to continue");
        }
        return;
      }
    }

    const apiKey = process.env.API_KEY ?? "";
    if (token && apiKey && token === apiKey) {
      // A service credential: full access, audited as "api-key".
      if (scope) scope.actor = "api-key";
      request.trace = { role: "admin", maskColumns: [], actor: "api-key" };
      return;
    }

    if (token && keycloakEnabled) {
      const payload = await verifyJwtPayload(token);
      if (payload) {
        const roles = ((payload as Record<string, unknown>).realm_access as { roles?: string[] } | undefined)?.roles ?? [];
        const role = roles.includes("admin") ? "admin" : roles.includes("analyst") ? "analyst" : "viewer";
        const actor = String((payload as Record<string, unknown>).email ?? payload.sub ?? "keycloak");
        if (scope) scope.actor = actor;
        request.trace = { role, maskColumns: await getMaskColumns(role), actor };
        return;
      }
    }

    request.trace = { role: "viewer", maskColumns: await getMaskColumns("viewer"), actor: "anonymous" };
    if (isPublicPath(request.url) || OPEN_AUTH_ROUTES.has(path)) return;
    return deny(reply, 401, token ? "SESSION_EXPIRED" : "UNAUTHORIZED", token ? "Your session has expired. Sign in again." : "Sign in to continue");
  });
}

export default async function traceContextPlugin(fastify: FastifyInstance): Promise<void> {
  attachTraceHooks(fastify);
}

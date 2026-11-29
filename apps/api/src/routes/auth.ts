import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "crypto";
import {
  AuthError,
  ROLES,
  authMode,
  changePassword,
  createSession,
  createUser,
  deleteUser,
  getSettings,
  getUser,
  hasUsers,
  listSessions,
  listUsers,
  resetPassword,
  revokeSession,
  revokeUserSessions,
  setupRequired,
  signIn,
  updateSettings,
  updateUser,
  type Role
} from "../lib/accounts.js";
import { keycloakEnabled } from "../lib/auth.js";
import { addAudit } from "../lib/store.js";

const audit = (detail: string, actor?: string) =>
  addAudit({ id: randomUUID(), action: "auth", dataSourceId: "-", timestamp: new Date().toISOString(), detail, actor });

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof AuthError) return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
  throw err;
}

const meta = (request: FastifyRequest) => ({ userAgent: request.headers["user-agent"], ip: request.ip });

const passwordField = { type: "string", minLength: 1, maxLength: 200 } as const;
const emailField = { type: "string", minLength: 3, maxLength: 254 } as const;
const nameField = { type: "string", maxLength: 120 } as const;

function requireAccounts(reply: FastifyReply): boolean {
  if (authMode() === "accounts") return true;
  void reply.status(404).send({ error: { code: "ACCOUNTS_DISABLED", message: "Accounts are turned off (TRACE_AUTH=off)" } });
  return false;
}

function requireAdmin(request: FastifyRequest, reply: FastifyReply): boolean {
  if (!requireAccounts(reply)) return false;
  if (request.trace.user?.role === "admin") return true;
  void reply.status(403).send({ error: { code: "FORBIDDEN", message: "Only admins can manage users" } });
  return false;
}

export default async function authRoutes(fastify: FastifyInstance): Promise<void> {
  /** What the sign-in screen should show. Public. */
  fastify.get("/api/v1/auth/config", async () => ({
    mode: authMode(),
    setupRequired: setupRequired(),
    allowSignup: authMode() === "accounts" && hasUsers() && getSettings().allowSignup,
    keycloak: keycloakEnabled,
    roles: ROLES
  }));

  /** First run: create the owner account. Only works while there are no users. */
  fastify.post<{ Body: { name: string; email: string; password: string } }>(
    "/api/v1/auth/setup",
    {
      schema: {
        body: { type: "object", required: ["email", "password"], properties: { name: nameField, email: emailField, password: passwordField } }
      }
    },
    async (request, reply) => {
      if (!requireAccounts(reply)) return;
      if (!setupRequired()) return reply.status(409).send({ error: { code: "ALREADY_SET_UP", message: "Trace already has an owner. Sign in instead." } });
      try {
        const { user } = await createUser({ ...request.body, role: "admin", mustChangePassword: false });
        const full = getUser(user.id)!;
        const { token } = await createSession(full, meta(request));
        audit(`created the owner account ${user.email}`, user.email);
        return { token, user };
      } catch (err) {
        return fail(reply, err);
      }
    }
  );

  fastify.post<{ Body: { name: string; email: string; password: string } }>(
    "/api/v1/auth/signup",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: { type: "object", required: ["email", "password"], properties: { name: nameField, email: emailField, password: passwordField } }
      }
    },
    async (request, reply) => {
      if (!requireAccounts(reply)) return;
      if (setupRequired()) return reply.status(409).send({ error: { code: "SETUP_REQUIRED", message: "Create the owner account first" } });
      if (!getSettings().allowSignup) {
        return reply.status(403).send({ error: { code: "SIGNUP_CLOSED", message: "Sign-up is closed. Ask an admin for an account." } });
      }
      try {
        const { user } = await createUser({ ...request.body, role: getSettings().defaultRole, mustChangePassword: false });
        const { token } = await createSession(getUser(user.id)!, meta(request));
        audit(`signed up as ${user.role}`, user.email);
        return { token, user };
      } catch (err) {
        return fail(reply, err);
      }
    }
  );

  fastify.post<{ Body: { email: string; password: string } }>(
    "/api/v1/auth/login",
    {
      schema: { body: { type: "object", required: ["email", "password"], properties: { email: emailField, password: passwordField } } }
    },
    async (request, reply) => {
      if (!requireAccounts(reply)) return;
      try {
        const user = await signIn(request.body.email, request.body.password, request.ip);
        const { token } = await createSession(user, meta(request));
        audit("signed in", user.email);
        const { passwordHash: _ignored, ...pub } = user;
        return { token, user: pub };
      } catch (err) {
        if (err instanceof AuthError && err.code !== "INVALID_CREDENTIALS") audit(`sign-in refused: ${err.code}`, String(request.body.email).toLowerCase());
        return fail(reply, err);
      }
    }
  );

  fastify.post("/api/v1/auth/logout", async (request) => {
    if (request.trace.sessionId) {
      await revokeSession(request.trace.sessionId);
      audit("signed out");
    }
    return { ok: true };
  });

  fastify.get("/api/v1/auth/me", async (request, reply) => {
    if (!requireAccounts(reply)) return;
    const user = request.trace.user;
    if (!user) return reply.status(401).send({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } });
    return {
      user,
      sessionId: request.trace.sessionId,
      sessions: listSessions(user.id)
    };
  });

  fastify.patch<{ Body: { name?: string } }>(
    "/api/v1/auth/me",
    { schema: { body: { type: "object", properties: { name: nameField } } } },
    async (request, reply) => {
      if (!requireAccounts(reply)) return;
      const user = request.trace.user;
      if (!user) return reply.status(401).send({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } });
      try {
        return { user: await updateUser(user.id, { name: request.body.name }, user.id) };
      } catch (err) {
        return fail(reply, err);
      }
    }
  );

  fastify.post<{ Body: { currentPassword: string; newPassword: string } }>(
    "/api/v1/auth/password",
    {
      schema: {
        body: { type: "object", required: ["currentPassword", "newPassword"], properties: { currentPassword: passwordField, newPassword: passwordField } }
      }
    },
    async (request, reply) => {
      if (!requireAccounts(reply)) return;
      const user = request.trace.user;
      if (!user) return reply.status(401).send({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } });
      try {
        await changePassword(user.id, request.body.currentPassword, request.body.newPassword, request.trace.sessionId);
        audit("changed their password");
        return { ok: true, user: { ...user, mustChangePassword: false } };
      } catch (err) {
        return fail(reply, err);
      }
    }
  );

  fastify.delete<{ Params: { id: string } }>("/api/v1/auth/sessions/:id", async (request, reply) => {
    const user = request.trace.user;
    if (!user) return reply.status(401).send({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } });
    const ok = await revokeSession(request.params.id, user.id);
    if (!ok) return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Session not found" } });
    audit("signed out a session");
    return { ok: true };
  });

  fastify.post("/api/v1/auth/sessions/revoke-others", async (request, reply) => {
    const user = request.trace.user;
    if (!user) return reply.status(401).send({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } });
    revokeUserSessions(user.id, request.trace.sessionId);
    audit("signed out all other sessions");
    return { ok: true, sessions: listSessions(user.id) };
  });

  // -------------------------------------------------------------------------
  // Admin: users and sign-in settings
  // -------------------------------------------------------------------------

  fastify.get("/api/v1/users", async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    return {
      items: listUsers().map((u) => ({ ...u, activeSessions: listSessions(u.id).length })),
      settings: getSettings()
    };
  });

  fastify.post<{ Body: { email: string; name?: string; role: Role; password?: string } }>(
    "/api/v1/users",
    {
      schema: {
        body: {
          type: "object",
          required: ["email", "role"],
          properties: { email: emailField, name: nameField, role: { type: "string", enum: ROLES }, password: passwordField }
        }
      }
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply)) return;
      try {
        const created = await createUser({
          email: request.body.email,
          name: request.body.name ?? "",
          role: request.body.role,
          password: request.body.password,
          // An admin-chosen password is still temporary: the user picks their own on first sign-in.
          mustChangePassword: true,
          createdBy: request.trace.user!.id
        });
        addAudit({ id: randomUUID(), action: "user", dataSourceId: "-", timestamp: new Date().toISOString(), detail: `added ${created.user.email} as ${created.user.role}` });
        return created;
      } catch (err) {
        return fail(reply, err);
      }
    }
  );

  fastify.patch<{ Params: { id: string }; Body: { name?: string; role?: Role; status?: "active" | "disabled" } }>(
    "/api/v1/users/:id",
    {
      schema: {
        body: {
          type: "object",
          properties: { name: nameField, role: { type: "string", enum: ROLES }, status: { type: "string", enum: ["active", "disabled"] } }
        }
      }
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply)) return;
      try {
        const user = await updateUser(request.params.id, request.body, request.trace.user!.id);
        const changes = Object.entries(request.body).map(([k, v]) => `${k} → ${v}`).join(", ");
        addAudit({ id: randomUUID(), action: "user", dataSourceId: "-", timestamp: new Date().toISOString(), detail: `updated ${user.email}: ${changes}` });
        return { user };
      } catch (err) {
        return fail(reply, err);
      }
    }
  );

  fastify.post<{ Params: { id: string } }>("/api/v1/users/:id/reset-password", async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    try {
      const tempPassword = await resetPassword(request.params.id);
      addAudit({ id: randomUUID(), action: "user", dataSourceId: "-", timestamp: new Date().toISOString(), detail: `reset the password of ${getUser(request.params.id)?.email}` });
      return { tempPassword };
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post<{ Params: { id: string } }>("/api/v1/users/:id/revoke-sessions", async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    if (!getUser(request.params.id)) return reply.status(404).send({ error: { code: "NOT_FOUND", message: "User not found" } });
    revokeUserSessions(request.params.id);
    addAudit({ id: randomUUID(), action: "user", dataSourceId: "-", timestamp: new Date().toISOString(), detail: `signed out ${getUser(request.params.id)?.email} everywhere` });
    return { ok: true };
  });

  fastify.delete<{ Params: { id: string } }>("/api/v1/users/:id", async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const email = getUser(request.params.id)?.email;
    try {
      await deleteUser(request.params.id, request.trace.user!.id);
      addAudit({ id: randomUUID(), action: "user", dataSourceId: "-", timestamp: new Date().toISOString(), detail: `deleted ${email}` });
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.patch<{ Body: { allowSignup?: boolean; defaultRole?: Role; sessionTtlHours?: number } }>(
    "/api/v1/auth/settings",
    {
      schema: {
        body: {
          type: "object",
          properties: {
            allowSignup: { type: "boolean" },
            defaultRole: { type: "string", enum: ROLES },
            sessionTtlHours: { type: "integer", minimum: 1, maximum: 720 }
          }
        }
      }
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply)) return;
      const settings = await updateSettings(request.body);
      addAudit({ id: randomUUID(), action: "user", dataSourceId: "-", timestamp: new Date().toISOString(), detail: `changed sign-in settings: ${JSON.stringify(request.body)}` });
      return { settings };
    }
  );
}

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

vi.mock("../lib/store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/store.js")>();
  return { ...actual, writeJson: vi.fn().mockResolvedValue(undefined) };
});

import cors from "@fastify/cors";
import { corsOptions } from "../lib/cors-options.js";
import { attachTraceHooks } from "../lib/request-context.js";
import authRoutes from "../routes/auth.js";
import governanceRoutes from "../routes/governance.js";
import queryRoutes from "../routes/query.js";
import { __resetAccounts } from "../lib/accounts.js";

let app: FastifyInstance;
const PW = "correct-horse-battery";

const post = (url: string, payload: unknown, token?: string) =>
  app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
const call = (method: "GET" | "PATCH" | "DELETE", url: string, token?: string, payload?: object) =>
  app.inject({ method, url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });

async function setupOwner() {
  const res = await post("/api/v1/auth/setup", { name: "Owner", email: "owner@acme.test", password: PW });
  return res.json() as { token: string; user: { id: string; role: string } };
}

beforeAll(async () => {
  process.env.TRACE_AUTH = "accounts";
  app = Fastify();
  await app.register(cors, corsOptions);
  await app.register(async (a) => {
    attachTraceHooks(a);
    await a.register(authRoutes);
    await a.register(governanceRoutes);
    await a.register(queryRoutes);
  });
});

afterAll(async () => {
  process.env.TRACE_AUTH = "off";
  await app.close();
});

beforeEach(() => __resetAccounts());

describe("CORS", () => {
  it.each(["PATCH", "PUT", "DELETE"])("allows %s in the browser preflight", async (method) => {
    const res = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/users/x",
      headers: { origin: "http://localhost:5173", "access-control-request-method": method, "access-control-request-headers": "authorization,content-type" }
    });
    expect(res.headers["access-control-allow-methods"]).toContain(method);
  });
});

describe("first run and sign-in", () => {
  it("asks for setup, creates the owner as admin, then closes setup", async () => {
    expect((await call("GET", "/api/v1/auth/config")).json()).toMatchObject({ mode: "accounts", setupRequired: true });
    const owner = await setupOwner();
    expect(owner.user.role).toBe("admin");
    expect(owner.token).toMatch(/^trc_/);
    expect((await post("/api/v1/auth/setup", { email: "x@y.test", password: PW })).statusCode).toBe(409);
    expect((await call("GET", "/api/v1/auth/config")).json()).toMatchObject({ setupRequired: false });
  });

  it("rejects weak passwords", async () => {
    const res = await post("/api/v1/auth/setup", { email: "a@b.test", password: "short" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("WEAK_PASSWORD");
  });

  it("logs in, resolves /me, and logs out (token stops working)", async () => {
    await setupOwner();
    const login = await post("/api/v1/auth/login", { email: "OWNER@acme.test", password: PW });
    expect(login.statusCode).toBe(200);
    const { token } = login.json();
    expect(JSON.stringify(login.json())).not.toContain("passwordHash");
    expect((await call("GET", "/api/v1/auth/me", token)).json().user.email).toBe("owner@acme.test");
    await post("/api/v1/auth/logout", {}, token);
    expect((await call("GET", "/api/v1/auth/me", token)).statusCode).toBe(401);
  });

  it("does not reveal which emails exist, and locks after repeated failures", async () => {
    await setupOwner();
    const unknown = await post("/api/v1/auth/login", { email: "ghost@acme.test", password: "whatever-pass" });
    const wrong = await post("/api/v1/auth/login", { email: "owner@acme.test", password: "wrong-password-1" });
    expect(unknown.json().error.message).toBe(wrong.json().error.message);
    for (let i = 0; i < 4; i++) await post("/api/v1/auth/login", { email: "owner@acme.test", password: "wrong-password-1" });
    const locked = await post("/api/v1/auth/login", { email: "owner@acme.test", password: PW });
    expect(locked.statusCode).toBe(429);
  });

  it("requires a session for data routes", async () => {
    expect((await call("GET", "/api/v1/history")).statusCode).toBe(401);
    const { token } = await setupOwner();
    expect((await call("GET", "/api/v1/history", token)).statusCode).toBe(200);
  });
});

describe("user management and roles", () => {
  it("admins add users with a temporary password that must be changed", async () => {
    const owner = await setupOwner();
    const created = await post("/api/v1/users", { email: "ana@acme.test", name: "Ana", role: "viewer" }, owner.token);
    const { tempPassword, user } = created.json();
    expect(tempPassword).toBeTruthy();
    expect(user.mustChangePassword).toBe(true);

    const { token } = (await post("/api/v1/auth/login", { email: "ana@acme.test", password: tempPassword })).json();
    expect((await call("GET", "/api/v1/history", token)).json().error.code).toBe("PASSWORD_CHANGE_REQUIRED");
    const changed = await post("/api/v1/auth/password", { currentPassword: tempPassword, newPassword: "a-much-better-passphrase" }, token);
    expect(changed.statusCode).toBe(200);
    expect((await call("GET", "/api/v1/history", token)).statusCode).toBe(200);
  });

  it("keeps non-admins out of user management", async () => {
    const owner = await setupOwner();
    const { tempPassword } = (await post("/api/v1/users", { email: "v@acme.test", role: "viewer", password: "viewer-pass-123" }, owner.token)).json();
    expect(tempPassword).toBeUndefined();
    const { token } = (await post("/api/v1/auth/login", { email: "v@acme.test", password: "viewer-pass-123" })).json();
    await post("/api/v1/auth/password", { currentPassword: "viewer-pass-123", newPassword: "viewer-pass-456" }, token);
    expect((await call("GET", "/api/v1/users", token)).statusCode).toBe(403);
  });

  it("viewers cannot run raw SQL", async () => {
    const owner = await setupOwner();
    await post("/api/v1/users", { email: "v@acme.test", role: "viewer", password: "viewer-pass-123" }, owner.token);
    const { token } = (await post("/api/v1/auth/login", { email: "v@acme.test", password: "viewer-pass-123" })).json();
    await post("/api/v1/auth/password", { currentPassword: "viewer-pass-123", newPassword: "viewer-pass-456" }, token);
    const res = await post("/api/v1/query", { sql: "SELECT 1" }, token);
    expect(res.statusCode).toBe(403);
  });

  it("never lets the last active admin be demoted, disabled or deleted", async () => {
    const owner = await setupOwner();
    const id = owner.user.id;
    expect((await call("PATCH", `/api/v1/users/${id}`, owner.token, { role: "viewer" })).json().error.code).toBe("LAST_ADMIN");
    expect((await call("PATCH", `/api/v1/users/${id}`, owner.token, { status: "disabled" })).statusCode).toBe(409);
    expect((await call("DELETE", `/api/v1/users/${id}`, owner.token)).statusCode).toBe(409);
  });

  it("disabling a user signs them out immediately", async () => {
    const owner = await setupOwner();
    const { user } = (await post("/api/v1/users", { email: "b@acme.test", role: "analyst", password: "analyst-pass-1" }, owner.token)).json();
    const { token } = (await post("/api/v1/auth/login", { email: "b@acme.test", password: "analyst-pass-1" })).json();
    expect((await call("GET", "/api/v1/auth/me", token)).statusCode).toBe(200);
    await call("PATCH", `/api/v1/users/${user.id}`, owner.token, { status: "disabled" });
    expect((await call("GET", "/api/v1/auth/me", token)).statusCode).toBe(401);
    expect((await post("/api/v1/auth/login", { email: "b@acme.test", password: "analyst-pass-1" })).json().error.code).toBe("DISABLED");
  });

  it("sign-up is closed until an admin opens it, and uses the default role", async () => {
    const owner = await setupOwner();
    expect((await post("/api/v1/auth/signup", { email: "new@acme.test", password: PW })).statusCode).toBe(403);
    await call("PATCH", "/api/v1/auth/settings", owner.token, { allowSignup: true, defaultRole: "analyst" });
    const res = await post("/api/v1/auth/signup", { email: "new@acme.test", password: PW });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.role).toBe("analyst");
  });

  it("changing a password signs out other sessions", async () => {
    await setupOwner();
    const a = (await post("/api/v1/auth/login", { email: "owner@acme.test", password: PW })).json().token;
    const b = (await post("/api/v1/auth/login", { email: "owner@acme.test", password: PW })).json().token;
    await post("/api/v1/auth/password", { currentPassword: PW, newPassword: "another-long-passphrase" }, a);
    expect((await call("GET", "/api/v1/auth/me", a)).statusCode).toBe(200);
    expect((await call("GET", "/api/v1/auth/me", b)).statusCode).toBe(401);
  });
});

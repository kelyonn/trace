import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

vi.mock("../lib/store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/store.js")>();
  return { ...actual, writeJson: vi.fn().mockResolvedValue(undefined) };
});

import { attachTraceHooks } from "../lib/request-context.js";
import authRoutes from "../routes/auth.js";
import streamRoutes from "../routes/stream.js";
import { __resetAccounts } from "../lib/accounts.js";
import { pendingQueries } from "../lib/stream-jobs.js";

let app: FastifyInstance;

async function signIn(): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/setup",
    payload: { name: "Owner", email: "owner@acme.test", password: "correct-horse-battery" }
  });
  return (res.json() as { token: string }).token;
}

async function queue(token: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/queries",
    payload: { sql: "select 1 as x" },
    headers: { authorization: `Bearer ${token}` }
  });
  expect(res.statusCode).toBe(202);
  return (res.json() as { queryId: string }).queryId;
}

beforeAll(async () => {
  process.env.TRACE_AUTH = "accounts";
  app = Fastify();
  await app.register(async (a) => {
    attachTraceHooks(a);
    await a.register(authRoutes);
    await a.register(streamRoutes);
  });
});

afterAll(async () => {
  process.env.TRACE_AUTH = "off";
  await app.close();
});

beforeEach(() => {
  __resetAccounts();
  pendingQueries.clear();
});

describe("query stream tickets", () => {
  it("refuses to queue a query without signing in", async () => {
    const res = await app.inject({ method: "POST", url: "/api/v1/queries", payload: { sql: "select 1" } });
    expect(res.statusCode).toBe(401);
  });

  it("captures the caller's scope with the ticket", async () => {
    const id = await queue(await signIn());
    expect(pendingQueries.get(id)?.scope?.actor).toBe("owner@acme.test");
  });

  it("streams with the ticket alone, no token in the URL", async () => {
    const id = await queue(await signIn());
    const res = await app.inject({ method: "GET", url: `/api/v1/queries/${id}/stream` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
  }, 60_000); // the first query also starts the embedded Postgres

  it("is single-use", async () => {
    const id = await queue(await signIn());
    await app.inject({ method: "GET", url: `/api/v1/queries/${id}/stream` });
    const again = await app.inject({ method: "GET", url: `/api/v1/queries/${id}/stream` });
    expect(again.statusCode).toBe(404);
  });

  it("does not treat a session token in the URL as a ticket", async () => {
    const token = await signIn();
    const res = await app.inject({ method: "GET", url: `/api/v1/queries/not-a-ticket/stream?token=${token}` });
    expect(res.statusCode).toBe(404);
  });
});

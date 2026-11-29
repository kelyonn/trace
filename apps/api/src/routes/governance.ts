import type { FastifyInstance } from "fastify";
import { queryHistory, auditEvents } from "../lib/store.js";

/** Admins see everything; with accounts on, everyone else sees only their own entries. */
export default async function governanceRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get("/api/v1/history", async (request) => {
    const user = request.trace.user;
    return { items: !user || user.role === "admin" ? queryHistory : queryHistory.filter((h) => h.userId === user.id) };
  });

  fastify.get("/api/v1/audit", async (request) => {
    const user = request.trace.user;
    return { items: !user || user.role === "admin" ? auditEvents : auditEvents.filter((a) => a.actor === user.email) };
  });
}

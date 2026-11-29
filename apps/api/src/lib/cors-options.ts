import type { FastifyCorsOptions } from "@fastify/cors";

/**
 * The browser app runs on another origin in development, so every verb the API uses must be
 * allowed in the preflight. (The plugin's default is GET, HEAD and POST only, which silently
 * breaks every PATCH, PUT and DELETE call.) Auth is a bearer token, not a cookie.
 */
export const corsOptions: FastifyCorsOptions = {
  origin: true,
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type", "x-trace-role"]
};

import { describe, it, expect, vi, afterEach } from "vitest";
import { headersFor, makeRequester } from "../lib/api";

afterEach(() => vi.unstubAllGlobals());

describe("request headers", () => {
  it("drops Content-Type when there is no body (Fastify rejects an empty JSON body)", () => {
    expect(headersFor({ "Content-Type": "application/json", Authorization: "Bearer x" }, false)).toEqual({ Authorization: "Bearer x" });
    expect(headersFor({ "Content-Type": "application/json" }, true)).toEqual({ "Content-Type": "application/json" });
  });

  it("sends a DELETE without a content type, and a POST with one", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    const request = makeRequester(() => ({ "Content-Type": "application/json", Authorization: "Bearer t" }));
    await request("/data-sources/x", { method: "DELETE" });
    await request("/query", { body: { sql: "SELECT 1" } });
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer t" });
    expect(fetchMock.mock.calls[1][1].headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer t" });
  });

  it("reports a 401 to the session handler", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({ error: { code: "SESSION_EXPIRED", message: "expired" } }) }));
    const onAuthError = vi.fn();
    await expect(makeRequester(() => ({}), onAuthError)("/status")).rejects.toThrow("expired");
    expect(onAuthError).toHaveBeenCalledWith("SESSION_EXPIRED");
  });
});

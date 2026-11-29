import { useCallback, useEffect, useRef, useState } from "react";
import { apiBase } from "../config";
import { headersFor } from "../lib/api";

export type Role = "admin" | "analyst" | "viewer";

export type AccountUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: "active" | "disabled";
  mustChangePassword: boolean;
  createdAt: string;
  lastLoginAt?: string;
  sourceId?: string;
};

export type AuthConfig = {
  mode: "accounts" | "off";
  setupRequired: boolean;
  allowSignup: boolean;
  keycloak: boolean;
  roles: Role[];
};

export type SessionInfo = { id: string; createdAt: string; lastSeenAt: string; expiresAt: string; userAgent?: string; ip?: string };

const KEY = "trace_session";
const read = () => {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
};
const write = (v: string) => {
  try {
    if (v) localStorage.setItem(KEY, v);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the session lasts until reload */
  }
};

async function call<T>(path: string, token: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`${apiBase}${path}`, {
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: headersFor({ "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, init?.body !== undefined),
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(payload?.error?.message ?? `Request failed (${res.status})`) as Error & { code?: string; status: number };
    e.code = payload?.error?.code;
    e.status = res.status;
    throw e;
  }
  return payload as T;
}

export type SessionState =
  | { phase: "loading" }
  | { phase: "unreachable"; message: string }
  | { phase: "open" } // TRACE_AUTH=off: no sign-in
  | { phase: "signed-out"; config: AuthConfig; notice?: string }
  | { phase: "signed-in"; config: AuthConfig; user: AccountUser; sessionId: string; sessions: SessionInfo[] };

/** Sign-in state for the built-in accounts. The token lives in localStorage and is sent as a bearer. */
export function useSession() {
  const [state, setState] = useState<SessionState>({ phase: "loading" });
  const [token, setTokenState] = useState(read);
  const tokenRef = useRef(token);
  tokenRef.current = token;

  const setToken = useCallback((t: string) => {
    write(t);
    tokenRef.current = t;
    setTokenState(t);
  }, []);

  const bootstrap = useCallback(async () => {
    try {
      const config = await call<AuthConfig>("/auth/config", "");
      if (config.mode === "off") return setState({ phase: "open" });
      const t = tokenRef.current;
      if (!t) return setState({ phase: "signed-out", config });
      try {
        const me = await call<{ user: AccountUser; sessionId: string; sessions: SessionInfo[] }>("/auth/me", t);
        setState({ phase: "signed-in", config, ...me });
      } catch (err) {
        if ((err as { status?: number }).status === 401) {
          setToken("");
          setState({ phase: "signed-out", config, notice: "Your session has ended. Sign in again." });
        } else throw err;
      }
    } catch (err) {
      setState({ phase: "unreachable", message: err instanceof Error ? err.message : "Cannot reach the Trace API" });
    }
  }, [setToken]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const enter = useCallback(
    async (path: "/auth/login" | "/auth/setup" | "/auth/signup", body: Record<string, string>) => {
      const res = await call<{ token: string }>(path, "", { body });
      setToken(res.token);
      await bootstrap();
    },
    [bootstrap, setToken]
  );

  const logout = useCallback(async () => {
    try {
      await call("/auth/logout", tokenRef.current, { body: {} });
    } catch {
      /* the session may already be gone */
    }
    setToken("");
    await bootstrap();
  }, [bootstrap, setToken]);

  /** Called by the requester on any 401: the session expired or was revoked elsewhere. */
  const expired = useCallback(() => {
    if (!tokenRef.current) return;
    setToken("");
    void bootstrap().then(() => setState((s) => (s.phase === "signed-out" ? { ...s, notice: "Your session has ended. Sign in again." } : s)));
  }, [bootstrap, setToken]);

  const call2 = useCallback(<T,>(path: string, init?: { method?: string; body?: unknown }) => call<T>(path, tokenRef.current, init), []);

  return {
    state,
    token,
    login: (email: string, password: string) => enter("/auth/login", { email, password }),
    setup: (name: string, email: string, password: string) => enter("/auth/setup", { name, email, password }),
    signup: (name: string, email: string, password: string) => enter("/auth/signup", { name, email, password }),
    logout,
    expired,
    refresh: bootstrap,
    call: call2
  };
}

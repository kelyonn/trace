import { useCallback, useEffect, useState } from "react";
import type { AccountUser, AuthConfig, Role, SessionInfo } from "../hooks/useSession";

type Call = <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;

type Props = {
  call: Call;
  user: AccountUser;
  config: AuthConfig;
  sessionId: string;
  sessions: SessionInfo[];
  onRefresh: () => void;
  onToast: (kind: "ok" | "bad" | "info", text: string) => void;
  onSignOut: () => void;
};

type AdminUser = AccountUser & { activeSessions: number };
type Settings = { allowSignup: boolean; defaultRole: Role; sessionTtlHours: number };

const ROLE_HELP: Record<Role, string> = {
  admin: "Everything, plus sources, datasets and users",
  analyst: "Dashboards, cube, SQL workspace and exports",
  viewer: "Dashboards and cube only; no raw SQL"
};

const ago = (iso?: string) => {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

const device = (ua?: string) => {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Linux/.test(ua) ? "Linux" : "";
  return `${browser}${os ? ` on ${os}` : ""}`;
};

const AccountView = ({ call, user, config, sessionId, sessions, onRefresh, onToast, onSignOut }: Props) => {
  const isAdmin = user.role === "admin";
  const [name, setName] = useState(user.name);
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [pwError, setPwError] = useState<string | null>(null);

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [invite, setInvite] = useState({ email: "", name: "", role: "analyst" as Role });
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const r = await call<{ items: AdminUser[]; settings: Settings }>("/users");
      setUsers(r.items);
      setSettings(r.settings);
    } catch (err) {
      onToast("bad", err instanceof Error ? err.message : "Could not load users");
    }
  }, [call, isAdmin, onToast]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const guard = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      onToast("bad", err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const saveName = () =>
    guard("name", async () => {
      await call("/auth/me", { method: "PATCH", body: { name } });
      onToast("ok", "Profile saved");
      onRefresh();
    });

  const changePassword = (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    void guard("pw", async () => {
      try {
        await call("/auth/password", { body: { currentPassword: cur, newPassword: next } });
      } catch (err) {
        setPwError(err instanceof Error ? err.message : "Could not change the password");
        return;
      }
      setCur("");
      setNext("");
      onToast("ok", "Password changed. Other devices were signed out.");
      onRefresh();
    });
  };

  const addUser = (e: React.FormEvent) => {
    e.preventDefault();
    void guard("invite", async () => {
      const r = await call<{ user: AdminUser; tempPassword?: string }>("/users", { body: invite });
      setSecret(r.tempPassword ? { email: r.user.email, password: r.tempPassword } : null);
      setInvite({ email: "", name: "", role: invite.role });
      onToast("ok", `Added ${r.user.email}`);
      await loadUsers();
    });
  };

  const patch = (u: AdminUser, body: Partial<{ role: Role; status: "active" | "disabled" }>) =>
    guard(`u:${u.id}`, async () => {
      await call(`/users/${u.id}`, { method: "PATCH", body });
      await loadUsers();
    });

  const reset = (u: AdminUser) => {
    if (!window.confirm(`Reset the password for ${u.email}? They are signed out everywhere and must choose a new password.`)) return;
    void guard(`u:${u.id}`, async () => {
      const r = await call<{ tempPassword: string }>(`/users/${u.id}/reset-password`, { body: {} });
      setSecret({ email: u.email, password: r.tempPassword });
      await loadUsers();
    });
  };

  const remove = (u: AdminUser) => {
    if (!window.confirm(`Delete ${u.email}? This cannot be undone.`)) return;
    void guard(`u:${u.id}`, async () => {
      await call(`/users/${u.id}`, { method: "DELETE" });
      onToast("ok", `Deleted ${u.email}`);
      await loadUsers();
    });
  };

  const saveSettings = (s: Partial<Settings>) =>
    guard("settings", async () => {
      const r = await call<{ settings: Settings }>("/auth/settings", { method: "PATCH", body: s });
      setSettings(r.settings);
    });

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Account</h1>
          <p>
            Signed in as <b>{user.email}</b> · <span className={`pill ${user.role === "admin" ? "accent" : ""}`}>{user.role}</span>
          </p>
        </div>
        <button type="button" className="button ghost" onClick={onSignOut}>
          Sign out
        </button>
      </div>

      <div className="split">
        <section className="card">
          <div className="card-header">
            <div>
              <h2>Profile</h2>
              <p className="card-sub">{ROLE_HELP[user.role]}</p>
            </div>
          </div>
          <div className="form-grid">
            <label className="wide">
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="wide">
              Email
              <input value={user.email} disabled />
            </label>
          </div>
          <div className="button-row" style={{ marginTop: 12 }}>
            <button type="button" className="button" disabled={busy === "name" || !name.trim() || name === user.name} onClick={() => void saveName()}>
              Save
            </button>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <div>
              <h2>Password</h2>
              <p className="card-sub">At least 10 characters. Changing it signs out your other devices.</p>
            </div>
          </div>
          {user.mustChangePassword ? <p className="test-result bad">Choose a new password to continue.</p> : null}
          <form onSubmit={changePassword} className="form-grid">
            <label className="wide">
              Current password
              <input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required />
            </label>
            <label className="wide">
              New password
              <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required />
            </label>
            {pwError ? <p className="test-result bad wide" role="alert">{pwError}</p> : null}
            <div className="button-row wide">
              <button type="submit" className="button" disabled={busy === "pw" || !cur || next.length < 10}>
                {busy === "pw" ? <span className="spinner" /> : null} Change password
              </button>
            </div>
          </form>
        </section>
      </div>

      <section className="card" style={{ marginTop: 16 }}>
        <div className="card-header">
          <div>
            <h2>Your sessions</h2>
            <p className="card-sub">Places you are signed in. Sessions expire after a period of inactivity.</p>
          </div>
          {sessions.length > 1 ? (
            <button
              type="button"
              className="btn"
              onClick={() =>
                void guard("others", async () => {
                  await call("/auth/sessions/revoke-others", { body: {} });
                  onRefresh();
                })
              }
            >
              Sign out other devices
            </button>
          ) : null}
        </div>
        <table className="plain-table">
          <thead>
            <tr><th>Device</th><th>IP</th><th>Signed in</th><th>Last active</th><th /></tr>
          </thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id}>
                <td>{device(s.userAgent)} {s.id === sessionId ? <span className="pill ok">this device</span> : null}</td>
                <td className="mono">{s.ip ?? "—"}</td>
                <td>{ago(s.createdAt)}</td>
                <td>{ago(s.lastSeenAt)}</td>
                <td style={{ textAlign: "right" }}>
                  {s.id !== sessionId ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void guard(`s:${s.id}`, async () => {
                          await call(`/auth/sessions/${s.id}`, { method: "DELETE" });
                          onRefresh();
                        })
                      }
                    >
                      Sign out
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {isAdmin ? (
        <>
          <section className="card" style={{ marginTop: 16 }}>
            <div className="card-header">
              <div>
                <h2>Team</h2>
                <p className="card-sub">{users.length} {users.length === 1 ? "person" : "people"} can sign in to this Trace.</p>
              </div>
            </div>
            {secret ? (
              <div className="banner info" style={{ marginBottom: 12 }}>
                <div>
                  <p className="status-title">Temporary password for {secret.email}</p>
                  <p>
                    <code className="mono secret">{secret.password}</code>{" "}
                    <button type="button" className="link" onClick={() => void navigator.clipboard?.writeText(secret.password)}>Copy</button>
                  </p>
                  <p className="muted small">Shown once. They must choose their own password when they first sign in.</p>
                </div>
                <button type="button" className="link" onClick={() => setSecret(null)}>Dismiss</button>
              </div>
            ) : null}
            <table className="plain-table">
              <thead>
                <tr><th>Person</th><th>Role</th><th>Last sign-in</th><th>Sessions</th><th /></tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const me = u.id === user.id;
                  return (
                    <tr key={u.id} className={u.status === "disabled" ? "row-disabled" : undefined}>
                      <td>
                        <div className="source-name">{u.name} {me ? <span className="pill">you</span> : null} {u.status === "disabled" ? <span className="pill bad">disabled</span> : null} {u.mustChangePassword ? <span className="pill warn">invited</span> : null}</div>
                        <div className="source-meta">{u.email}</div>
                      </td>
                      <td>
                        <select value={u.role} disabled={busy === `u:${u.id}`} onChange={(e) => void patch(u, { role: e.target.value as Role })} aria-label={`Role for ${u.email}`}>
                          {config.roles.map((r) => <option key={r} value={r}>{r}</option>)}
                        </select>
                      </td>
                      <td>{ago(u.lastLoginAt)}</td>
                      <td>{u.activeSessions}</td>
                      <td>
                        <div className="button-row" style={{ justifyContent: "flex-end" }}>
                          <button type="button" className="btn" onClick={() => reset(u)}>Reset password</button>
                          {!me ? (
                            <>
                              <button type="button" className="btn" onClick={() => void patch(u, { status: u.status === "active" ? "disabled" : "active" })}>
                                {u.status === "active" ? "Disable" : "Enable"}
                              </button>
                              <button type="button" className="btn" onClick={() => remove(u)}>Delete</button>
                            </>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <form onSubmit={addUser} className="invite-row">
              <label>Email<input type="email" required value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} placeholder="teammate@company.com" /></label>
              <label>Name<input value={invite.name} onChange={(e) => setInvite({ ...invite, name: e.target.value })} placeholder="Optional" /></label>
              <label>Role
                <select value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value as Role })}>
                  {config.roles.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
              <button type="submit" className="button" disabled={busy === "invite"}>{busy === "invite" ? <span className="spinner" /> : null} Add person</button>
            </form>
            <p className="muted small" style={{ marginTop: 8 }}>{ROLE_HELP[invite.role]}.</p>
          </section>

          {settings ? (
            <section className="card" style={{ marginTop: 16 }}>
              <div className="card-header">
                <div>
                  <h2>Sign-in settings</h2>
                  <p className="card-sub">Who can get in, and for how long.</p>
                </div>
              </div>
              <div className="form-grid">
                <label className="wide" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input type="checkbox" checked={settings.allowSignup} onChange={(e) => void saveSettings({ allowSignup: e.target.checked })} />
                  Let people create their own account from the sign-in page
                </label>
                <label>
                  Role for self-service sign-ups
                  <select value={settings.defaultRole} onChange={(e) => void saveSettings({ defaultRole: e.target.value as Role })}>
                    {config.roles.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
                <label>
                  Sign out after inactivity (hours)
                  <input type="number" min={1} max={720} defaultValue={settings.sessionTtlHours} onBlur={(e) => void saveSettings({ sessionTtlHours: Number(e.target.value) })} />
                </label>
              </div>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
};

export default AccountView;

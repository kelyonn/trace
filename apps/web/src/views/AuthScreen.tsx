import { useState } from "react";
import type { AuthConfig } from "../hooks/useSession";

type Props = {
  config: AuthConfig;
  notice?: string;
  onLogin: (email: string, password: string) => Promise<void>;
  onSetup: (name: string, email: string, password: string) => Promise<void>;
  onSignup: (name: string, email: string, password: string) => Promise<void>;
};

const Mark = () => (
  <svg viewBox="4 6 56 52" aria-hidden width="30" height="28">
    <polygon points="32,9 52,20.5 32,32 12,20.5" fill="currentColor" />
    <polygon points="12,20.5 32,32 32,55 12,43.5" fill="currentColor" opacity="0.62" />
    <polygon points="32,32 52,20.5 52,43.5 32,55" fill="currentColor" opacity="0.34" />
    <path
      d="M14.8 40.05 L21.2 37.29 L26.4 43.96 L32 41.66 L39.6 34.53 L44.4 34.07 L49.2 24.41"
      fill="none"
      stroke="var(--select)"
      strokeWidth="4.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="49.2" cy="24.41" r="4.4" fill="var(--select)" />
  </svg>
);

/** Sign in, first-run owner setup, or self-service sign-up, depending on server config. */
const AuthScreen = ({ config, notice, onLogin, onSetup, onSignup }: Props) => {
  const first = config.setupRequired;
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const creating = first || mode === "signup";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (first) await onSetup(name, email, password);
      else if (mode === "signup") await onSignup(name, email, password);
      else await onLogin(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <Mark />
          <span>trace</span>
        </div>
        <h1>{first ? "Create the owner account" : mode === "signup" ? "Create your account" : "Sign in"}</h1>
        <p className="muted">
          {first
            ? "This is the first run. The account you create here is the admin: it adds data sources and invites everyone else."
            : mode === "signup"
              ? "Your account starts with read access to dashboards and the cube."
              : "Use the email and password your admin set up for you."}
        </p>
        {notice && !error ? <p className="test-result bad">{notice}</p> : null}
        <form onSubmit={(e) => void submit(e)} className="auth-form">
          {creating ? (
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="Ada Lovelace" />
            </label>
          ) : null}
          <label>
            Email
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoFocus placeholder="you@company.com" />
          </label>
          <label>
            Password
            <span className="pw-field">
              <input
                type={show ? "text" : "password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={creating ? "new-password" : "current-password"}
                placeholder={creating ? "At least 10 characters" : undefined}
              />
              <button type="button" className="link" onClick={() => setShow((s) => !s)}>
                {show ? "Hide" : "Show"}
              </button>
            </span>
          </label>
          {error ? <p className="test-result bad" role="alert">{error}</p> : null}
          <button type="submit" className="button" disabled={busy}>
            {busy ? <span className="spinner" /> : null}
            {first ? "Create account" : mode === "signup" ? "Sign up" : "Sign in"}
          </button>
        </form>
        {!first && config.allowSignup ? (
          <p className="muted small auth-switch">
            {mode === "login" ? "New here?" : "Already have an account?"}{" "}
            <button type="button" className="link" onClick={() => { setMode(mode === "login" ? "signup" : "login"); setError(null); }}>
              {mode === "login" ? "Create an account" : "Sign in"}
            </button>
          </p>
        ) : null}
      </div>
    </div>
  );
};

export default AuthScreen;

# Auth Setup

Trace supports three ways to sign in:

1. **Built-in accounts (default, `TRACE_AUTH=accounts`)** — email and password, roles `admin` / `analyst` / `viewer`, server-side sessions.
2. **Keycloak OAuth** — PKCE authorization code flow for the web app; JWT verification on the API.
3. **Open local mode (`TRACE_AUTH=off`)** — no sign-in; the UI offers a manual role switch. Used by the test suite.

An `API_KEY` sent as the Bearer token always works as an admin service credential (audited as `api-key`).

---

## Built-in accounts

The first visitor creates the owner account (an admin). From **Account** an admin adds people, changes roles, disables or deletes them, resets passwords and signs users out. New people get a temporary password and must set their own on first sign-in. Set `TRACE_ALLOW_SIGNUP=true`, or tick the box in **Sign-in settings**, to let people sign themselves up (as `viewer` by default).

- Passwords are stored as scrypt hashes; session tokens are random and only their SHA-256 is stored, in `data/sessions.json`.
- Five failed sign-ins lock an email for 15 minutes; changing a password signs out other devices.
- The last active admin cannot be demoted, disabled or deleted.
- Accounts live in `data/accounts.json` (mode 600). Override the directory with `TRACE_DATA_DIR`.
- Locked out? Stop the API, delete `data/accounts.json` and `data/sessions.json`, and the next visitor creates a new owner.

| Role | Dashboards and cube | SQL workspace | Export | Sources, datasets, users |
|---|:-:|:-:|:-:|:-:|
| `viewer` | yes | no | no | no |
| `analyst` | yes | yes | yes | no |
| `admin` | yes | yes | yes | yes |

Each user's selected data source is saved with their account; an admin can set the default for everyone.

---

## Open local mode (no auth)

Set `TRACE_AUTH=off`. Leave `AUTH_REQUIRED=false` (the default) to let anyone manage sources, or set it to `true` to require an API key or Keycloak token. The UI lets you set a manual role (`user` / `admin`) and API key for testing.

---

## Keycloak setup

### 1. Start Keycloak

```bash
docker compose up -d keycloak
```

The `trace` realm is auto-imported from `services/auth/realm-trace.json` on first boot.

### 2. Verify the realm imported

Open http://localhost:8081 and sign in as `admin / admin`. You should see the **trace** realm in the left sidebar.

### 3. Test users

| User | Password | Role |
|------|----------|------|
| `admin@trace.local` | `admin` | admin |
| `analyst@trace.local` | `analyst` | analyst |

### 4. Enable JWT verification on the API

Add to your `.env` (the web app's Keycloak sign-in button is in the open-mode **Access** panel, so also set `TRACE_AUTH=off`; the API itself accepts Keycloak JWTs in either mode):

```
AUTH_REQUIRED=true
KEYCLOAK_ENABLED=true
KEYCLOAK_URL=http://localhost:8081
KEYCLOAK_REALM=trace
```

The API accepts either a valid JWT (when `KEYCLOAK_ENABLED=true`) or the `API_KEY` as the Bearer token.

The API verifies Bearer JWTs using Keycloak's JWKS endpoint, with a 10-minute local cache. The `realm_access.roles` claim maps to the internal role: `admin` → full access, `analyst` → SQL and export, anything else → `viewer`.

### 5. Sign in from the web UI

Open http://localhost:5173. In the **Access** panel, click **Sign in with Keycloak**. This starts the PKCE flow against `http://localhost:8081/realms/trace`. After sign-in, the web app holds the access token in memory and attaches it to every API call.

### 6. Token refresh

The `useAuth` hook schedules an automatic refresh 30 seconds before the access token expires (default: 1 hour). No page reload needed.

---

## Extending auth

- **Add a social provider** — configure it in the Keycloak admin UI (`Identity Providers`), then export a new `realm-trace.json`.
- **Add a group-based policy** — add groups to the realm, assign roles, and update `services/policy/policy.rego`.
- **Production deployment** — set `KEYCLOAK_URL` to your production Keycloak instance and update the `trace-web` client's redirect URIs via the admin console.

/**
 * Built-in accounts: users with roles, scrypt password hashes and server-side
 * sessions. Session tokens are random and opaque; only their SHA-256 is
 * stored, so a leaked data directory does not leak live sessions.
 *
 * TRACE_AUTH=accounts (default) requires sign-in; the first visitor creates the
 * owner (admin) account. TRACE_AUTH=off keeps the old open, header-driven mode
 * for local development and tests.
 */
import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import { promisify } from "util";
import { dataDir } from "./store.js";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

export type Role = "admin" | "analyst" | "viewer";
export const ROLES: Role[] = ["admin", "analyst", "viewer"];

export type User = {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: "active" | "disabled";
  passwordHash: string;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  /** The data source this user last switched to. */
  sourceId?: string;
  createdBy?: string;
};

export type Session = {
  id: string;
  tokenHash: string;
  userId: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent?: string;
  ip?: string;
};

export type AuthSettings = {
  /** Anyone can create an account from the sign-in page. */
  allowSignup: boolean;
  /** Role given to self-service sign-ups. */
  defaultRole: Role;
  /** Idle session lifetime; every request extends it. */
  sessionTtlHours: number;
};

export type PublicUser = Omit<User, "passwordHash">;

export const authMode = (): "accounts" | "off" => (process.env.TRACE_AUTH === "off" ? "off" : "accounts");

const ABSOLUTE_SESSION_MS = 30 * 24 * 3600 * 1000;
const MIN_PASSWORD = 10;
const LOCK_AFTER = 5;
const LOCK_WINDOW_MS = 15 * 60 * 1000;

let users: User[] = [];
let sessions: Session[] = [];
let settings: AuthSettings = { allowSignup: false, defaultRole: "viewer", sessionTtlHours: 168 };
const failures = new Map<string, number[]>();

const accountsFile = () => path.join(dataDir, "accounts.json");
const sessionsFile = () => path.join(dataDir, "sessions.json");

export class AuthError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

async function writePrivate(file: string, payload: unknown): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
  await fs.rename(tmp, file);
}

let saveChain: Promise<void> = Promise.resolve();
const saveAccounts = () => (saveChain = saveChain.then(() => writePrivate(accountsFile(), { users, settings })).catch(() => undefined));

let sessionsDirty = false;
let sessionTimer: ReturnType<typeof setTimeout> | null = null;
/** Session writes are coalesced: lastSeen changes on every request. */
function saveSessions(now = false): Promise<void> {
  sessionsDirty = true;
  if (now) {
    if (sessionTimer) clearTimeout(sessionTimer);
    sessionTimer = null;
    sessionsDirty = false;
    return (saveChain = saveChain.then(() => writePrivate(sessionsFile(), sessions)).catch(() => undefined));
  }
  if (!sessionTimer) {
    sessionTimer = setTimeout(() => {
      sessionTimer = null;
      if (sessionsDirty) void saveSessions(true);
    }, 5000);
    sessionTimer.unref();
  }
  return Promise.resolve();
}

export async function initAccounts(): Promise<void> {
  try {
    const raw = JSON.parse(await fs.readFile(accountsFile(), "utf8")) as { users?: User[]; settings?: Partial<AuthSettings> };
    users = raw.users ?? [];
    settings = { ...settings, ...(raw.settings ?? {}) };
  } catch {
    users = [];
  }
  try {
    sessions = JSON.parse(await fs.readFile(sessionsFile(), "utf8")) as Session[];
  } catch {
    sessions = [];
  }
  pruneSessions();
  if (process.env.TRACE_ALLOW_SIGNUP) settings.allowSignup = process.env.TRACE_ALLOW_SIGNUP === "true";
}

/** Flush pending writes (tests, shutdown). */
export async function flushAccounts(): Promise<void> {
  if (sessionsDirty) await saveSessions(true);
  await saveChain;
}

/** Test helper. */
export function __resetAccounts(): void {
  users = [];
  sessions = [];
  settings = { allowSignup: false, defaultRole: "viewer", sessionTtlHours: 168 };
  failures.clear();
}

// ---------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------

const SCRYPT = { N: 16384, r: 8, p: 1, len: 64 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, SCRYPT.len, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await scrypt(password, Buffer.from(salt, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 64 * 1024 * 1024
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// A real hash to compare against when the email is unknown, so timing does not reveal which emails exist.
const dummyHash = hashPassword(randomBytes(12).toString("hex"));

export function checkPasswordPolicy(password: string, email?: string): void {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) {
    throw new AuthError(`Use at least ${MIN_PASSWORD} characters`, "WEAK_PASSWORD");
  }
  if (password.length > 200) throw new AuthError("Passwords can be at most 200 characters", "WEAK_PASSWORD");
  if (/^(.)\1+$/.test(password)) throw new AuthError("Use more than one repeated character", "WEAK_PASSWORD");
  if (email && password.toLowerCase().includes(email.split("@")[0].toLowerCase()) && email.split("@")[0].length >= 4) {
    throw new AuthError("The password should not contain your email name", "WEAK_PASSWORD");
  }
}

/** A readable temporary password, e.g. for admin-created accounts and resets. */
export function generateTempPassword(): string {
  const words = randomBytes(9).toString("base64url").replace(/[-_]/g, "x");
  return `${words.slice(0, 4)}-${words.slice(4, 8)}-${words.slice(8, 12)}`;
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

const normalizeEmail = (email: string) => String(email ?? "").trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const publicUser = ({ passwordHash: _ignored, ...u }: User): PublicUser => u;

export const hasUsers = () => users.length > 0;
export const setupRequired = () => authMode() === "accounts" && users.length === 0;
export const getSettings = (): AuthSettings => ({ ...settings });
export const listUsers = (): PublicUser[] => users.map(publicUser);
export const getUser = (id: string) => users.find((u) => u.id === id);
export const findUserByEmail = (email: string) => users.find((u) => u.email === normalizeEmail(email));

const activeAdmins = () => users.filter((u) => u.role === "admin" && u.status === "active");

export async function createUser(input: {
  email: string;
  name: string;
  role: Role;
  password?: string;
  mustChangePassword?: boolean;
  createdBy?: string;
}): Promise<{ user: PublicUser; tempPassword?: string }> {
  const email = normalizeEmail(input.email);
  if (!EMAIL_RE.test(email)) throw new AuthError("Enter a valid email address", "INVALID_EMAIL");
  if (findUserByEmail(email)) throw new AuthError("An account with this email already exists", "EMAIL_TAKEN", 409);
  if (!ROLES.includes(input.role)) throw new AuthError("Unknown role", "INVALID_ROLE");
  const name = String(input.name ?? "").trim().slice(0, 120) || email.split("@")[0];
  let tempPassword: string | undefined;
  let password = input.password;
  if (password) checkPasswordPolicy(password, email);
  else password = tempPassword = generateTempPassword();
  const now = new Date().toISOString();
  const user: User = {
    id: randomUUID(),
    email,
    name,
    role: input.role,
    status: "active",
    passwordHash: await hashPassword(password),
    mustChangePassword: input.mustChangePassword ?? !!tempPassword,
    createdAt: now,
    updatedAt: now,
    createdBy: input.createdBy
  };
  users.push(user);
  await saveAccounts();
  return { user: publicUser(user), tempPassword };
}

export async function updateUser(
  id: string,
  patch: { name?: string; role?: Role; status?: User["status"] },
  actorId?: string
): Promise<PublicUser> {
  const user = getUser(id);
  if (!user) throw new AuthError("User not found", "NOT_FOUND", 404);
  const losesAdmin =
    user.role === "admin" && user.status === "active" && ((patch.role && patch.role !== "admin") || patch.status === "disabled");
  if (losesAdmin && activeAdmins().length <= 1) {
    throw new AuthError("Trace needs at least one active admin. Promote someone else first.", "LAST_ADMIN", 409);
  }
  if (actorId === id && patch.status === "disabled") throw new AuthError("You cannot disable your own account", "SELF", 409);
  if (patch.role && !ROLES.includes(patch.role)) throw new AuthError("Unknown role", "INVALID_ROLE");
  if (patch.name !== undefined) user.name = String(patch.name).trim().slice(0, 120) || user.name;
  if (patch.role) user.role = patch.role;
  if (patch.status) user.status = patch.status;
  user.updatedAt = new Date().toISOString();
  if (user.status === "disabled") revokeUserSessions(user.id);
  await saveAccounts();
  return publicUser(user);
}

export async function deleteUser(id: string, actorId?: string): Promise<void> {
  const user = getUser(id);
  if (!user) throw new AuthError("User not found", "NOT_FOUND", 404);
  if (actorId === id) throw new AuthError("You cannot delete your own account", "SELF", 409);
  if (user.role === "admin" && user.status === "active" && activeAdmins().length <= 1) {
    throw new AuthError("Trace needs at least one active admin", "LAST_ADMIN", 409);
  }
  users = users.filter((u) => u.id !== id);
  revokeUserSessions(id);
  await saveAccounts();
}

export async function changePassword(userId: string, current: string, next: string, keepSessionId?: string): Promise<void> {
  const user = getUser(userId);
  if (!user) throw new AuthError("User not found", "NOT_FOUND", 404);
  if (!(await verifyPassword(String(current ?? ""), user.passwordHash))) {
    throw new AuthError("Your current password is incorrect", "BAD_PASSWORD", 403);
  }
  checkPasswordPolicy(next, user.email);
  if (await verifyPassword(next, user.passwordHash)) throw new AuthError("Choose a password you have not used here", "WEAK_PASSWORD");
  user.passwordHash = await hashPassword(next);
  user.mustChangePassword = false;
  user.updatedAt = new Date().toISOString();
  // Other devices are signed out after a password change.
  revokeUserSessions(user.id, keepSessionId);
  await saveAccounts();
}

export async function resetPassword(id: string): Promise<string> {
  const user = getUser(id);
  if (!user) throw new AuthError("User not found", "NOT_FOUND", 404);
  const temp = generateTempPassword();
  user.passwordHash = await hashPassword(temp);
  user.mustChangePassword = true;
  user.updatedAt = new Date().toISOString();
  revokeUserSessions(id);
  await saveAccounts();
  return temp;
}

export async function setUserSource(userId: string, sourceId: string): Promise<void> {
  const user = getUser(userId);
  if (!user) return;
  user.sourceId = sourceId;
  await saveAccounts();
}

export async function updateSettings(patch: Partial<AuthSettings>): Promise<AuthSettings> {
  if (patch.allowSignup !== undefined) settings.allowSignup = !!patch.allowSignup;
  if (patch.defaultRole && ROLES.includes(patch.defaultRole)) settings.defaultRole = patch.defaultRole;
  if (patch.sessionTtlHours !== undefined) {
    settings.sessionTtlHours = Math.min(24 * 30, Math.max(1, Math.round(Number(patch.sessionTtlHours) || 168)));
  }
  await saveAccounts();
  return getSettings();
}

// ---------------------------------------------------------------------------
// Sign-in, throttling and sessions
// ---------------------------------------------------------------------------

function recentFailures(key: string): number[] {
  const cutoff = Date.now() - LOCK_WINDOW_MS;
  const list = (failures.get(key) ?? []).filter((t) => t > cutoff);
  failures.set(key, list);
  return list;
}

/** Verify an email + password. Repeated failures lock the email and the client IP for 15 minutes. */
export async function signIn(email: string, password: string, ip = "unknown"): Promise<User> {
  const keys = [`email:${normalizeEmail(email)}`, `ip:${ip}`];
  if (recentFailures(keys[0]).length >= LOCK_AFTER || recentFailures(keys[1]).length >= LOCK_AFTER * 4) {
    throw new AuthError("Too many failed attempts. Try again in 15 minutes.", "LOCKED", 429);
  }
  const user = findUserByEmail(email);
  const ok = user ? await verifyPassword(String(password ?? ""), user.passwordHash) : (await verifyPassword(String(password ?? ""), await dummyHash), false);
  if (!user || !ok) {
    keys.forEach((k) => recentFailures(k).push(Date.now()));
    throw new AuthError("Incorrect email or password", "INVALID_CREDENTIALS", 401);
  }
  if (user.status !== "active") throw new AuthError("This account has been disabled. Ask an admin to re-enable it.", "DISABLED", 403);
  failures.delete(keys[0]);
  return user;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createSession(user: User, meta: { userAgent?: string; ip?: string } = {}): Promise<{ token: string; session: Session }> {
  const token = `trc_${randomBytes(32).toString("base64url")}`;
  const now = Date.now();
  const session: Session = {
    id: randomUUID(),
    tokenHash: hashToken(token),
    userId: user.id,
    createdAt: new Date(now).toISOString(),
    lastSeenAt: new Date(now).toISOString(),
    expiresAt: new Date(now + settings.sessionTtlHours * 3600 * 1000).toISOString(),
    userAgent: meta.userAgent?.slice(0, 300),
    ip: meta.ip
  };
  sessions.push(session);
  user.lastLoginAt = session.createdAt;
  await Promise.all([saveSessions(true), saveAccounts()]);
  return { token, session };
}

export const isSessionToken = (token: string) => token.startsWith("trc_");

/** Resolve a bearer token to its user and session, sliding the expiry forward. */
export function resolveSession(token: string): { user: User; session: Session } | null {
  if (!isSessionToken(token)) return null;
  const h = hashToken(token);
  const session = sessions.find((s) => s.tokenHash === h);
  if (!session) return null;
  const now = Date.now();
  if (Date.parse(session.expiresAt) < now || now - Date.parse(session.createdAt) > ABSOLUTE_SESSION_MS) {
    sessions = sessions.filter((s) => s !== session);
    void saveSessions();
    return null;
  }
  const user = getUser(session.userId);
  if (!user || user.status !== "active") return null;
  if (now - Date.parse(session.lastSeenAt) > 60_000) {
    session.lastSeenAt = new Date(now).toISOString();
    session.expiresAt = new Date(now + settings.sessionTtlHours * 3600 * 1000).toISOString();
    void saveSessions();
  }
  return { user, session };
}

export function listSessions(userId: string): Omit<Session, "tokenHash">[] {
  return sessions
    .filter((s) => s.userId === userId)
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
    .map(({ tokenHash: _ignored, ...s }) => s);
}

export async function revokeSession(id: string, userId?: string): Promise<boolean> {
  const before = sessions.length;
  sessions = sessions.filter((s) => !(s.id === id && (!userId || s.userId === userId)));
  if (sessions.length !== before) await saveSessions(true);
  return sessions.length !== before;
}

export function revokeUserSessions(userId: string, exceptId?: string): void {
  sessions = sessions.filter((s) => s.userId !== userId || s.id === exceptId);
  void saveSessions(true);
}

function pruneSessions(): void {
  const now = Date.now();
  sessions = sessions.filter((s) => Date.parse(s.expiresAt) > now && now - Date.parse(s.createdAt) < ABSOLUTE_SESSION_MS);
}

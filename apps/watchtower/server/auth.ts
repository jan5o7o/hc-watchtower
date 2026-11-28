// Session auth: one credential pair from the env file, exchanged for a signed
// cookie.
//
// Why not Basic everywhere: a browser that answers Basic sends the password on
// every request for the life of the tab, and the only way to end the session is
// to close it. Here the login form posts the same user/pass **once** and gets an
// httpOnly cookie carrying a JWT (HS256): the browser then holds a signed,
// expiring grant rather than the credential, and logging out is a cookie the
// server can take back.
//
// Basic is still accepted for non-browser callers — the deploy installers, the
// CDP probes and plain curl all pass it explicitly — because removing it would
// break every script in `deploy/`. What changed for browsers is the 401 we
// answer: it carries **no** `WWW-Authenticate`, so no native prompt appears and
// the app's own login screen is the only door. `AUTH_ALLOW_BASIC=0` closes the
// header path for a deployment that wants sessions only.
//
// The signing secret is `AUTH_SECRET` when set, otherwise a 32-byte key
// generated once and kept in `<data dir>/auth-secret` (mode 600) — so an
// existing deployment gains sessions with no new environment variable, and one
// instance's cookies mean nothing to another.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The cookie name. Not `session`: two apps on one host must not fight over it. */
export const SESSION_COOKIE = 'watchtower_session';

/** Claim set of a session token, and the only claims `verifyJwt` accepts. */
export interface Claims {
  /** The username this session belongs to — the `BASIC_AUTH_USER` value. */
  sub: string;
  /** Issued at, epoch seconds. */
  iat: number;
  /** Expires at, epoch seconds. Rejected at `exp <= now`. */
  exp: number;
  /** Random id, so two logins in the same second are still different tokens. */
  jti: string;
  /**
   * A tag of the password this token was issued under (`passwordTag`).
   *
   * A session must end when the credential it stands for changes — that is the
   * whole point of rotating one — and a self-contained token has no other way to
   * know. Comparing a short hash is enough: it is not a secret (the password
   * already is), it only has to change when the password does.
   */
  ver: string;
}

/** The `ver` claim: enough of a password hash to notice a rotation. */
export function passwordTag(pass: string): string {
  return createHash('sha256').update(pass).digest('hex').slice(0, 16);
}

/** `Base64Url` without padding: JWT's alphabet, and cookie-safe. */
function b64url(input: string | Uint8Array): string {
  return Buffer.from(input).toString('base64url');
}

/** The one header we issue. Comparing against it also refuses `alg: none`. */
const JWT_HEADER = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

function hmac(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}

export function signJwt(claims: Claims, secret: string): string {
  const body = `${JWT_HEADER}.${b64url(JSON.stringify(claims))}`;
  return `${body}.${hmac(body, secret)}`;
}

/**
 * The token's claims, or `null` for anything that is not a token this server
 * issued and still honours.
 *
 * Deliberately strict: the header must be *our* header (so `none` and every
 * other algorithm are refusals, not downgrades), the signature must match in
 * constant time, `exp` must be in the future, `iat` must not be in the future
 * by more than a minute of clock skew, and `sub`/`jti` must be present. A
 * missing field is a malformed token, never a default.
 */
export function verifyJwt(token: string, secret: string, now = Math.floor(Date.now() / 1000)): Claims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  if (header !== JWT_HEADER) return null;
  const expected = hmac(`${header}.${payload}`, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let claims: Claims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Claims;
  } catch {
    return null;
  }
  if (!claims || typeof claims !== 'object') return null;
  if (typeof claims.sub !== 'string' || claims.sub.length === 0) return null;
  if (typeof claims.jti !== 'string' || claims.jti.length < 8) return null;
  if (typeof claims.ver !== 'string' || claims.ver.length < 8) return null;
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= now) return null;
  if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat) || claims.iat > now + 60) return null;
  return claims;
}

/** `cookie: a=1; b=2` → `{a:'1', b:'2'}`. First occurrence wins, as servers do. */
export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at <= 0) continue;
    const name = part.slice(0, at).trim();
    if (!name || Object.hasOwn(out, name)) continue;
    let value = part.slice(at + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    out[name] = value;
  }
  return out;
}

function cookieFlags(secure: boolean): string[] {
  // Lax, not Strict: a link into the app from anywhere still works, while a
  // cross-site POST does not carry the cookie — one half of the CSRF answer
  // (`crossSiteWrite` below is the other).
  return ['Path=/', 'HttpOnly', 'SameSite=Lax', secure ? 'Secure' : ''].filter(Boolean);
}

export function sessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  return [`${SESSION_COOKIE}=${token}`, ...cookieFlags(secure), `Max-Age=${maxAgeSeconds}`].join('; ');
}

export function clearSessionCookie(secure: boolean): string {
  return [
    `${SESSION_COOKIE}=`,
    ...cookieFlags(secure),
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ].join('; ');
}

/**
 * Whether the cookie may carry `Secure`.
 *
 * The gateway itself speaks plain HTTP behind nginx, so the scheme of `req.url`
 * says nothing useful in production; `X-Forwarded-Proto` is what nginx sets and
 * is only trusted for this decision (a wrong "yes" would mean a cookie the
 * browser drops, which is visible immediately, not a silent login bypass).
 */
export function secureRequest(req: Request): boolean {
  const forwarded = (req.headers.get('x-forwarded-proto') ?? '').trim().toLowerCase();
  if (forwarded) return forwarded.split(',')[0]!.trim() === 'https';
  try {
    return new URL(req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Credential comparison that leaks neither the answer nor the length.
 *
 * Both sides are hashed first so the comparison is between two fixed-size
 * buffers: `timingSafeEqual` throws on different lengths, and the usual
 * "length differs → false" shortcut announces how long the password is.
 */
export function credentialsMatch(expectedUser: string, expectedPass: string, user: string, pass: string): boolean {
  const hash = (u: string, p: string) => createHash('sha256').update(`${u}\u0000${p}`).digest();
  return timingSafeEqual(hash(expectedUser, expectedPass), hash(user, pass));
}

/**
 * A state-changing request that came from another site.
 *
 * Only consulted for cookie-authenticated requests: a header credential cannot
 * be sent by a page that does not already have it. `Sec-Fetch-Site` is checked
 * first because browsers send it on every request and script cannot forge it;
 * `Origin` covers older clients.
 */
export function crossSiteWrite(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const site = (req.headers.get('sec-fetch-site') ?? '').trim().toLowerCase();
  if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') return true;
  const origin = req.headers.get('origin');
  if (origin) {
    try {
      const host = req.headers.get('host');
      return !host || new URL(origin).host !== host;
    } catch {
      return true;
    }
  }
  return false;
}

/** Per-IP brute-force brake for the login form. In memory, so a restart clears it. */
export class LoginLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max = 8,
    private readonly windowMs = 10 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Milliseconds to wait, or 0 when another attempt may be made now. */
  retryIn(ip: string): number {
    const row = this.hits.get(ip);
    if (!row) return 0;
    const left = row.resetAt - this.now();
    if (left <= 0) {
      this.hits.delete(ip);
      return 0;
    }
    return row.count >= this.max ? left : 0;
  }

  fail(ip: string): void {
    const at = this.now();
    const row = this.hits.get(ip);
    if (!row || row.resetAt <= at) {
      this.hits.set(ip, { count: 1, resetAt: at + this.windowMs });
    } else {
      row.count += 1;
    }
    // A long-running instance with many distinct peers must not grow forever.
    if (this.hits.size > 2048) {
      for (const [key, entry] of this.hits) if (entry.resetAt <= at) this.hits.delete(key);
    }
  }

  clear(ip: string): void {
    this.hits.delete(ip);
  }
}

/**
 * The key that signs session tokens.
 *
 * `AUTH_SECRET` wins when set — it is what a deployment with several instances
 * (or a secret manager) wants — and anything shorter than 32 characters is a
 * refusal, not a weak key: a six-character HMAC secret is a password.
 */
export function loadSecret(dataDir: string, env: string | undefined): string {
  const fromEnv = (env ?? '').trim();
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error('AUTH_SECRET must be at least 32 characters');
    return fromEnv;
  }
  const file = join(dataDir, 'auth-secret');
  let existing = '';
  try {
    existing = readFileSync(file, 'utf8').trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (existing) {
    if (existing.length < 32) {
      throw new Error(`${file} is too short to sign sessions with — delete it to have a new key generated`);
    }
    return existing;
  }
  mkdirSync(dataDir, { recursive: true });
  const secret = randomBytes(32).toString('base64url');
  writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // A filesystem without POSIX modes: the data dir's own mode is the guard.
  }
  return secret;
}

/** Session lifetime from `AUTH_SESSION_HOURS`, clamped to 1 hour … 30 days. */
export function sessionSeconds(hours: string | undefined): number {
  const parsed = Number((hours ?? '').trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return 12 * 60 * 60;
  return Math.round(Math.min(30 * 24, Math.max(1, parsed)) * 3600);
}

export type AuthVia = 'disabled' | 'localhost' | 'cookie' | 'basic';

export interface AuthOutcome {
  ok: boolean;
  via: AuthVia;
  user: string | null;
  /** Present for `cookie`: what the token says, including `exp`. */
  claims: Claims | null;
}

export interface AuthenticateOptions {
  enabled: boolean;
  user: string;
  pass: string;
  secret: string;
  /** A direct loopback request (see `isDirectLocalRequest` in main.ts). */
  local?: boolean;
  /** `AUTH_ALLOW_BASIC !== '0'`: keep the header path for scripts. */
  allowBasic?: boolean;
  /**
   * Whether a token's `jti` was ended by a logout. Injected so this module stays
   * free of the database (and testable without one); `main.ts` passes
   * `isSessionRevoked` from db.ts.
   */
  isRevoked?: (jti: string) => boolean;
  now?: number;
}

/**
 * Who this request is, in the order that costs least and leaks least: no auth
 * configured, a trusted loopback peer, a session cookie, then Basic.
 *
 * A cookie whose `sub` is no longer the configured user is refused: changing
 * `BASIC_AUTH_USER` must invalidate every session that existed under the old
 * name, or a renamed account keeps a working grant. A cookie whose `jti` is on
 * the logout list is refused for the same reason — it is no longer wanted.
 */
export function authenticate(req: Request, opts: AuthenticateOptions): AuthOutcome {
  if (!opts.enabled) return { ok: true, via: 'disabled', user: opts.user || 'anonymous', claims: null };
  if (opts.local) return { ok: true, via: 'localhost', user: opts.user, claims: null };

  const token = parseCookies(req.headers.get('cookie'))[SESSION_COOKIE];
  if (token) {
    const claims = verifyJwt(token, opts.secret, opts.now);
    // A logged-out token is refused even though it verifies: the signature says
    // this server issued it, not that it is still wanted.
    if (
      claims &&
      claims.sub === opts.user &&
      // Issued under the password that is configured *now*: rotating it ends
      // every session, which is what a rotation has to mean.
      claims.ver === passwordTag(opts.pass) &&
      !opts.isRevoked?.(claims.jti)
    ) {
      return { ok: true, via: 'cookie', user: claims.sub, claims };
    }
  }

  if (opts.allowBasic !== false) {
    const header = req.headers.get('authorization') ?? '';
    if (header.toLowerCase().startsWith('basic ')) {
      let decoded: string;
      try {
        decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
      } catch {
        decoded = '';
      }
      const at = decoded.indexOf(':');
      if (at >= 0) {
        const user = decoded.slice(0, at);
        const pass = decoded.slice(at + 1);
        if (credentialsMatch(opts.user, opts.pass, user, pass)) {
          return { ok: true, via: 'basic', user, claims: null };
        }
      }
    }
  }

  return { ok: false, via: 'cookie', user: null, claims: null };
}

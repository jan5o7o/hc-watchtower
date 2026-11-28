// The session auth contract: what a token means, what a cookie carries, and
// which requests are allowed through.
//
// These are the checks that would otherwise be discovered by a browser
// misbehaving in production — a token accepted after its expiry, a cookie
// without `HttpOnly`, a cross-site POST carrying the cookie — so they assert the
// refusals, not just the happy path.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LoginLimiter,
  SESSION_COOKIE,
  authenticate,
  clearSessionCookie,
  credentialsMatch,
  crossSiteWrite,
  loadSecret,
  parseCookies,
  passwordTag,
  secureRequest,
  sessionCookie,
  sessionSeconds,
  signJwt,
  verifyJwt,
  type Claims,
} from './auth';

const SECRET = 'x'.repeat(40);
// `now` for every token here, taken from the clock so the `iat` skew check (a
// token cannot be issued in the future) is exercised the way a real login is.
const NOW = Math.floor(Date.now() / 1000);

function claims(overrides: Partial<Claims> = {}): Claims {
  return {
    sub: 'earl',
    iat: NOW - 10,
    exp: NOW + 3600,
    jti: 'a'.repeat(16),
    // The password the base options use, so a token verifies by default.
    ver: passwordTag('hunter22'),
    ...overrides,
  };
}

describe('jwt', () => {
  test('round-trips the claims it was given', () => {
    const token = signJwt(claims(), SECRET);
    expect(verifyJwt(token, SECRET, NOW)).toEqual(claims());
  });

  test('refuses a token signed with another key', () => {
    expect(verifyJwt(signJwt(claims(), SECRET), `${SECRET}y`, NOW)).toBeNull();
  });

  test('refuses a payload that was edited after signing', () => {
    const [header, , signature] = signJwt(claims(), SECRET).split('.');
    const forged = Buffer.from(JSON.stringify(claims({ sub: 'someone-else' }))).toString('base64url');
    expect(verifyJwt(`${header}.${forged}.${signature}`, SECRET, NOW)).toBeNull();
  });

  test('refuses a tampered signature', () => {
    const token = signJwt(claims(), SECRET);
    const flipped = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
    expect(verifyJwt(flipped, SECRET, NOW)).toBeNull();
  });

  test('expires at exp, and not a second later', () => {
    const token = signJwt(claims({ exp: NOW }), SECRET);
    expect(verifyJwt(token, SECRET, NOW)).toBeNull();
    expect(verifyJwt(signJwt(claims({ exp: NOW + 1 }), SECRET), SECRET, NOW)).not.toBeNull();
  });

  test('refuses iat far in the future, but tolerates a minute of skew', () => {
    expect(verifyJwt(signJwt(claims({ iat: NOW + 120 }), SECRET), SECRET, NOW)).toBeNull();
    expect(verifyJwt(signJwt(claims({ iat: NOW + 30 }), SECRET), SECRET, NOW)).not.toBeNull();
  });

  test('refuses alg:none, however well formed the rest is', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify(claims())).toString('base64url');
    expect(verifyJwt(`${header}.${payload}.`, SECRET, NOW)).toBeNull();
    expect(verifyJwt(`${header}.${payload}.${'A'.repeat(43)}`, SECRET, NOW)).toBeNull();
  });

  test('refuses malformed tokens instead of throwing', () => {
    for (const token of ['', 'a', 'a.b', 'a.b.c.d', '....', 'nope.nope.nope', '¡.¢.£']) {
      expect(verifyJwt(token, SECRET, NOW)).toBeNull();
    }
  });

  test('refuses a token without sub or jti, or with a non-numeric exp', () => {
    for (const broken of [
      { ...claims(), sub: '' },
      { ...claims(), jti: 'short' },
      { ...claims(), exp: String(NOW + 60) },
      { ...claims(), iat: 'now' },
      { ...claims(), ver: '' },
    ]) {
      const token = signJwt(broken as unknown as Claims, SECRET);
      expect(verifyJwt(token, SECRET, NOW)).toBeNull();
    }
  });
});

describe('cookies', () => {
  test('parses one, many, quoted values and junk', () => {
    expect(parseCookies('a=1')).toEqual({ a: '1' });
    expect(parseCookies('a=1; b=2')).toEqual({ a: '1', b: '2' });
    expect(parseCookies('a="1"; b=2')).toEqual({ a: '1', b: '2' });
    expect(parseCookies('junk; a=1; =2')).toEqual({ a: '1' });
    expect(parseCookies('')).toEqual({});
    expect(parseCookies(null)).toEqual({});
  });

  test('first occurrence wins, so a trailing duplicate cannot overwrite the session', () => {
    expect(parseCookies(`${SESSION_COOKIE}=real; ${SESSION_COOKIE}=planted`)[SESSION_COOKIE]).toBe('real');
  });

  test('a session cookie is httpOnly, same-site lax, and scoped to /', () => {
    const cookie = sessionCookie('token', 60, true);
    expect(cookie).toContain(`${SESSION_COOKIE}=token`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Max-Age=60');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Secure');
  });

  test('plain http gets no Secure flag, or the browser would drop the cookie', () => {
    expect(sessionCookie('t', 60, false)).not.toContain('Secure');
  });

  test('clearing is an expiry, not a blank value that still lasts', () => {
    const cookie = clearSessionCookie(true);
    expect(cookie).toContain(`${SESSION_COOKIE}=;`);
    expect(cookie).toContain('Max-Age=0');
    expect(cookie).toContain('Expires=Thu, 01 Jan 1970');
  });

  test('Secure follows the proxy header, then the URL', () => {
    const url = 'http://127.0.0.1:8076/api/auth';
    expect(secureRequest(new Request(url, { headers: { 'x-forwarded-proto': 'https' } }))).toBe(true);
    expect(secureRequest(new Request(url, { headers: { 'x-forwarded-proto': 'http' } }))).toBe(false);
    expect(secureRequest(new Request(url))).toBe(false);
    expect(secureRequest(new Request('https://example.test/api/auth'))).toBe(true);
  });
});

describe('credentials', () => {
  test('accepts exactly the pair', () => {
    expect(credentialsMatch('earl', 'hunter22', 'earl', 'hunter22')).toBe(true);
  });

  test('refuses a wrong password, a wrong user, and both', () => {
    expect(credentialsMatch('earl', 'hunter22', 'earl', 'hunter23')).toBe(false);
    expect(credentialsMatch('earl', 'hunter22', 'frank', 'hunter22')).toBe(false);
    expect(credentialsMatch('earl', 'hunter22', '', '')).toBe(false);
  });

  test('a colon in the password still matches (it is split at the first one)', () => {
    expect(credentialsMatch('earl', 'a:b', 'earl', 'a:b')).toBe(true);
  });
});

describe('cross-site writes', () => {
  const post = (headers: Record<string, string>) =>
    new Request('http://gw.test/api/tasks/abc/start', { method: 'POST', headers });

  test('reads are never cross-site writes', () => {
    expect(crossSiteWrite(new Request('http://gw.test/api/sessions'))).toBe(false);
  });

  test('a same-origin post is allowed', () => {
    expect(crossSiteWrite(post({ host: 'gw.test', origin: 'http://gw.test', 'sec-fetch-site': 'same-origin' }))).toBe(false);
  });

  test('a cross-site post is refused by either header', () => {
    expect(crossSiteWrite(post({ host: 'gw.test', 'sec-fetch-site': 'cross-site' }))).toBe(true);
    expect(crossSiteWrite(post({ host: 'gw.test', origin: 'http://evil.test' }))).toBe(true);
  });

  test('a script with no browser headers is not mistaken for CSRF', () => {
    expect(crossSiteWrite(post({ host: 'gw.test' }))).toBe(false);
  });

  test('a malformed Origin is a refusal, not a crash', () => {
    expect(crossSiteWrite(post({ host: 'gw.test', origin: 'not a url' }))).toBe(true);
  });
});

describe('authenticate', () => {
  const base = { enabled: true, user: 'earl', pass: 'hunter22', secret: SECRET };
  const request = (headers: Record<string, string> = {}) => new Request('http://gw.test/api/sessions', { headers });

  test('auth off means everyone is in', () => {
    expect(authenticate(request(), { ...base, enabled: false })).toMatchObject({ ok: true, via: 'disabled' });
  });

  test('a trusted loopback peer needs no credential', () => {
    expect(authenticate(request(), { ...base, local: true })).toMatchObject({ ok: true, via: 'localhost' });
  });

  test('a valid session cookie is accepted, with its claims', () => {
    const token = signJwt(claims(), SECRET);
    const outcome = authenticate(request({ cookie: `${SESSION_COOKIE}=${token}` }), base);
    expect(outcome).toMatchObject({ ok: true, via: 'cookie', user: 'earl' });
    expect(outcome.claims?.exp).toBe(claims().exp);
  });

  test('a cookie for another user is refused: renaming the account ends its sessions', () => {
    const token = signJwt(claims({ sub: 'old-name' }), SECRET);
    expect(authenticate(request({ cookie: `${SESSION_COOKIE}=${token}` }), base).ok).toBe(false);
  });

  test('an expired cookie is refused', () => {
    const token = signJwt(claims({ exp: Math.floor(Date.now() / 1000) - 1 }), SECRET);
    expect(authenticate(request({ cookie: `${SESSION_COOKIE}=${token}` }), base).ok).toBe(false);
  });

  test('a token issued under the old password is refused after a rotation', () => {
    const token = signJwt(claims({ ver: passwordTag('the-old-one') }), SECRET);
    expect(authenticate(request({ cookie: `${SESSION_COOKIE}=${token}` }), base).ok).toBe(false);
  });

  test('a logged-out token is refused even though its signature verifies', () => {
    const live = claims();
    const token = signJwt(live, SECRET);
    const revoked = new Set([live.jti]);
    const outcome = authenticate(request({ cookie: `${SESSION_COOKIE}=${token}` }), {
      ...base,
      isRevoked: (jti) => revoked.has(jti),
    });
    expect(outcome.ok).toBe(false);
  });

  test('basic still works for scripts, and can be switched off', () => {
    const headers = { authorization: `Basic ${Buffer.from('earl:hunter22').toString('base64')}` };
    expect(authenticate(request(headers), base)).toMatchObject({ ok: true, via: 'basic' });
    expect(authenticate(request(headers), { ...base, allowBasic: false }).ok).toBe(false);
  });

  test('a wrong basic pair is refused', () => {
    const headers = { authorization: `Basic ${Buffer.from('earl:nope').toString('base64')}` };
    expect(authenticate(request(headers), base).ok).toBe(false);
  });

  test('a malformed basic header is refused, not thrown', () => {
    for (const authorization of ['Basic', 'Basic ', 'Basic !!!', 'Bearer abc', 'Basic ' + Buffer.from('nocolon').toString('base64')]) {
      expect(authenticate(request({ authorization }), base).ok).toBe(false);
    }
  });
});

describe('login limiter', () => {
  test('lets attempts through until the budget is spent, then blocks', () => {
    let now = 0;
    const limiter = new LoginLimiter(3, 60_000, () => now);
    expect(limiter.retryIn('1.2.3.4')).toBe(0);
    limiter.fail('1.2.3.4');
    limiter.fail('1.2.3.4');
    expect(limiter.retryIn('1.2.3.4')).toBe(0);
    limiter.fail('1.2.3.4');
    expect(limiter.retryIn('1.2.3.4')).toBeGreaterThan(0);
    // A different peer is unaffected.
    expect(limiter.retryIn('5.6.7.8')).toBe(0);
    now = 60_001;
    expect(limiter.retryIn('1.2.3.4')).toBe(0);
  });

  test('a success clears the count', () => {
    const limiter = new LoginLimiter(2, 60_000, () => 0);
    limiter.fail('ip');
    limiter.fail('ip');
    expect(limiter.retryIn('ip')).toBeGreaterThan(0);
    limiter.clear('ip');
    expect(limiter.retryIn('ip')).toBe(0);
  });
});

describe('secret and lifetime', () => {
  test('is generated once, persisted, and readable only by its owner', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wt-auth-'));
    try {
      const first = loadSecret(dir, undefined);
      expect(first.length).toBeGreaterThanOrEqual(32);
      expect(loadSecret(dir, undefined)).toBe(first);
      expect(statSync(join(dir, 'auth-secret')).mode & 0o777).toBe(0o600);
      expect(readFileSync(join(dir, 'auth-secret'), 'utf8').trim()).toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('AUTH_SECRET wins over the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wt-auth-'));
    try {
      expect(loadSecret(dir, 'y'.repeat(32))).toBe('y'.repeat(32));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a short secret is refused rather than used', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wt-auth-'));
    try {
      expect(() => loadSecret(dir, 'short')).toThrow(/at least 32/);
      writeFileSync(join(dir, 'auth-secret'), 'short\n');
      expect(() => loadSecret(dir, undefined)).toThrow(/too short/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('session lifetime defaults to 12h and is clamped to 1h…30d', () => {
    expect(sessionSeconds(undefined)).toBe(12 * 3600);
    expect(sessionSeconds('  ')).toBe(12 * 3600);
    expect(sessionSeconds('nope')).toBe(12 * 3600);
    expect(sessionSeconds('0')).toBe(12 * 3600);
    expect(sessionSeconds('0.1')).toBe(3600);
    expect(sessionSeconds('48')).toBe(48 * 3600);
    expect(sessionSeconds('10000')).toBe(30 * 24 * 3600);
  });
});

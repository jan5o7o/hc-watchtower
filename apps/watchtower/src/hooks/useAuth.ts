// The session this browser holds: who it is, and when the grant runs out.
//
// The answer comes from the cookie, which is httpOnly — the page cannot read the
// token, and it never needs to. `GET /api/auth` is the one call that says
// whether there is a session, so a refresh finds the app already open and a
// logout (or an expired 12-hour token) finds the login form.
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { installUnauthorizedTap, onUnauthorized } from '../lib/apiAuth';

installUnauthorizedTap();

export interface AuthState {
  ok: boolean;
  user: string | null;
  /** How this request was admitted: `cookie`, `basic`, `localhost` or `disabled`. */
  via: string;
  /** Epoch ms, or null when the session is not a token (loopback, auth off). */
  expiresAt: number | null;
}

/** `null` means "no session" — the login screen, not an error. */
export async function readAuth(signal?: AbortSignal): Promise<AuthState | null> {
  const res = await fetch('/api/auth', { headers: { accept: 'application/json' }, signal });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return (await res.json()) as AuthState;
}

export function useAuth() {
  const client = useQueryClient();
  // Let any 401 from any call site end the session here, once — including one
  // that arrives while the reader is looking at the app, which is the case a
  // 12-hour token makes real.
  useEffect(() => onUnauthorized(() => client.setQueryData(['auth'], null)), [client]);
  return useQuery({
    queryKey: ['auth'],
    queryFn: ({ signal }) => readAuth(signal),
    // 401 is an answer, not a failure: retrying it just delays the login form.
    retry: false,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

export interface LoginResult {
  ok: boolean;
  /** Set on success: what `/api/auth` would now answer. */
  state?: AuthState;
  /** `invalid_credentials`, `too_many_attempts`, `json_required`, … */
  code?: string;
  status?: number;
  retryAfterMs?: number;
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { username: string; password: string }): Promise<LoginResult> => {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<AuthState> & {
        error?: string;
        retryAfterMs?: number;
      };
      if (res.ok) {
        return { ok: true, state: { ok: true, user: body.user ?? null, via: body.via ?? 'cookie', expiresAt: body.expiresAt ?? null } };
      }
      return { ok: false, status: res.status, code: body.error ?? 'login_failed', retryAfterMs: body.retryAfterMs };
    },
    onSuccess: (result) => {
      if (!result.ok || !result.state) return;
      // The gate reads this key: writing it is what swaps the login screen for
      // the app, without a second round trip.
      client.setQueryData(['auth'], result.state);
      // Nothing else could have loaded while logged out, but a re-login in the
      // same tab must not inherit a previous user's failed queries.
      void client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== 'auth' });
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await fetch('/api/logout', { method: 'POST' });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    },
    onSettled: () => {
      // Flip the gate first — that unmounts the app, and with it every poll and
      // socket — then drop what it had cached, so the next login at this browser
      // never inherits transcripts, fleet rows or board cards. `clear()` looked
      // equivalent and was not: it detaches the observed auth query, so the
      // write that followed never reached the gate and the app stayed on screen
      // with a cookie that was already dead.
      client.setQueryData(['auth'], null);
      client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'auth' });
    },
  });
}

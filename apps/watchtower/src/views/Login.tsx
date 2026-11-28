// The login screen: the same user/pass the gateway's env file holds, exchanged
// for a session cookie.
//
// It is rendered by `AuthGate` *instead of* the app, so no route, no sidebar and
// no query runs before there is a session — an unauthenticated visitor gets one
// card, not an app full of 401s. The browser never sends these credentials again
// after this form: the answer is a httpOnly cookie it cannot read.
import { useState } from 'react';
import { KeyRound, Loader2, LogIn } from 'lucide-react';
import { Wordmark } from '../components/Wordmark';
import { useLogin } from '../hooks/useAuth';
import { useMorseLight } from '../hooks/useMorseLight';
import { SCREEN_UNIT_MS } from '../lib/morse';
import { omarchyWallpaper } from '../lib/omarchy';
import { readSaved } from '../lib/themes';

/**
 * What the wordmark's light spells on this screen: the one thing a login page has
 * to say, in the international code — `... .. --. -. / .. -. .-.-.-`.
 * `lib/morse.ts` turns it into a schedule, `hooks/useMorseLight` walks it, and
 * both the pattern and its timings are written out in `lib/morse.ts`.
 */
const LAMP_MESSAGE = 'Sign in.';

/** The logo's row: the header's own classes, so the light's measured geometry
 *  lands the same way on both screens. */
const WORDMARK_ROW =
  'relative inline-flex items-center gap-1.5 overflow-hidden rounded-md px-1.5 py-1 text-[15px] font-semibold tracking-tight text-foreground';

const inputClass =
  'min-h-10 w-full rounded-md border border-input bg-muted px-3 text-sm outline-none focus:ring-1 focus:ring-ring';

/** What a refusal means, in the words of the person reading it. */
function failureText(code: string | undefined, retryAfterMs: number | undefined): string {
  switch (code) {
    case 'invalid_credentials':
      return 'wrong username or password.';
    case 'too_many_attempts': {
      const minutes = Math.max(1, Math.ceil((retryAfterMs ?? 0) / 60_000));
      return `too many attempts — try again in about ${minutes} min.`;
    }
    case 'json_required':
      return 'the gateway refused the request shape; refresh and try again.';
    default:
      return 'the gateway refused the login.';
  }
}

export default function Login() {
  const login = useLogin();
  const lampOn = useMorseLight(LAMP_MESSAGE, SCREEN_UNIT_MS);
  // The easter egg's other half: pick an Omarchy theme and this screen is *that
  // theme's* wallpaper. Nothing saved, or a curated scheme → no wallpaper, just
  // the app's own surface.
  const wallpaper = omarchyWallpaper(readSaved()?.id ?? '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const refused = login.data && !login.data.ok ? login.data : null;

  return (
    <main className="relative flex min-h-dvh items-center justify-center px-4 py-10">
      {wallpaper ? (
        <>
          {/* A scrim, because the card has to stay readable over any of the
              twenty-three wallpapers — sunset, snow, a ship at sea. */}
          <div
            aria-hidden="true"
            className="absolute inset-0 -z-10 bg-cover bg-center bg-no-repeat"
            style={{ backgroundImage: `url(${wallpaper})` }}
          />
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-background/55 backdrop-blur-[1px]" />
        </>
      ) : null}
      <div className="w-full max-w-sm">
        <div className="mb-4">
          {/* The light spells "Sign in." onto the word beside it. */}
          <div className={WORDMARK_ROW}>
            <Wordmark light="lit" lit={lampOn} />
          </div>
        </div>

        <form
          className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (login.isPending || !username.trim() || !password) return;
            login.mutate({ username: username.trim(), password });
          }}
        >
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <KeyRound size={13} aria-hidden="true" />
            <span>sign in to this gateway</span>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">user</span>
            <input
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              autoFocus
              spellCheck={false}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              className={inputClass}
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">password</span>
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={inputClass}
            />
          </label>

          <button
            type="submit"
            disabled={login.isPending || !username.trim() || !password}
            className="mt-1 inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {login.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
            {login.isPending ? 'signing in…' : 'sign in'}
          </button>

          {refused ? (
            <p role="alert" className="text-xs text-destructive">
              {failureText(refused.code, refused.retryAfterMs)}
            </p>
          ) : null}
          {/* A refusal to *reach* the gateway has no body to report, so the
              mutation's own error is shown rather than swallowed. */}
          {login.isError ? (
            <p role="alert" className="text-xs text-destructive">
              could not reach the gateway: {(login.error as Error)?.message ?? 'unknown error'}
            </p>
          ) : null}
        </form>

        <p className="mt-3 px-1 text-xs text-muted-foreground">
          The same credential the gateway was installed with — the session lasts 12 hours and is a
          cookie this page cannot read. Scripts still authenticate with HTTP Basic.
        </p>
      </div>
    </main>
  );
}

// A tab that outlived a deploy: one reload, not a broken page.
//
// The SPA is a graph of hashed chunks (`assets/_sessionId-DWTQhgVY.js`), and a
// tab keeps the build it loaded. Every release replaces those files, so the next
// lazy route the tab opens asks for a chunk the server no longer has. That is
// not random and not a broken build — it is one tab on an old build — and the
// two ways to answer it are:
//
//   - nothing: the click does nothing, or a router error appears, and a person
//     reloads by hand (if they guess that is what it is);
//   - one reload: the tab fetches the current `index.html` and its chunk names
//     match again. That is the whole fix.
//
// Vite already reports the failure: its preload helper dispatches a cancelable
// `vite:preloadError` on `window` before rejecting the import, which is the hook
// this installs. It is a *position* of the browser, not of the router — TanStack
// Start's route chunks go through the same helper, so every lazy page in the app
// is covered by one listener.
//
// The guard matters as much as the reload. A reload that lands on a genuinely
// broken release (an `index.html` naming a chunk the server does not have) would
// fail again immediately, and an unguarded listener would then reload forever.
// So a second failure inside `PRELOAD_RECOVERY_WINDOW_MS` of the first is left
// alone: the error goes to the router, and a person sees a page instead of a tab
// that flickers. The window is short because a working reload delivers the new
// shell well inside it — anything still failing after that is a different bug.
export const PRELOAD_RECOVERY_KEY = 'watchtower-preload-recovery';

/** A reload that has not fixed the build within this long is not going to. */
export const PRELOAD_RECOVERY_WINDOW_MS = 30_000;

export type RecoveryVerdict = 'reload' | 'hold';

/**
 * Reload, or leave the failure to the router?
 *
 * `last` is the stored moment of the previous recovery (a string from
 * sessionStorage, a number, or nothing at all — anything unreadable counts as
 * "never"), and `now` is the clock. A stored moment in the *future* is not a
 * reason to hold either: a clock that moved backwards must not keep a tab stuck
 * on an old build for as long as it takes to catch up.
 */
export function recoveryVerdict(
  last: unknown,
  now: number,
  windowMs: number = PRELOAD_RECOVERY_WINDOW_MS,
): RecoveryVerdict {
  const at =
    typeof last === 'number'
      ? last
      : typeof last === 'string' && last.trim() !== ''
        ? Number(last)
        : Number.NaN;
  if (!Number.isFinite(at)) return 'reload';
  const age = now - at;
  if (age < 0) return 'reload';
  return age < windowMs ? 'hold' : 'reload';
}

/** The two browser surfaces this needs; narrow so a test can stand in for them. */
export type RecoveryTarget = {
  addEventListener(type: string, listener: (event: { preventDefault(): void }) => void): void;
  location: { reload(): void };
};

export type RecoveryStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/**
 * Install the listener. Called once, from the root module, so it is armed before
 * any route chunk is requested (the router's own chunks are the ones that 404).
 */
export function installPreloadRecovery(
  target: RecoveryTarget,
  storage: RecoveryStore,
  now: () => number = () => Date.now(),
): void {
  target.addEventListener('vite:preloadError', (event) => {
    let stored: string | null = null;
    try {
      stored = storage.getItem(PRELOAD_RECOVERY_KEY);
    } catch {
      /* a storage that refuses to be read is "never recovered", not a crash */
    }
    const at = now();
    if (recoveryVerdict(stored, at) === 'hold') return;

    try {
      storage.setItem(PRELOAD_RECOVERY_KEY, String(at));
    } catch {
      /* private mode: reload anyway, the window just cannot be remembered */
    }
    // Only once the reload is decided: Vite rethrows unless the event is
    // cancelled, and an uncaught rejection on the way to a reload is noise.
    event.preventDefault();
    target.location.reload();
  });
}

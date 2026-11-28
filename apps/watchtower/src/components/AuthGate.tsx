// The gate in front of the app: a session, or the login screen.
//
// Three states, kept apart, because collapsing them is how a dashboard lies:
//
//   * **checking** — `/api/auth` has not answered yet. The app is not mounted, so
//     nothing else fires a request that would come back 401.
//   * **unreachable** — the call failed. That is not "logged out": showing the
//     login form here would invite a password into a gateway that is down and
//     then blame the password.
//   * **no session** — the login form.
//
// The app renders through `children` only once there is a session, which is what
// keeps every route, sidebar count and stream from loading for nobody.
import { Loader2, RefreshCw, TriangleAlert } from 'lucide-react';
import Login from '../views/Login';
import { useAuth } from '../hooks/useAuth';

function Boot({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-2 px-4 text-center">{children}</main>
  );
}

export function AuthGate({ children }: { children: React.ReactNode }) {
  const auth = useAuth();

  if (auth.isPending) {
    return (
      <Boot>
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        <p className="text-sm text-muted-foreground">checking the session…</p>
      </Boot>
    );
  }

  if (auth.isError) {
    return (
      <Boot>
        <TriangleAlert className="h-4 w-4 text-destructive" aria-hidden="true" />
        <p className="text-sm">cannot reach the gateway</p>
        <p className="max-w-xs text-xs text-muted-foreground">
          {(auth.error as Error)?.message ?? 'the session check failed'} — the app cannot know whether you are
          signed in, so it will not guess.
        </p>
        <button
          type="button"
          onClick={() => void auth.refetch()}
          className="mt-2 inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          try again
        </button>
      </Boot>
    );
  }

  if (!auth.data) return <Login />;

  return <>{children}</>;
}

// The one place that notices a session has ended.
//
// The gateway answers 401 to every `/api` route once the cookie is missing,
// invalid or expired, and the app has dozens of call sites that fetch directly.
// Rather than wrap all of them, one tap on `window.fetch` turns "any API read
// came back 401" into a single event the auth query listens to — so an expired
// session shows the login form instead of a page of stale panels and red
// errors. It is installed once, at import, and it never rewrites a response.
//
// Two deliberate exceptions: `/api/login` (a wrong password is a 401 and must
// not wipe the form being typed into) and non-`/api` requests.

export type UnauthorizedListener = () => void;

const listeners = new Set<UnauthorizedListener>();
let installed = false;

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

export function installUnauthorizedTap(): void {
  // Prerendering runs this module in node, where there is no fetch to wrap.
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const real = window.fetch.bind(window);
  // `typeof fetch` also carries Bun's `preconnect`; the app never calls it, and
  // wrapping the callable is the whole point here.
  const tapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await real(input, init);
    if (response.status === 401) {
      const url = urlOf(input);
      if (url.includes('/api/') && !url.includes('/api/login')) {
        for (const listener of listeners) listener();
      }
    }
    return response;
  };
  window.fetch = tapped as typeof fetch;
}

// The document shell, the one query client, and the app shell layout.
//
// This file replaces `index.html` and `src/main.tsx`: TanStack Start renders the
// document from `shellComponent`, so the <html> attributes, the meta set and the
// no-flash theme script live here instead of in a static file.
//
// The root component renders App (the app shell with Outlet) instead of a bare
// Outlet, so the site-wide header and the sidebar wrap every route. Route files
// under src/routes/ provide the content that fills the main area.
import { HeadContent, Link, Scripts, createRootRoute } from '@tanstack/react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import appCss from '../index.css?url';
import App from '../App';
import { installPreloadRecovery } from '../lib/preloadRecovery';
import { AuthGate } from '../components/AuthGate';

// Armed here — the module the shell loads first — so it is listening before the
// router asks for its first route chunk. A tab that outlived a deploy asks for a
// chunk the release replaced; the server now answers 404 (a real one, not the
// shell), Vite reports it as `vite:preloadError`, and this reloads once onto the
// build that is actually deployed. See lib/preloadRecovery.ts for the guard.
//
// The `window` guard is the prerender: the shell is rendered once at build time,
// where there is no browser to listen to (and nothing to recover).
if (typeof window !== 'undefined') installPreloadRecovery(window, window.sessionStorage);

// Replay the saved scheme before CSS paints, so a reload does not flash the
// default palette. Same approach as the theme engine this picker comes from.
//
// It must stay inline and synchronous: a bundled or deferred script runs after
// first paint, which is exactly the flash this exists to prevent. The stored
// text size and the two font faces are replayed here too — a size or a face that
// arrives with the bundle makes the whole layout jump once on every reload.
//
// A face is replayed from the stack stored beside its id (`lib/fonts.ts` stores
// both). The stacks cannot be imported here, and copying ten of them into this
// string is how the two copies drift; what is written into localStorage is the
// answer that was in effect, so the only thing this script needs is the string.
const THEME_SCRIPT = `(function(){try{var fs=Number(localStorage.getItem('watchtower-font-scale'));if(fs>0&&Math.abs(fs-1)>0.001)document.documentElement.style.fontSize=(16*fs).toFixed(2)+'px';}catch(e){}try{['watchtower-font-sans','watchtower-font-mono'].forEach(function(k){var raw=localStorage.getItem(k);if(!raw)return;var f=JSON.parse(raw);if(f&&typeof f.stack==='string'){var prop=k==='watchtower-font-sans'?'--font-sans':'--font-mono';document.documentElement.style.setProperty(prop,f.stack);}});}catch(e){}try{var raw=localStorage.getItem('watchtower-theme-vars');if(!raw){if(window.matchMedia('(prefers-color-scheme: dark)').matches){document.documentElement.classList.add('dark');document.documentElement.style.colorScheme='dark';}return;}var s=JSON.parse(raw);var root=document.documentElement;for(var k in s.vars)root.style.setProperty(k,s.vars[k]);root.setAttribute('data-theme',s.id);root.style.colorScheme=s.mode;var dark=s.mode==='dark'||(s.mode==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(dark)root.classList.add('dark');if(!s.id)root.style.colorScheme=dark?'dark':'light';}catch(e){}})();`;

// One client for the process, exactly as `src/main.tsx` created it. Start mounts
// the route tree once and this module is evaluated once with it.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 5_000 },
  },
});

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      { title: 'watchtower' },
      { name: 'theme-color', content: '#0b0b0c' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
    ],
  }),
  shellComponent: RootDocument,
  component: RootComponent,
  // An unknown path used to render the shell with nothing in it, which reads as
  // a broken app. Say what happened and offer the one useful destination.
  notFoundComponent: NotFound,
});

function NotFound() {
  return (
    <div className="mx-auto mt-10 max-w-sm rounded-lg border border-border bg-card px-4 py-6 text-center">
      <p className="text-sm font-medium">no such page</p>
      <p className="mt-1 text-xs text-muted-foreground">
        This URL does not match any route. Projects are the front door.
      </p>
      <Link
        to="/projects"
        className="mt-3 inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        go to projects
      </Link>
    </div>
  );
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  return (
    <QueryClientProvider client={queryClient}>
      {/* The session, not the URL, decides what renders: an unauthenticated
          visitor gets the login card instead of a shell full of 401s. */}
      <AuthGate>
        <App />
      </AuthGate>
    </QueryClientProvider>
  );
}

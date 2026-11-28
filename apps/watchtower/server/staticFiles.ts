// What a request that found no file on disk should be answered with.
//
// The gateway serves one prerendered shell for every client route, so a request
// it cannot resolve has two possible meanings and they must not be answered the
// same way:
//
//   - `/projects/7/board` is a *route*, and the shell is the right answer (the
//     client router reads the URL and renders it);
//   - `/assets/_sessionId-DWTQhgVY.js` is a *file*, and the shell is a lie with a
//     200 in front of it. The browser is told `text/html` for a module script and
//     reports exactly that — `'text/html' is not a valid JavaScript MIME type` —
//     which names neither the chunk nor the deploy that removed it.
//
// That error is what a tab that outlived a release sees: it holds the old
// build's module graph, asks for a chunk by its content hash, and the hash is
// gone. A 404 says the truth (and `lib/preloadRecovery.ts` is what turns it into
// one reload instead of a broken page). The distinction is therefore the whole
// rule, written once and tested, rather than an `if` inside the handler that
// somebody later "simplifies" back into the blanket fallback.
//
// A client route never carries a file extension (project and session ids are
// numbers, pages are words), so "the last segment looks like `name.ext`" is the
// test — plus `assets/`, which would be a file even without one.

/** The last segment names a file (`app.js`, `index.css`, `logo.svg`). */
const EXTENSIONED = /\.[a-z0-9]{1,12}$/i;

/**
 * Does this pathname address a file rather than a client route?
 *
 * `assets/` is included by name because the build's own directory is the one
 * place a missing file has no plausible route meaning, even if an asset ever
 * ships without an extension.
 */
export function isFileRequest(pathname: string): boolean {
  const rel = pathname.replace(/^\/+/, '');
  if (!rel) return false;
  if (rel.startsWith('assets/')) return true;
  const last = rel.slice(rel.lastIndexOf('/') + 1);
  return EXTENSIONED.test(last);
}

/** `index` → the shell; `not_found` → a real 404. */
export function fallbackFor(pathname: string): 'index' | 'not_found' {
  return isFileRequest(pathname) ? 'not_found' : 'index';
}

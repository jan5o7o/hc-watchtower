// App-wide notice: pi is not usable on this host.
//
// Not a per-view warning, because it is not a per-view problem: every session,
// task start, resume and custodian call runs pi, and hc does not report installs
// (it reports programs), so nothing else in the UI can say "install it". It sits
// at the top of the content column — shell chrome, under the page's title area —
// so it is on every route, chat included, and it disappears by itself when
// `/api/health` starts answering `pi.ok: true` (the probe re-tests every 30 s; no
// reload needed).
//
// Three states, kept apart on purpose. A missing pi, a pi that exists but does
// not run (the common one: node lives on the interactive PATH), and an hc that
// could not be asked are three different sentences, and saying "pi is required"
// when the file is right there would send someone looking in the wrong place.
import { TriangleAlert } from 'lucide-react';
import type { Health } from '../../types';

export function PiRequired({ pi }: { pi: NonNullable<Health['pi']> }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 border-b border-destructive/40 bg-destructive/5 px-4 py-2 text-xs text-destructive"
    >
      <TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
      <p className="min-w-0">
        {pi.reason === 'unreachable' ? (
          <>
            <span className="font-medium">cannot check for pi</span>
            {pi.machine ? <> on {pi.machine}</> : null} — {pi.error ?? 'the check failed'}. Sessions
            will fail if it is not installed.
          </>
        ) : pi.reason === 'broken' ? (
          <>
            <span className="font-medium">pi is not usable</span>
            {pi.machine ? <> on {pi.machine}</> : null} — the file is there
            {pi.path ? <> ({pi.path})</> : null} but {pi.error ?? 'it does not run'}. Sessions will
            fail until it is fixed.
          </>
        ) : (
          <>
            <span className="font-medium">pi is required</span>
            {pi.machine ? <> on {pi.machine}</> : null} — it is not installed (
            {pi.error ?? 'not found'}). Sessions cannot be created until it is.
          </>
        )}
      </p>
    </div>
  );
}

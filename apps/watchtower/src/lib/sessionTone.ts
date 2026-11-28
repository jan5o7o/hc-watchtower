import type { SessionState } from '../hooks/useSessions';

/**
 * The session state pill, in one place.
 *
 * It used to be defined twice — verbatim, in `SessionsView` and again in
 * `SessionChat` — which is how the two drifted apart in the first place. One map,
 * imported by both.
 *
 * The label is *not* painted in the raw state hue. `text-success` on its own
 * `bg-success/10` tint measured **2.13:1** at 10px, canvas-composited over the
 * surface beneath it (Chrome 155), which made the most important word in the app
 * — is the agent alive — its least legible text. The hue stays in the dot and the
 * border where it reads at a glance; the label takes it mixed 55% toward the
 * foreground, which keeps green/amber/red legible *as* green/amber/red and clears
 * AA in every one of the 21 Base24 schemes, because both inputs are theme tokens.
 *
 * The class names must stay literals here: Tailwind scans source text, and the
 * `.state-ink-*` rules live in `index.css` beside the other theme-aware helpers.
 */
export const STATE_TONE: Record<SessionState, string> = {
  running: 'border-success/50 bg-success/15 state-ink-running',
  pending: 'border-warning/50 bg-warning/15 state-ink-pending',
  created: 'border-warning/50 bg-warning/15 state-ink-pending',
  failed: 'border-destructive/50 bg-destructive/15 state-ink-failed',
  closed: 'border-border bg-muted/40 text-muted-foreground',
};

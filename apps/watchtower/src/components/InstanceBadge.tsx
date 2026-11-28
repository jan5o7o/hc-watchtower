// The instance badge: one word from the process about what this deployment *is*.
//
// One host runs three gateways — stage (8075), prod (8076) and an evaluation
// worktree (8077) — and they serve the same
// page. Without this, a person testing a branch cannot tell the branch's page
// from the fleet's until they do something they cannot undo. The value comes from
// `WATCHTOWER_INSTANCE` (`server/instance.ts`), rides on `/api/health`, and is
// drawn in the site-wide header, which is on screen at every width and on every
// route (a chat included).
//
// **Unset draws nothing.** The fleet's own deployments say nothing, so the badge
// only ever appears where it means something — a badge that is always there is a
// badge nobody reads.
//
// Two tones, and the kind decides:
//   - `worktree` is brand. It is the one kind that is *not* a deployment of the
//     fleet: a build from a working tree, a branch somebody is in the middle of.
//     Brand on a hairline is the app's one loud colour (`index.css`), so the
//     glance answer is "this is the throwaway one".
//   - everything else (`stage`, `prod`, whatever a host names itself) is the
//     quiet pill: it is a fact about the deployment, not a warning about it.
//
// On a phone only the kind is drawn: at 420 px the header line belongs to the
// trail and to the stream state, and `session/eval-20261114` next to a breadcrumb
// is three truncations in a row. The detail comes back at `sm`, and the whole
// label is in the tooltip at every width.
import { cn } from '../lib/utils';
import type { InstanceTag } from '../types';

export interface InstanceBadgeProps {
  instance: InstanceTag;
}

export function InstanceBadge({ instance }: InstanceBadgeProps) {
  const worktree = instance.kind === 'worktree';
  return (
    <span
      // Probe hook for `tools/cdp-probe.mjs`: whether a build draws a badge, and
      // which kind it drew, without reading pixels.
      data-instance={instance.kind}
      title={`instance: ${instance.label}`}
      aria-label={`instance: ${instance.label}`}
      className={cn(
        'inline-flex min-w-0 shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[0.625rem] font-medium',
        worktree
          ? 'border-brand/40 bg-brand/10 text-brand'
          : 'border-border bg-muted/40 text-muted-foreground',
      )}
    >
      <span>{instance.kind}</span>
      {instance.detail ? (
        <>
          <span aria-hidden="true" className="opacity-50">
            ·
          </span>
          <span className="hidden max-w-[18rem] truncate font-mono sm:inline">{instance.detail}</span>
        </>
      ) : null}
    </span>
  );
}

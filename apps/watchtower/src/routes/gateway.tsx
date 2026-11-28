// Gateway — the Bun server's health endpoint.
//
// Was previously inline in App.tsx. Now it is a self-contained route that
// reads health from the same shared hooks the shell uses.
import type { ReactNode } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useFleetStream } from '../hooks/useFleetStream';
import { useHealth } from '../hooks/useFleet';
import { cn } from '../lib/utils';
import { InstanceBadge } from '../components/InstanceBadge';
import { PageHeader } from '../components/shell/PageHeader';
import { HealthSkeleton } from '../components/Skeletons';

function Dot({ state }: { state: string }) {
  return <span className={cn('dot', `dot-${state}`)} />;
}

/** One fact: a label over its value on a phone, and the two side by side from
 *  `sm` up. The wrapper is a grid item on the phone (so each pair owns a row)
 *  and `contents` from `sm` up, which drops it out of the layout tree and puts
 *  the `dt`/`dd` back into the `dl`'s two columns — one markup for both shapes,
 *  because a phone card is 340 px wide and half of that cannot hold a
 *  `/home/you/.local/share/…` path. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 sm:contents">
      <dt className="mb-1 text-muted-foreground sm:mb-0">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

export const Route = createFileRoute('/gateway')({
  component: GatewayPage,
});

function GatewayPage() {
  const stream = useFleetStream();
  const health = useHealth();

  const streamLabel =
    stream === 'open' ? 'live' : stream === 'connecting' ? 'connecting' : 'polling only';

  return (
    <section>
      <PageHeader
        title="Gateway"
        subtitle="the Bun server's health — the process behind every /api and /ws call"
      />
      <div className="rounded-lg border border-border bg-card p-4">
        {health.isPending && <HealthSkeleton />}
        {health.isError && (
          <p className="text-sm text-destructive">unreachable: {String(health.error)}</p>
        )}
        {health.data && (
          <dl className="grid grid-cols-1 gap-y-2.5 text-xs sm:grid-cols-2 sm:gap-y-1.5">
            <Row label="instance">
              {health.data.instance ? (
                <span
                  className="flex min-w-0 items-center gap-1.5"
                  title={`WATCHTOWER_INSTANCE=${health.data.instance.label}`}
                >
                  <InstanceBadge instance={health.data.instance} />
                  <span className="truncate text-muted-foreground">
                    {health.data.instance.kind === 'worktree'
                      ? 'a build from a working tree'
                      : 'named by this process'}
                  </span>
                </span>
              ) : (
                <span className="text-muted-foreground">
                  the fleet’s own — <span className="font-mono">WATCHTOWER_INSTANCE</span> unset
                </span>
              )}
            </Row>
            <Row label="service">
              {health.data.service} {health.data.version} · up {health.data.uptimeSec}s
            </Row>
            <Row label="hc">
              <span className="flex items-center gap-1.5">
                <Dot state={health.data.hc.ok ? 'up' : 'down'} />
                {health.data.hc.ok
                  ? `hc v${health.data.hc.version} · ${health.data.hc.status ?? ''}`
                  : (health.data.hc.error ?? 'unavailable')}
              </span>
            </Row>
            <Row label="socket">
              <span className="block truncate font-mono">{health.data.hc.socket ?? '—'}</span>
            </Row>
            <Row label="pi">
              {health.data.pi ? (
                health.data.pi.ok ? (
                  <span className="block truncate font-mono">
                    {health.data.pi.path}
                    {health.data.pi.version ? ` · ${health.data.pi.version}` : null}
                  </span>
                ) : (
                  <span className="text-destructive">{health.data.pi.error}</span>
                )
              ) : (
                '—'
              )}
            </Row>
            <Row label="cache">
              <span className="block truncate font-mono">
                {health.data.db.machines} machines · {health.data.db.path}
              </span>
            </Row>
            <Row label="event stream">{streamLabel}</Row>
          </dl>
        )}
      </div>
    </section>
  );
}

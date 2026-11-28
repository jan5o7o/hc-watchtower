// The machines view's notice: which machines cannot spawn sub-agents.
//
// `agent_spawn` comes from the `pi-agents` extension, loaded per machine from
// that machine's own settings file. Nothing else in the app can see that: hc
// reports running programs, not installs, so a machine without it looks like an
// agent whose model simply declined to spawn a child. This is the one place that
// says it — and the one place a person can fix it.
//
// A row is never shown for a machine that has it, and never shown at all when
// the read itself failed: "cannot check" is not "not installed", and only one of
// those two is a thing to install.
import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { useInstallPiAgents, usePiAudit, type PiAudit, type PiAuditStatus } from '../hooks/usePiAudit';

/** The one source this app installs, and the command that does it. */
const SOURCE = 'npm:pi-agents';
const COMMAND = `pi install ${SOURCE}`;
const FALLBACK_SETTINGS = '~/.pi/agent/settings.json';

/** Three statuses, three sentences — the same rule `/api/health` follows for pi. */
function sentenceFor(status: PiAuditStatus, machine: PiAudit): string {
  if (status === 'absent') return 'pi-agents not installed (sub-agents unavailable)';
  if (status === 'missing') return 'no usable pi on this machine, so sub-agents are unavailable';
  if (status === 'unreachable') return 'cannot check for pi-agents (hc could not ask)';
  const version = machine.extension?.version ? ` ${machine.extension.version}` : '';
  return `pi-agents installed${version}`;
}

export default function PiAgentsNotice() {
  const audit = usePiAudit();

  // No data, or a failed read: the view's own error banner already says the
  // gateway is unreachable, and accusing every machine of a missing extension
  // because of it would be the exact confusion this notice exists to avoid.
  if (!audit.data || audit.isError) return null;

  const problems = audit.data.filter((machine) => machine.status !== 'present');
  if (problems.length === 0) return null;

  return (
    <section
      className="mb-3 overflow-hidden rounded-md border border-border bg-card"
      aria-label="pi-agents install state"
      data-pi-audit="notice"
    >
      <div className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-1.5">
        <TriangleAlert size={12} className="shrink-0 text-warning" aria-hidden="true" />
        <p className="text-xs text-muted-foreground">
          sub-agents are unavailable on{' '}
          {problems.length === 1 ? 'one machine' : `${problems.length} machines`} — they come from
          the pi-agents extension
        </p>
      </div>
      <ul>
        {problems.map((machine) => (
          <PiAgentsMachineRow key={machine.machineId} machine={machine} />
        ))}
      </ul>
    </section>
  );
}

/**
 * One machine's row, and the install it owns.
 *
 * Two presses on purpose. The first opens the confirm, which names the exact
 * command and the file it writes on *that* machine; the second runs it. A single
 * press that installs software on a remote host from a dashboard is a thing
 * nobody can undo from here.
 *
 * Exported because a machine's own `settings` tab on the machines page draws the
 * same row: one install control for one fact, in the two places a person looks
 * for it (the page's notice, and the machine it is about). It renders an `<li>`,
 * so both callers put it in a `<ul>`.
 */
export function PiAgentsMachineRow({ machine }: { machine: PiAudit }) {
  const install = useInstallPiAgents();
  const [confirming, setConfirming] = useState(false);

  // After the install the response carries the machine's own re-audit, so the
  // row flips to present immediately instead of waiting out the five-minute
  // read. A failed install leaves the status alone, which is what it is.
  const status: PiAuditStatus = install.data?.audit?.status ?? machine.status;
  const settingsPath = install.data?.audit?.settingsPath ?? machine.settingsPath ?? FALLBACK_SETTINGS;
  const failure = install.error instanceof Error ? install.error.message : null;

  return (
    <li className="border-b border-border/60 px-2.5 py-1.5 last:border-b-0" data-pi-audit={status}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-[0.625rem] text-foreground">{machine.label}</span>
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          — {sentenceFor(status, install.data?.audit ?? machine)}
        </span>
        {status === 'absent' && !confirming ? (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="inline-flex min-h-9 shrink-0 items-center rounded-md border border-border px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            install pi-agents
          </button>
        ) : null}
      </div>

      {/* Why it is not simply absent: the machine's own words, in the mono tier
          the rest of the UI uses for identifiers and paths. */}
      {status !== 'absent' && machine.error ? (
        <p className="mt-1 break-words font-mono text-[0.625rem] text-muted-foreground">{machine.error}</p>
      ) : null}

      {confirming ? (
        <div className="mt-1.5 rounded-sm border border-border bg-background px-2 py-1.5">
          <p className="text-xs text-muted-foreground">this runs, on {machine.label}:</p>
          <p className="mt-1 font-mono text-[0.625rem] text-foreground">{COMMAND}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            it writes <span className="font-mono text-[0.625rem]">{settingsPath}</span> on that machine,
            and every pi started there loads it from then on.
          </p>
          <div className="mt-1.5 flex items-center gap-1.5">
            <button
              type="button"
              disabled={install.isPending}
              onClick={() => {
                setConfirming(false);
                install.mutate({ machineId: machine.machineId, source: SOURCE });
              }}
              className="inline-flex min-h-9 items-center rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-50"
            >
              {install.isPending ? 'installing…' : `run ${COMMAND}`}
            </button>
            <button
              type="button"
              disabled={install.isPending}
              onClick={() => setConfirming(false)}
              className="inline-flex min-h-9 items-center rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              cancel
            </button>
          </div>
        </div>
      ) : null}

      {install.isPending ? (
        <p className="mt-1 text-xs text-muted-foreground" aria-busy="true">
          installing on {machine.label} — this downloads a package, so it can take a minute
        </p>
      ) : null}

      {/* The machine's output, verbatim, in its own scroll box: a summarised
          npm failure is a failure nobody can act on. */}
      {install.data ? (
        <>
          <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border bg-background px-2 py-1.5 font-mono text-[0.625rem] text-muted-foreground">
            {install.data.output.trim() || '(no output)'}
          </pre>
          <p className="mt-1 font-mono text-[0.625rem] text-muted-foreground">
            exit {install.data.exitCode ?? '—'} · {install.data.ok ? 'installed' : 'the command failed'}
          </p>
        </>
      ) : null}

      {failure ? <p className="mt-1 break-words text-xs text-destructive">{failure}</p> : null}
    </li>
  );
}

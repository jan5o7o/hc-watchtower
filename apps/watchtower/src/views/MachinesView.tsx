// MachinesView — the honest fleet view: machines → terminals.
//
// This replaces the old FleetView (machine → workspace → tab hierarchy) with the
// real model hc uses. Each machine has a list of terminals; there is no workspace
// or tab indirection. The old tree built one workspace/one tab per terminal with
// the same id at every level, which added complexity for no signal.
//
// Layout: a list of machine cards, each expanding to its terminal rows. No
// SplitPane, no tree widget, no indentation — just a disclosure list.
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ExternalLink,
  Info,
  RefreshCw,
  Settings2,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '../lib/utils';
import { formatAgo, useNow } from '../hooks/useFleet';
import { useLiveMachines, type CoreOnlyMachine, type LiveMachine, type LiveTerminal } from '../hooks/useLiveMachines';
import { useMachineColors } from '../hooks/useMachineColors';
import { usePiAudit } from '../hooks/usePiAudit';
import Collapsible from '../components/Collapsible';
import EditMachine from '../components/EditMachine';
import MachineDot from '../components/MachineDot';
import PiAgentsNotice, { PiAgentsMachineRow } from '../components/PiAgentsNotice';
import RegisterMachine from '../components/RegisterMachine';
import TabBar, { type TabItem } from '../components/TabBar';
import { MachineSkeletons } from '../components/Skeletons';
import { PageHeader } from '../components/shell/PageHeader';

// The payload's row names, spelled the way this view reads them. The types
// themselves live with the query (`hooks/useLiveMachines.ts`) because the same
// payload feeds the machine pickers — two declarations of it is what made the
// projects page crash on `for … of` over an object.
type TerminalRow = LiveTerminal;
type MachineRow = LiveMachine;

// ── helpers ───────────────────────────────────────────────────────────

/** Map hc terminal state to a dot class. */
function dotFor(state: string): string {
  if (state === 'live') return 'up';
  if (state === 'finished') return 'down';
  return 'unknown';
}

/** Machine state dot. Unreachable wins. */
function machineDot(machine: MachineRow): string {
  if (!machine.reachable) return 'down';
  const core = machine.core?.state;
  if (core === 'connected') return 'up';
  if (core === 'connecting') return 'starting';
  return 'unknown';
}

/** Pi status text, not just a colour. */
function statusLabel(status: { state: string } | null): string {
  const s = status?.state ?? 'unknown';
  if (s === 'blocked') return 'blocked · needs input';
  if (s === 'done') return 'done · unseen';
  return s;
}

/** Pi status → text colour class. */
function statusColor(state: string | null): string {
  const s = state ?? 'unknown';
  if (s === 'working') return 'text-warning';
  if (s === 'blocked') return 'text-destructive';
  if (s === 'done') return 'text-success';
  return 'text-muted-foreground';
}

// ── components ────────────────────────────────────────────────────────

const Dot = ({ state }: { state: string }) => (
  <span className={cn('dot', `dot-${state}`)} />
);

/**
 * Core-only warning bar: machines the core dials that this registry cannot label.
 *
 * It carries the control as well as the fact, because the fact is at the top of
 * the page and the machine's card can be several screens below it (`local` alone
 * holds fifty terminals). Each name is a button that opens that machine's card
 * on its `settings` tab — which is where the register form lives, and why the
 * card is opened by the view rather than by itself.
 */
function CoreOnlyBanner({
  coreOnly,
  onRegister,
}: {
  coreOnly: CoreOnlyMachine[];
  onRegister: (name: string) => void;
}) {
  if (coreOnly.length === 0) return null;
  return (
    <div className="mb-3 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5">
      <p className="text-xs text-foreground">
        the core dials {coreOnly.length === 1 ? 'a machine' : `${coreOnly.length} machines`} this
        registry does not know
      </p>
      <ul className="mt-1.5 flex flex-wrap gap-1.5">
        {coreOnly.map((m) => (
          <li key={m.name}>
            <button
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-warning/40 px-2 font-mono text-[0.625rem] text-foreground hover:bg-warning/15"
              data-action="register-discovered"
              onClick={() => onRegister(m.name)}
              title={`${m.name} · ${m.state} · v${m.version ?? '?'} — add it to machines.json and to the board`}
              type="button"
            >
              <span className="text-muted-foreground">register</span>
              {m.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One terminal row inside a machine card.
 */
function TerminalDetail({ terminal }: { terminal: TerminalRow }) {
  // Build the session link: /sessions/$id when no project, or
  // /projects/$projectId/sessions/$id when a project is attached.
  const sessionHref = terminal.session_id
    ? terminal.project_id
      ? `/projects/${encodeURIComponent(terminal.project_id)}/sessions/${encodeURIComponent(terminal.session_id)}`
      : `/sessions/${encodeURIComponent(terminal.session_id)}`
    : null;

  const cwdShort = terminal.cwd
    ? terminal.cwd.length > 50
      ? '…' + terminal.cwd.slice(-47)
      : terminal.cwd
    : null;

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-2.5 py-1.5 text-xs hover:bg-accent/30">
      {/* Address, mono */}
      <span className="font-mono text-foreground" title="terminal address">
        {terminal.address}
      </span>

      {/* A machine the core dials but `machines.json` has no row for: it is real,
          and the one thing to do about it is name it. */}
      {/* Name / agent */}
      <span className="text-muted-foreground">
        {terminal.name ?? terminal.agent ?? '—'}
      </span>

      {/* The program only when it is not pi: `pi` on almost every row is noise,
          and a bash/env terminal is the one you actually want to spot. */}
      {terminal.agent && terminal.agent !== 'pi' && terminal.agent !== terminal.name ? (
        <span className="font-mono text-[0.625rem] text-muted-foreground">({terminal.agent})</span>
      ) : null}

      {/* Cwd — truncated, full path in title */}
      {cwdShort ? (
        <span className="font-mono text-[0.625rem] text-muted-foreground truncate" title={terminal.cwd ?? undefined}>
          {cwdShort}
        </span>
      ) : null}

      {/* Status only when hc reported one: `hc ls` does not carry pi's status for
          every terminal, and "unknown" on twelve rows is worse than silence.
          Turn is the same: 0 means "has not had a turn", which is not news. */}
      {terminal.status?.state ? (
        <span className={cn('tabular-nums', statusColor(terminal.status.state))}>
          {statusLabel(terminal.status)}
        </span>
      ) : null}
      {terminal.turn ? (
        <span className="tabular-nums text-muted-foreground" title={`turn ${terminal.turn}`}>
          ·{terminal.turn}
        </span>
      ) : null}

      {/* Session link or "no session" */}
      {sessionHref ? (
        <a
          href={sessionHref}
          className="tabular-nums text-brand-light underline hover:text-brand"
          title="open session"
        >
          <ExternalLink size={11} className="inline" />
          session
        </a>
      ) : (
        <span className="text-muted-foreground">no session</span>
      )}
    </div>
  );
}

// ── one machine's three views ─────────────────────────────────────────

/**
 * What a machine card shows: the terminals the core has open, what the machine
 * *is*, and what this gateway can set about it.
 *
 * Three tabs and not one long body, because the card had grown three different
 * kinds of thing into one scroll: a setup form, a shell button, a terminal list
 * and an error block. `hc sessions` is the answer people open a machine for, so
 * it is the tab it arrives on; the other two are read when something is wrong or
 * when the machine is being set up.
 */
type MachineTab = 'sessions' | 'details' | 'settings';

/** The tab row, in reading order. `hc sessions` carries its count at the call site. */
const MACHINE_TABS: ReadonlyArray<TabItem & { id: MachineTab }> = [
  {
    id: 'sessions',
    label: 'hc sessions',
    icon: TerminalIcon,
    title: 'the terminals the core has open on this machine',
  },
  {
    id: 'details',
    label: 'details',
    icon: Info,
    title: 'what the core and this gateway know about the machine',
  },
  {
    id: 'settings',
    label: 'settings',
    icon: Settings2,
    title: 'what this gateway can set on this machine',
  },
];

/**
 * One fact: a label over its value on a phone, the two side by side from `sm`
 * up — the gateway page's `dl` grid, because a machine's facts are the same kind
 * of thing and a second shape would be a second reading habit.
 */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 sm:contents">
      <dt className="mb-1 text-muted-foreground sm:mb-0">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/**
 * `hc sessions` — the terminal list, and the two controls about terminals: open
 * a shell here, or register the machine so a session can be started at all.
 *
 * The unreachable block lives here rather than in `details` because this is the
 * tab that would have listed the terminals: a machine that is down is a machine
 * with no terminals to show, and the error is the answer to "where are they".
 */
function SessionsPanel({ machine, now }: { machine: MachineRow; now: number }) {
  const hasTerminals = machine.terminals.length > 0;

  return (
    <div>
      {/* Unreachable machine: show error and last seen */}
      {!machine.reachable ? (
        <div className="mb-2">
          <p className="break-words text-xs text-destructive">{machine.error ?? 'unreachable'}</p>
          <p className="text-xs text-muted-foreground">last seen {formatAgo(machine.last_seen, now)}</p>
        </div>
      ) : null}

      {/* A machine the core dials and no registry row names: its terminals are
          real, and the one thing to do about it is name it — in `settings`,
          which is where the form lives. */}
      {machine.registry === false ? (
        <p className="mb-2 text-xs text-muted-foreground">
          the core dials this machine and this gateway has no row for it — its terminals are real,
          but nothing can be started here until it is registered in{' '}
          <span className="text-foreground">settings</span>
        </p>
      ) : null}

      {machine.reachable && machine.registry ? (
        <NewTerminal machineId={machine.id} label={machine.label} />
      ) : null}

      {/* Terminal list */}
      {machine.reachable && hasTerminals ? (
        <div className="flex flex-col gap-1">
          {machine.terminals.map((terminal) => (
            <TerminalDetail key={terminal.address} terminal={terminal} />
          ))}
        </div>
      ) : null}

      {/* Reachable but no terminals */}
      {machine.reachable && !hasTerminals ? (
        <p className="text-xs text-muted-foreground">no terminals</p>
      ) : null}
    </div>
  );
}

/**
 * `details` — what the machine *is*, with the two connections kept apart.
 *
 * `hc machine add` and the gateway's own ssh are different links (the core dials
 * with its own master; the gateway spawns `ssh` per read as its own user), and a
 * machine can have one and not the other — a live terminal with an empty chat is
 * what that looks like. So the core's target and this gateway's target are two
 * rows, not one, and the board's id is a third thing again: the spelling projects
 * and cards use.
 */
function DetailsPanel({ machine, now }: { machine: MachineRow; now: number }) {
  const core = machine.core;
  const status = machine.reachable
    ? core
      ? `connected${core.version ? ` · v${core.version}` : ''}`
      : 'the core’s own host'
    : (machine.error ?? 'unreachable');

  return (
    <dl className="grid grid-cols-1 gap-y-2 text-xs sm:grid-cols-2 sm:gap-y-1.5">
      <Fact label="state">
        <span className="flex items-center gap-1.5">
          <Dot state={machineDot(machine)} />
          <span className={machine.reachable ? undefined : 'text-destructive'}>{status}</span>
        </span>
      </Fact>

      <Fact label="hc machine">
        {machine.core_name ? (
          <span className="font-mono">{machine.core_name}</span>
        ) : (
          <span className="text-muted-foreground">this host — the core runs here</span>
        )}
      </Fact>

      <Fact label="hc dials">
        {core?.target ? (
          <span className="block truncate font-mono" title={core.target}>
            {core.target}
            {core.via ? ' · through another machine' : ''}
            {core.temporary ? ' · temporary' : ''}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </Fact>

      <Fact label="this gateway's ssh">
        {machine.target ? (
          <span className="block truncate font-mono" title={machine.target}>
            {machine.target}
          </span>
        ) : (
          <span className="text-muted-foreground">
            none — file reads, transcripts and the model list need one
            <span className="block font-mono text-[0.625rem]">docs/machine-access.md</span>
          </span>
        )}
      </Fact>

      <Fact label="board machine id">
        {machine.store_id ? (
          <span className="font-mono">{machine.store_id}</span>
        ) : (
          <span className="text-muted-foreground">not on the board — no project can be placed here</span>
        )}
      </Fact>

      <Fact label="terminals">
        <span className="tabular-nums">{machine.terminal_count} live</span>
      </Fact>

      <Fact label="last seen">
        <span className="tabular-nums">{formatAgo(machine.last_seen, now)}</span>
      </Fact>

      {machine.notes ? (
        <div className="min-w-0 sm:col-span-2">
          <dt className="mb-1 text-muted-foreground">notes</dt>
          <dd className="text-muted-foreground">{machine.notes}</dd>
        </div>
      ) : null}
    </dl>
  );
}

/** The register form, opened by default: reaching a core-only machine's settings
 *  is a request to give it a row, and a form behind one more press would ask
 *  twice for the same decision. Cancel falls back to the form's own button. */
function RegisterSection({ machine }: { machine: MachineRow }) {
  const [open, setOpen] = useState(true);
  return (
    <RegisterMachine
      name={machine.core_name ?? machine.label}
      target={machine.target}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

/**
 * `settings` — the two things this gateway can set on a machine, and what it has
 * on record about the rest.
 *
 * A registered machine's ssh target and board id are editable here: they used to
 * be written once at registration, so a typo meant a line of `machines.json` and
 * a restart. The edit goes through `PATCH /api/machines/:id`, which rewrites the
 * file and then the cache row, and the fleet is reloaded from what the gateway
 * now reads. What else is here to act on: `pi-agents`, which is a per-machine
 * install and the only software this app will ever put on a host — the same row,
 * and the same two presses, as the page's own notice.
 */
function SettingsPanel({ machine }: { machine: MachineRow }) {
  const audit = usePiAudit();
  const [editing, setEditing] = useState(false);
  const row = audit.data?.find((candidate) => candidate.machineId === machine.id) ?? null;

  return (
    <div className="flex flex-col gap-3">
      {machine.registry === false ? <RegisterSection machine={machine} /> : null}

      <section aria-label="pi-agents">
        <p className="mb-1 font-mono text-[0.625rem] text-muted-foreground">
          pi-agents — sub-agents on this machine
        </p>
        {row ? (
          <ul className="overflow-hidden rounded-md border border-border bg-card">
            <PiAgentsMachineRow machine={row} />
          </ul>
        ) : null}
        {/* Three reasons kept apart: in flight is not "cannot check", and "cannot
            check" is not "not installed" (the page's notice draws the same line). */}
        {!row && audit.isPending ? (
          <p className="text-xs text-muted-foreground" aria-busy="true">
            checking…
          </p>
        ) : null}
        {!row && audit.isError ? (
          <p className="text-xs text-muted-foreground">
            cannot check for pi-agents — the gateway did not answer
          </p>
        ) : null}
        {!row && audit.data && !audit.isError ? (
          <p className="text-xs text-muted-foreground">
            not in the audit — a machine with no registry row cannot be checked
          </p>
        ) : null}
      </section>

      {machine.registry ? (
        <section aria-label="registry">
          <p className="mb-1 font-mono text-[0.625rem] text-muted-foreground">
            registry — this gateway's machines.json, written by the gateway
          </p>
          <dl className="grid grid-cols-1 gap-y-2 text-xs sm:grid-cols-2 sm:gap-y-1.5">
            <Fact label="label">
              <span className="break-words">{machine.label}</span>
            </Fact>
            <Fact label="id">
              <span className="font-mono">{machine.id}</span>
            </Fact>
            <Fact label="ssh target">
              {machine.target ? (
                <span className="block truncate font-mono" title={machine.target}>
                  {machine.target}
                </span>
              ) : (
                <span className="text-muted-foreground">none — reached through the core only</span>
              )}
            </Fact>
            <Fact label="board machine id">
              {machine.store_id ? (
                <span className="font-mono">{machine.store_id}</span>
              ) : (
                <span className="text-muted-foreground">none</span>
              )}
            </Fact>
          </dl>
          <EditMachine
            id={machine.id}
            target={machine.target}
            storeId={machine.store_id}
            open={editing}
            onOpenChange={setEditing}
          />
        </section>
      ) : null}
    </div>
  );
}

/**
 * A machine card: header (dot, label, hc state, terminal count), and —
 * when opened — the tabs `hc sessions` · `details` · `settings`.
 *
 * The disclosure is the app's one `Collapsible` — the custodian log's Q and A
 * row, a closed session's log — so the chevron sits on the *left* with the same
 * spring rotate and the same height animation. The card used to carry a
 * bespoke expando: its own blue-grey triangle, on the right, with its own
 * `expanded` set held by the view. A person reads "this row opens" from where
 * the chevron is, and one page putting it somewhere else makes the two pages
 * look like two apps.
 *
 * **Closed by default, and the view owns that.** A fleet of five machines with
 * one holding fifty terminals had every card open, so the page opened with a
 * wall of rows and the machine you wanted was somewhere in the middle of it. A
 * closed card is a list of machines — the thing the page is a list of — and the
 * one you open is the one you came for. The state lives in `MachinesView` rather
 * than in each `Collapsible` because the core-only banner has to open a card on
 * a specific tab, which an uncontrolled row cannot do; keying it by machine id
 * keeps every row exactly as it was across a 15 s poll, which is what the
 * old `defaultOpen` + `key` pair was for.
 */
function MachineCard({
  machine,
  color,
  now,
  open,
  onOpenChange,
  tab,
  onTabChange,
}: {
  machine: MachineRow;
  /** The machine's identity colour; null only while the fleet read is in flight. */
  color: string | null;
  now: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: MachineTab;
  onTabChange: (tab: MachineTab) => void;
}) {
  const state = machineDot(machine);
  const tabs: TabItem[] = MACHINE_TABS.map((item) =>
    item.id === 'sessions' ? { ...item, count: machine.terminal_count } : item,
  );

  return (
    <Collapsible
      className="rounded-lg border border-border bg-card"
      // 36px — the house row height, shared with the machine rail.
      rowClassName="min-h-9 gap-2 px-3 py-2"
      label={
        <span className="flex min-w-0 items-center gap-2">
          {/* Identity, then a state mark only when the state is news. A healthy
              machine's state is already spelled out on the right
              (`connected·v0.1.17`), and two dots on one row say neither thing
              clearly. `unknown` is not news either on this page: it is the core's
              own host (`local`, which has no core state line and is by definition
              answering) — the dot that meant that was a grey mark on the one
              machine nobody had a question about. Down and starting are the
              states a person acts on, so those keep their dot beside the colour:
              the colour is still which machine this is, and the red/amber is why
              its terminals are missing. */}
          <MachineDot color={color} label={machine.label} />
          {state === 'down' || state === 'starting' ? <Dot state={state} /> : null}
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {machine.label}
          </span>
        </span>
      }
      onOpenChange={onOpenChange}
      open={open}
      trailing={
        <span className="flex shrink-0 items-center gap-2">
          {/* hc state + version */}
          {machine.core ? (
            <span className="font-mono text-[0.625rem] text-muted-foreground">
              {machine.core.state}
              {machine.core.version ? `·v${machine.core.version}` : ''}
            </span>
          ) : null}
          {/* A machine the core dials that this registry cannot label: it is real,
              and the one thing to do about it is name it — the control for that
              is the `settings` tab, because the row itself is a button and a
              button inside it would be a button in a button. */}
          {machine.registry === false ? (
            <span className="rounded-full border border-warning/50 px-1.5 font-mono text-[0.625rem] state-ink-pending">
              register me
            </span>
          ) : null}
          {/* Terminal count */}
          <span className="tabular-nums text-[0.625rem] text-muted-foreground">
            {machine.terminal_count}t
          </span>
        </span>
      }
    >
      <div className="border-t border-border/60 px-3 pb-2 pt-1">
        <TabBar
          className="mb-2"
          items={tabs}
          label={`${machine.label} views`}
          onChange={(id) => onTabChange(id as MachineTab)}
          value={tab}
        />
        {/* One panel at a time, and only the open card's are mounted: a closed
            card asks nothing of the audit or the fleet beyond what the list
            already holds. Tab state is the card's, so switching tabs does not
            throw away a half-typed register form or a shell's cwd. */}
        {tab === 'sessions' ? <SessionsPanel machine={machine} now={now} /> : null}
        {tab === 'details' ? <DetailsPanel machine={machine} now={now} /> : null}
        {tab === 'settings' ? <SettingsPanel machine={machine} /> : null}
      </div>
    </Collapsible>
  );
}

// ── view ──────────────────────────────────────────────────────────────

/**
 * Open a shell on this machine.
 *
 * A terminal session is the same row as an agent session — same attach path,
 * same close/kill, listed in the same place — but it runs `bash` instead of pi:
 * no model, no transcript, no tokens. "Leave a shell running on machine-a" is a
 * thing you do from a phone, and it should not need an agent to hold it.
 */
function NewTerminal({ machineId, label }: { machineId: string; label: string }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [cwd, setCwd] = useState('~');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          machineId,
          name: `term-${Math.random().toString(36).slice(2, 6)}`,
          cwd: cwd.trim() || '~',
          kind: 'terminal',
        }),
      });
      const body = (await res.json()) as { ok?: boolean; session?: { id: string }; error?: string };
      if (!res.ok || !body.ok || !body.session) {
        setError(body.error ?? `could not open a terminal on ${label}`);
        return;
      }
      await client.invalidateQueries({ queryKey: ['sessions'] });
      await navigate({ to: '/sessions/$sessionId', params: { sessionId: body.session.id } });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-2">
      {open ? (
        <form
          className="flex flex-wrap items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <span className="font-mono text-[0.625rem] text-muted-foreground">cwd</span>
          <input
            autoFocus
            value={cwd}
            onChange={(event) => setCwd(event.target.value)}
            placeholder="~"
            className="min-h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-[0.6875rem]"
          />
          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-8 items-center rounded-md border border-border px-2 text-[0.6875rem] hover:bg-accent disabled:opacity-50"
          >
            {busy ? 'opening…' : 'open shell'}
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="text-[0.6875rem] text-muted-foreground hover:text-foreground"
          >
            cancel
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[0.6875rem] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <TerminalIcon size={11} /> shell
        </button>
      )}
      {error ? <p className="mt-1 text-[0.6875rem] text-destructive">{error}</p> : null}
    </div>
  );
}

export default function MachinesView() {
  const live = useLiveMachines();
  // The same colours a project row draws, from the same payload (`lib/machineColor.ts`).
  const colors = useMachineColors();
  const now = useNow();
  // Which cards are open, and what each is showing, keyed by registry id (or
  // `core:<name>` for a machine with no row). The view owns both because the
  // core-only banner has to open one card on one tab; every other row keeps
  // exactly what it had across the 15 s poll, because the state is keyed and the
  // card is not remounted.
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const [tabs, setTabs] = useState<Record<string, MachineTab>>({});

  const data = live.data;
  const machines = data?.machines ?? [];
  const coreOnly = data?.core_only ?? [];
  const reachable = machines.filter((m) => m.reachable).length;

  /**
   * The banner's register button: open that machine's card on its `settings`
   * tab, where the form is, and scroll to it. The card can be several screens
   * below the banner — `local` alone lists fifty terminals — and a button that
   * says `register` has to land on the form.
   */
  const openSettings = (coreName: string) => {
    const machine = machines.find((candidate) => (candidate.core_name ?? candidate.id) === coreName);
    if (!machine) return;
    setOpenIds((prev) => ({ ...prev, [machine.id]: true }));
    setTabs((prev) => ({ ...prev, [machine.id]: 'settings' }));
    requestAnimationFrame(() => {
      document
        .querySelector(`[data-machine-card="${CSS.escape(coreName)}"]`)
        ?.scrollIntoView({ block: 'center' });
    });
  };

  return (
    <section className="pb-8">
      {/* The title comes first. A page's own name is where a person starts
          reading, and a notice above it pushed the heading down the screen —
          the two banners are *about* this fleet, so they sit under it, in the
          place every other view puts its banners (see ProjectsView). */}
      <PageHeader
        title="Machines"
        subtitle="terminals · every hc terminal in the fleet"
        className="mb-1"
      />

      <CoreOnlyBanner coreOnly={coreOnly} onRegister={openSettings} />
      {/* Machines, not the whole fleet: a machine with no `pi-agents` is a
          terminal that cannot spawn a sub-agent, and nothing else in this view
          can say so (hc reports programs, not installs). */}
      <PiAgentsNotice />

      {/* The fleet's numbers, as a block of their own under the title — not a
          right-aligned header action. It is the first thing a person reads the
          page for, and it is about the whole page, so it sits where the title
          block's own subtitle would, on the left. */}
      {data ? (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="tabular-nums">
            <span className={cn(reachable < machines.length && 'text-destructive')}>
              {reachable}/{machines.length}
            </span>{' '}
            reachable
          </span>
          <span className="tabular-nums">
            {machines.reduce((n, m) => n + m.terminal_count, 0)} terminals
          </span>
          <span className="tabular-nums">
            updated {formatAgo(live.dataUpdatedAt ?? null, now)}
            {live.isFetching && !live.isPending ? ' ·' : ''}
          </span>
        </div>
      ) : null}

      {/* The list's placeholder is the shape of the list: one card per machine,
          open, with its header row and a couple of terminal rows — not a line of
          text where the fleet will be. */}
      {live.isPending ? <MachineSkeletons /> : null}

      {live.isError && !live.isPending ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-3">
          <p className="flex items-center gap-2 text-xs font-medium text-destructive">
            <AlertTriangle aria-hidden="true" size={14} />
            machines request failed
          </p>
          <p className="mt-1 break-words text-xs text-muted-foreground">
            {String(live.error)}
          </p>
          <button
            className="mt-2 inline-flex min-h-10 items-center gap-1.5 rounded-md border border-border px-3 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => void live.refetch()}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={13} />
            retry
          </button>
        </div>
      ) : null}

      {data && machines.length === 0 ? (
        <p className="rounded-lg border border-border bg-card px-3 py-4 text-sm text-muted-foreground">
          no machines registered
        </p>
      ) : null}

      {data && machines.length > 0 ? (
        <div className="flex flex-col gap-2">
          {machines.map((machine) => {
            // The core's name is what the form sends and what the banner
            // addresses; a registry row's label is a display string.
            const coreName = machine.core_name ?? machine.id;
            return (
              // `key` is the machine's stable instance (a poll never remounts a
              // row mid-read); the wrapper is the banner's scroll target.
              <div data-machine-card={coreName} key={machine.id}>
                <MachineCard
                  machine={machine}
                  color={colors.colorFor(machine.id)}
                  now={now}
                  open={openIds[machine.id] ?? false}
                  onOpenChange={(next) =>
                    setOpenIds((prev) => ({ ...prev, [machine.id]: next }))
                  }
                  tab={tabs[machine.id] ?? 'sessions'}
                  onTabChange={(next) => setTabs((prev) => ({ ...prev, [machine.id]: next }))}
                />
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
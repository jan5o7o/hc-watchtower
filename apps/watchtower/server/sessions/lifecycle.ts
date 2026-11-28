// Layer 2d — session lifecycle.
//
// An app session is a named herdr **workspace** holding one pi agent. The
// lifecycle has to survive the fact that creating one spans three round trips
// to a possibly-remote machine, any of which can fail:
//
// An app session is a named hc **terminal** holding one pi process. hc has no
// workspaces or tabs, so the terminal address (``t7``, ``mini/t7``) is stored in
// all three columns: it is the only durable handle there is.
//
//   pending ──hc run --bg … pi──▶ running ──hc kill──▶ closed
//      │                              │
//      └──── reconcile from hc ls ────┘
//
// Two rules make it recoverable rather than merely optimistic:
//
//   * The row is written **before** the remote call, so a crash mid-create
//     leaves something to reconcile instead of a terminal nobody tracks.
//   * The durable identity is the pi **session path**, not the terminal name or
//     address. A terminal that dies takes its address with it; the transcript
//     outlives it. hc cannot report the path (it knows programs, not pi), so the
//     gateway finds it from pi's own layout (`sessions/discovery.ts`).
import { randomUUID } from 'node:crypto';
import { db, findWorktreeByPath, listMachines, type MachineRow } from '../db';
import {
  expandHome,
  getTerminal,
  isDirectory,
  listFleet,
  piCommand,
  resolvePath,
  runHcText,
  runHc,
  statusOf,
  type Terminal,
} from '../fleet/hc';
import { agentNameFor, sessionTitle, terminalName } from './name';
import { DISCOVER_SCRIPT, parseDiscovery, pickTranscript } from './discovery';
import { readTranscript } from './transcript';
import { parseStoredUsage, readUsage, type RunUsage } from './usage';

export type SessionState = 'pending' | 'created' | 'running' | 'failed' | 'closed';

export interface SessionRecord {
  id: string;
  machine_id: string;
  workspace_id: string | null;
  tab_id: string | null;
  pane_id: string | null;
  agent_name: string | null;
  /** `pi` or `terminal`; see the column note in db.ts. */
  kind?: string | null;
  session_path: string | null;
  state: SessionState;
  state_seq: number | null;
  title: string | null;
  error: string | null;
  /** The watchtower project this session belongs to; null = direct session. */
  project_id: string | null;
  project_name: string | null;
  /** The worktree its cwd matched at create time, if any; see the column note. */
  worktree_id?: string | null;
  /** That worktree's branch, as a snapshot — the row itself may be removed. */
  worktree_branch?: string | null;
  /** 1 once a transcript read has returned messages; see the column note in db.ts. */
  messages_seen?: number | null;
  /** What the run cost, as the JSON `sessions/usage.ts` writes; see db.ts. */
  usage_json?: string | null;
  usage_at?: number | null;
  /** hc's turn counter when `usage_json` was read (null when read without one). */
  usage_turn?: number | null;
  created_at: number | null;
  last_seen: number | null;
}

/**
 * The name hc is given: derived from whatever the person typed (see
 * `sessions/name.ts` — spaces, punctuation and case are slugged there, because
 * a terminal name is an identifier and a session name is not).
 */
export { agentNameFor };

function getSession(id: string): SessionRecord | undefined {
  return db.query<SessionRecord, [string]>('SELECT * FROM session WHERE id = ?').get(id) ?? undefined;
}

export function listSessions(): SessionRecord[] {
  return db
    .query<SessionRecord, []>('SELECT * FROM session ORDER BY created_at DESC')
    .all();
}

function update(id: string, patch: Partial<SessionRecord>): void {
  const fields = Object.keys(patch);
  if (fields.length === 0) return;
  const assignments = fields.map((f) => `${f} = $${f}`).join(', ');
  const values: Record<string, unknown> = { $id: id };
  for (const f of fields) values[`$${f}`] = (patch as Record<string, unknown>)[f];
  db.run(`UPDATE session SET ${assignments} WHERE id = $id`, values as never);
}

/**
 * The warning a session carries while herdr has not reported its transcript yet.
 *
 * Exported because `reconcile()` has to be able to keep *saying* it. It used to
 * write `error: null` unconditionally, which wiped this warning seconds after
 * creation and left a session that looked healthily `running` while its chat
 * panel could never fill — a link failure that presented as silence (the local
 * herdr->pi integration was outdated and reported no `agent_session` at all).
 */
/**
 * The real failure: a turn ran, and still no transcript was reported. A session
 * that has not had its first message yet is *not* this — pi creates the JSONL
 * when there is something to write, so "no path" is its normal starting state
 * and must not be shown as an error.
 */
export const NO_SESSION_PATH_WARNING =
  'the agent has run, but no transcript was reported — is pi writing a session file under ~/.pi/agent/sessions on that machine?';

/** What hc says a terminal is, reduced to the fields this decides on. */
export interface TerminalFacts {
  state: string;
  exit_code?: number | null;
  signal?: number | null;
  turn?: number;
}

/**
 * What a session row *is*, given its terminal — the one rule `reconcileSessions`
 * applies, as a pure function so the branches can be pinned without hc.
 *
 * The interesting case is a program that has **finished**. A shell, or a pi that
 * exited 0, is a record: `closed`, and its transcript is what it left. An
 * *agent* that was killed or exited non-zero is `failed`, with the code as the
 * reason — because that is a sentence a person can act on, and `closed` would
 * read as a normal end to a run that never began. `exit 127` in 32 ms is exactly
 * that: pi's `#!/usr/bin/env node` with no node on the PATH.
 */
export function settledRow(
  row: { kind?: string | null; session_path?: string | null },
  terminal: TerminalFacts,
): { state: 'running' | 'failed' | 'closed'; error: string | null } {
  if (terminal.state === 'finished') {
    const killed = terminal.signal !== null && terminal.signal !== undefined;
    const code = terminal.exit_code ?? null;
    const broken = row.kind !== 'terminal' && (killed || (code !== null && code !== 0));
    if (broken) {
      const why = killed
        ? `the agent process was killed by signal ${terminal.signal}`
        : `the agent process exited with code ${code}`;
      const first =
        (terminal.turn ?? 0) === 0 ? ' before its first turn (it could not start)' : '';
      return { state: 'failed', error: `${why}${first}` };
    }
    return { state: 'closed', error: null };
  }

  // A live terminal without a transcript path is only a fault once a *turn* has
  // happened: pi writes its JSONL on the first message, so a brand-new session
  // having no path is normal. A shell has no transcript to report, ever.
  const ran = row.kind !== 'terminal' && (terminal.turn ?? 0) > 0;
  const error = row.session_path || !ran ? null : NO_SESSION_PATH_WARNING;
  return { state: 'running', error };
}

export interface CreateResult {
  ok: boolean;
  session?: SessionRecord;
  error?: string;
  /** Present on a prompt: the agent status the CLI reported after delivery. */
  agentStatus?: string;
}

/**
 * The random tail of an assigned terminal name (`sessions/name.ts` →
 * `terminalName`).
 *
 * Four characters of `[a-z0-9]` — 1.7 M combinations, drawn from the OS pool, and
 * never derived from a title: two gateways sharing one fleet must not compose
 * the same name for their own rows, and a name that comes from a title does.
 */
function randomTag(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomUUID().replace(/-/g, '');
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    const byte = Number.parseInt(bytes.slice(i * 2, i * 2 + 2), 16);
    out += alphabet[byte % alphabet.length];
  }
  return out;
}

/**
 * A row's own sqlite number.
 *
 * Not a cache column: the implicit rowid is the id a person can quote and it is
 * already in every row, old ones included. It is what makes the assigned
 * terminal name (`wt-<this>-<tag>`) traceable back to a session.
 */
function sessionSeq(id: string): number {
  const row = db.query<{ seq: number }, [string]>('SELECT rowid AS seq FROM session WHERE id = ?').get(id);
  return row?.seq ?? 0;
}

/**
 * Creates the workspace, starts pi in it, and records the session path.
 *
 * A failure after the workspace exists does **not** roll it back: the row moves
 * to `failed` with the reason, keeping the real workspace discoverable and
 * closable rather than orphaned. `reconcile()` can then adopt or finalise it.
 */
export async function createSession(input: {
  machineId: string;
  name: string;
  cwd?: string;
  label?: string;
  /** Set when the session is started from a project; omitted for a direct one. */
  projectId?: string | null;
  projectName?: string | null;
  /** Terminal sessions run a shell: no model, no transcript, no tokens. */
  kind?: 'pi' | 'terminal';
  /**
   * The hc terminal name, when the caller needs it *before* the create.
   *
   * A card's run is the one caller that does: the board joins a run started by
   * another instance back to its card by the terminal's name, so that name has
   * to be a function of the card (`agentNameFor(card)` in `main.ts`). Everything
   * else leaves it out and gets the assigned `wt-<rowid>-<tag>`, which cannot
   * collide with anything a person or another gateway named.
   */
  hcName?: string;
  /**
   * Text appended to pi's system prompt for this session (`--append-system-prompt`).
   *
   * The project brief lives here rather than in a first message: a card's run
   * needs a user turn to act on, but a session a person opened is *waiting for
   * that person* — a context message would make pi answer "understood", spend a
   * turn and a model call, and put a fake exchange at the top of the transcript.
   * A prompt append is context, so it costs nothing and stays in force for the
   * whole session.
   */
  systemBrief?: string | null;
}): Promise<CreateResult> {
  const machine = listMachines().find((m) => m.id === input.machineId && m.enabled === 1);
  if (!machine) return { ok: false, error: `unknown or disabled machine: ${input.machineId}` };

  // The title keeps the spaces: the name field takes a phrase ("fix the login
  // redirect"), and that phrase is a *label* — the terminal's own name is
  // assigned below, so two sessions called "tweak" are still two terminals.
  const label = sessionTitle(input.label ?? '') || sessionTitle(input.name) || input.name.trim();

  // `~` is expanded on the machine, not here, and a missing directory is named as
  // such: `hc run --cwd` reports a bad cwd against the *program*, which reads as
  // "cannot start /usr/bin/env" and sends you looking in the wrong place.
  let cwd: string | undefined;
  const asked = input.cwd?.trim();
  if (asked) {
    const expanded = await expandHome(machine.hc_name, asked);
    if (!expanded) {
      return { ok: false, error: `could not resolve "${asked}" on ${machine.label}` };
    }
    if (!(await isDirectory(machine.hc_name, expanded))) {
      return { ok: false, error: `no such directory on ${machine.label}: ${expanded}` };
    }
    cwd = expanded;
  }

  // Written first, so a crash mid-create leaves a reconcilable row. The row's
  // number is part of its terminal name, which is why the insert comes before
  // the name: `wt-<rowid>-<tag>` says which app session owns that terminal, and
  // a name computed from a title says nothing (and can be taken).
  const id = randomUUID();
  const kind = input.kind === 'terminal' ? 'terminal' : 'pi';
  // Where this session is, when that place is a worktree this gateway cut: a
  // session in its own checkout says so on its row, so the list can label it and
  // the worktree panel can count it. Resolved here rather than passed in, because
  // the caller does not always know (a bookmark, a script, another route) and the
  // cwd is the fact — one lookup, no new argument to keep in step.
  const worktree = cwd ? findWorktreeByPath(machine.id, cwd) : null;
  db.run(
    `INSERT INTO session
       (id, machine_id, agent_name, kind, state, created_at, last_seen, title, project_id, project_name,
        worktree_id, worktree_branch)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      machine.id,
      input.hcName ?? null,
      kind,
      Date.now(),
      Date.now(),
      label,
      input.projectId?.trim() || null,
      input.projectName?.trim() || null,
      worktree?.id ?? null,
      worktree?.branch ?? null,
    ],
  );
  const agentName = input.hcName ?? terminalName(sessionSeq(id), randomTag());
  if (agentName !== input.hcName) db.run('UPDATE session SET agent_name = ? WHERE id = ?', [agentName, id]);

  // An assigned name cannot clash; one the caller chose can (`name_taken` from
  // hc would arrive after the row exists, which is a worse failure to explain).
  if (input.hcName) {
    const clash = db
      .query<{ id: string }, [string, string, string]>(
        "SELECT id FROM session WHERE machine_id = ? AND agent_name = ? AND state NOT IN ('closed','failed') AND id != ?",
      )
      .get(machine.id, agentName, id);
    if (clash) {
      update(id, { state: 'failed', error: `a tracked session named "${agentName}" already exists on ${machine.label}` });
      return { ok: false, error: `a tracked session named "${agentName}" already exists on ${machine.label}` };
    }
  }

  // One call starts pi in a terminal that outlives this request, with no parent
  // so it does not end with the gateway and with a name an operator recognises.
  const started = await runHc<{ address: string }>(
    [
      'run',
      '--bg',
      '--json',
      '--no-parent',
      '--name',
      agentName,
      ...(label ? ['--label', `watchtower-session=${label}`] : []),
      ...(cwd ? ['--cwd', cwd] : []),
      ...(machine.hc_name ? ['--on', machine.hc_name] : []),
      '--',
      // A terminal session is the machine's own shell: same login PATH, no
      // model and no transcript. `-l` so it reads the profile a person would.
      // pi is the absolute path + login PATH for the same reason (see piCommand).
      // Absolute `env`: the core resolves argv[0] against its own PATH, and a
      // terminal session was the first caller to ask for `env` by name from a
      // service context (measured: `cannot start "env"`). An absolute path is
      // the same fix the pi path already applies to its binary.
      ...(kind === 'terminal'
        ? ['/usr/bin/env', `PATH=${(await resolvePath(machine.hc_name)) ?? '/usr/bin:/bin'}`, '/bin/bash', '-l']
        : // The session's own uuid *is* pi's session id. That is the whole fix
          // for a transcript attached to the wrong chat: pi names its JSONL
          // `<timestamp>_<id>.jsonl` and records the id in the file, so the file
          // is identified rather than guessed (see `sessions/discovery.ts`).
          // A shell gets no id: a shell has no transcript at all.
          await piCommand(machine.hc_name, [
            '--session-id',
            id,
            ...(input.systemBrief ? ['--append-system-prompt', input.systemBrief] : []),
          ])),
    ],
    120_000,
  );
  if (!started.ok) {
    update(id, { state: 'failed', error: `hc run failed: ${started.error}` });
    return { ok: false, error: started.error, session: getSession(id) };
  }

  const address = started.data.address;
  update(id, {
    workspace_id: address,
    tab_id: address,
    pane_id: address,
    kind,
    state: 'running',
    last_seen: Date.now(),
    // hc knows the program, not pi's transcript, and pi writes its JSONL on the
    // first message — so a brand-new session has no path and that is normal.
    // The path is discovered from pi's own layout; only a *turn* without a path
    // is a fault (see reconcileSessions).
    error: null,
  });
  return { ok: true, session: getSession(id) };
}

/**
 * Re-reads machines and repairs the local view of every session.
 *
 * Matching is by `pane_id`, because that is what survives in a snapshot: an
 * agent that is gone takes its name with it, but a pane that is gone is
 * observable. A pane that is still there re-adopts the session path, which is
 * what repairs a half-created session after a restart.
 *
 * `--all` on purpose: a terminal that has *finished* is the case this has to get
 * right, and without it the read simply does not contain one — a pi that died on
 * its first line stayed `running` for as long as the process served (measured:
 * exit 127 in 32 ms, the row live and the chat saying "attach failed").
 */
export async function reconcileSessions(): Promise<{ checked: number; changed: number }> {
  const sessions = listSessions().filter((s) => s.state !== 'closed');
  if (sessions.length === 0) return { checked: 0, changed: 0 };

  const byMachine = new Map<string, SessionRecord[]>();
  for (const session of sessions) {
    const list = byMachine.get(session.machine_id) ?? [];
    list.push(session);
    byMachine.set(session.machine_id, list);
  }

  // One call tells us every terminal on every machine, finished ones included.
  const fleet = await listFleet(true);
  if (!fleet.ok) return { checked: sessions.length, changed: 0 }; // core unreachable: leave rows untouched
  const terminals = new Map(fleet.data.terminals.map((terminal) => [terminal.address, terminal]));

  let changed = 0;
  for (const row of sessions) {
    const terminal = row.pane_id ? terminals.get(row.pane_id) : undefined;
    if (terminal) {
      const settled = settledRow(row, terminal);
      if (settled.state === 'closed' && row.state !== 'closed') {
        // Read the run's cost while its transcript is still on that machine and
        // this process still knows where it is.
        await sessionUsage(row.id, { refresh: true });
      }
      if (row.state !== settled.state || row.error !== settled.error) changed += 1;
      update(row.id, { ...settled, last_seen: Date.now() });
    } else if (row.state === 'pending') {
      // Written before the remote call and still pending: the process died
      // mid-create, and there is no terminal to adopt. `failed` with a reason is
      // honest; `closed` would read as "it ran and was stopped".
      update(row.id, { state: 'failed', error: 'create never completed (no terminal was recorded)' });
      changed += 1;
    } else if (row.state === 'running' || row.state === 'created') {
      // The terminal is gone: the session ended. Keep the row (and its transcript
      // path) so history survives, but stop tracking it as live.
      update(row.id, { state: 'closed', last_seen: Date.now() });
      // Read the run's cost while its transcript is still on that machine and
      // this process still knows where it is. `refresh` because the totals of the
      // last turn are the ones that matter and the stored copy may predate it.
      await sessionUsage(row.id, { refresh: true });
      changed += 1;
    }
    // `failed` rows are left exactly as they failed: the reason is what makes
    // them actionable, and reconcile has nothing better to say about them.
  }
  return { checked: sessions.length, changed };
}

/** Closes a session's workspace on its machine, then marks the row closed. */
export async function closeSession(id: string): Promise<CreateResult> {
  const session = getSession(id);
  if (!session) return { ok: false, error: 'unknown session' };
  const machine = listMachines().find((m) => m.id === session.machine_id);
  if (!machine) return { ok: false, error: 'unknown machine' };

  if (session.pane_id) {
    // Closing a session means closing it in hc too: kill the program, then
    // remove the terminal. Leaving a finished terminal behind made "closed" a
    // private opinion of this app — `hc ls --all` still listed it, and a new
    // session with the same name would have had to step around it.
    const closed = await runHc<unknown>(['kill', session.pane_id, '--json'], 60_000);
    if (!closed.ok && closed.kind !== 'not_found') {
      update(id, { error: `hc kill failed: ${closed.error}` });
      return { ok: false, error: closed.error, session: getSession(id) };
    }
    // Removal is best-effort: a terminal hc already forgot is not a failure,
    // and the row below still records that this session was closed.
    await runHc<unknown>(['rm', session.pane_id, '--json'], 30_000);
  }
  update(id, { state: 'closed', last_seen: Date.now(), error: null });
  // The last look at a run's cost, and the last moment anything here is looking:
  // `refresh` re-reads the transcript so the final turn's tokens and money are
  // the recorded ones, not the totals from the previous board poll. Best effort
  // by construction — a kill that still succeeded must not fail the close because
  // an ssh read did.
  await sessionUsage(id, { refresh: true });
  return { ok: true, session: getSession(id) };
}

export function machineFor(machineId: string): MachineRow | undefined {
  return listMachines().find((m) => m.id === machineId);
}

/**
 * What a removal is allowed to take, and why not.
 *
 * Pure on purpose: the answer is a rule (only a failed row is removable), and a
 * rule that lived inside a remote call would be tested by starting terminals.
 * The three refusals each name a different fact, because they send a person to
 * three different places:
 *
 *   * a live run (`running`/`created`/`pending`) is **work**, not a failure —
 *     terminate it if it is unwanted, and reconcile it if a create never
 *     finished (`reconcileSessions` turns an abandoned `pending` row `failed`);
 *   * a `closed` row is a **record**: its transcript is what the archive and a
 *     closed card's log read, and `resume` is the way back. Deleting one would
 *     turn history into "the session row is gone";
 *   * a failed row that still owns a live terminal is refused until that
 *     terminal is ended, so removing the row cannot orphan a program hc is
 *     still running.
 */
export function removalRefusal(
  state: string,
  terminalLive: boolean,
): { code: string; error: string } | null {
  if (state !== 'failed') {
    if (state === 'closed') {
      return {
        code: 'session_is_closed',
        error: 'a closed session is a record — its transcript is still read, so it cannot be removed',
      };
    }
    return {
      code: 'session_is_live',
      error: `the session is ${state} — terminate it first, and reconcile it if its create never finished`,
    };
  }
  if (terminalLive) {
    return {
      code: 'run_active',
      error: 'its terminal is still live in hc — end it there, then remove the row',
    };
  }
  return null;
}

/**
 * Removes a **failed** session's row, and nothing else.
 *
 * A failed row is the one kind of session with nothing to keep: no terminal was
 * ever recorded (or it died mid-create), there is no transcript to resume, and
 * `reconcile` deliberately leaves it exactly as it failed so the reason stays
 * readable. `close` is not the answer — it turns the row into a **closed**
 * record, which is a claim about a session that never ran.
 *
 * The row is only removed when hc no longer has the terminal: a `failed` row
 * that still owns a live one is refused (`removalRefusal`), because deleting it
 * would leave a program nothing here tracks, and the address is the only handle
 * that could take it down again. Terminating first is the same two steps a
 * person would take by hand, in the order that cannot orphan anything.
 */
export async function deleteSession(id: string): Promise<{
  ok: boolean;
  error?: string;
  code?: string;
  removed?: string;
}> {
  const session = getSession(id);
  if (!session) return { ok: false, code: 'unknown_session', error: 'unknown session' };

  const terminal = session.pane_id ? await getTerminal(session.pane_id) : null;
  // "Could not check" is not "it is gone": a core that cannot answer leaves
  // the row where it is, because this is the one write that would hide a live
  // terminal for good. A `not_found` *is* an answer — the terminal is over.
  if (terminal && !terminal.ok && terminal.kind !== 'not_found') {
    return {
      ok: false,
      code: 'terminal_unchecked',
      error: `hc could not be asked about ${session.pane_id}: ${terminal.error}`,
    };
  }
  const live = terminal?.ok === true && terminal.data.state === 'live';
  const refusal = removalRefusal(session.state, live);
  if (refusal) return { ok: false, ...refusal };

  db.run('DELETE FROM session WHERE id = ?', [id]);
  console.log(`  session ${id} removed (failed: ${session.error ?? 'no reason recorded'})`);
  return { ok: true, removed: id };
}

/**
 * Sends a prompt to a live session and returns as soon as delivery is
 * acknowledged.
 *
 * Deliberately **without** `--wait`: a turn can run for minutes, and holding the
 * HTTP request open for it would tie the browser to a remote command's
 * lifetime. Delivery is what this call guarantees — `agent prompt` returns only
 * after the text and the Enter have been written — and the reply arrives
 * through the transcript, which the UI re-reads.
 *
 * Its failure modes are distinct and worth surfacing rather than flattening:
 * `agent_blocked` means the agent is waiting at an approval dialog and the
 * prompt was refused (not an error to retry), `agent_prompt_stalled` means the
 * write happened but no activity followed, and a connection failure does **not**
 * prove the prompt was not delivered.
 */
export async function promptSession(id: string, text: string): Promise<CreateResult> {
  const session = getSession(id);
  if (!session) return { ok: false, error: 'unknown session' };
  if (session.state !== 'running') {
    return { ok: false, error: `session is ${session.state}, not running`, session };
  }
  const machine = listMachines().find((m) => m.id === session.machine_id);
  if (!machine) return { ok: false, error: 'unknown machine' };
  const agentName = await ensureAgentName(session, machine);
  if (!agentName || !session.pane_id) {
    return { ok: false, error: 'no live agent is attached to this session any more — open it in hc', session };
  }

  // Wait for the program to be ready before typing at it. hc's own manual is
  // explicit: a send to a booting agent can be dropped — measured here as text
  // parked in pi's composer with no Enter, or delivered later as an hc note
  // (\`<hc from="…">…</hc>\`) instead of the user's own message. `wait` returns at
  // once for a terminal that is already not working, so this costs nothing in
  // the common case.
  const before = await getTerminal(session.pane_id);
  const beforeTurn = before.ok ? (before.data.turn ?? 0) : 0;
  await runHc<Terminal>(['wait', session.pane_id, '--timeout', '20', '--json'], 25_000);

  const sent = await runHc<Terminal>(['send', session.pane_id, text, '--json'], 120_000);
  if (!sent.ok) {
    // `blocked` is a permission/question dialog, not a transient failure: hc
    // refuses to type into it on purpose, and a person has to answer it.
    const friendly =
      sent.kind === 'blocked'
        ? 'the agent is waiting for input at a prompt — answer it in hc first'
        : sent.error;
    update(id, { error: friendly });
    return { ok: false, error: friendly, session: getSession(id) };
  }

  // Delivery, not just admission. `send` returns when the bytes and the Enter
  // were written; a TUI that was not reading yet keeps them in its composer.
  // The turn counter is hc's own record of the program leaving `working`, so a
  // rise in it — or `working` right now — is proof a turn actually started.
  let delivered = await turnStarted(session.pane_id, beforeTurn);
  if (!delivered) {
    // One Enter, once. The text is already there; this is the submit key the
    // program did not receive, not a resend (a resend would duplicate the text).
    await runHc<Terminal>(['keys', session.pane_id, 'enter', '--json'], 15_000);
    delivered = await turnStarted(session.pane_id, beforeTurn);
  }

  update(id, {
    last_seen: Date.now(),
    error: delivered ? null : 'sent, but no turn started — check the session in hc',
  });
  return {
    ok: true,
    session: getSession(id),
    agentStatus: delivered ? 'working' : (statusOf(sent.data) ?? 'sent'),
  } as CreateResult;
}

/**
 * Waits for a turn to start: `working` now, or the turn counter has risen.
 *
 * `turn` goes up each time the status leaves `working`, so it also catches a
 * turn that finished between two polls (a fast answer), which a status-only
 * check would miss and report as "never started".
 */
async function turnStarted(address: string, beforeTurn: number, budgetMs = 6_000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    const read = await getTerminal(address);
    if (read.ok) {
      if (statusOf(read.data) === 'working') return true;
      if ((read.data.turn ?? 0) > beforeTurn) return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

/**
 * Interrupts the running turn by sending Escape to the pi TUI.
 *
 * Deliberately a *key* rather than an API abort: the session is a TUI in a herdr
 * pane, so the honest way to stop it is the same key a human would press there —
 * and it keeps the pane, the transcript and herdr's view of the agent in sync.
 * Reported as `cancelled` only after the pane stops reporting the agent as
 * working, so a refused or ignored key is not presented as success.
 */
export async function cancelSession(id: string): Promise<CreateResult> {
  const session = getSession(id);
  if (!session) return { ok: false, error: 'unknown session' };
  if (session.state !== 'running') return { ok: false, error: `session is ${session.state}, not running`, session };
  const machine = listMachines().find((m) => m.id === session.machine_id);
  if (!machine) return { ok: false, error: 'machine unavailable' };
  const agentName = await ensureAgentName(session, machine);
  if (!agentName || !session.pane_id) return { ok: false, error: 'no live agent is attached to this session any more', session };

  const sent = await runHc<Terminal>(['interrupt', session.pane_id, '--json'], 30_000);
  if (!sent.ok) {
    update(id, { error: `cancel failed: ${sent.error}` });
    return { ok: false, error: sent.error, session: getSession(id) };
  }

  // Give the TUI a moment to settle, then report what actually happened.
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  const after = await getTerminal(session.pane_id);
  const status = after.ok ? statusOf(after.data) : undefined;
  update(id, { last_seen: Date.now() });
  return { ok: true, session: getSession(id), agentStatus: status ?? 'sent' };
}

/**
 * Takes an existing live session under management so the app can read it.
 *
 * A session a human started in herdr is not invisible: herdr reports the pane's
 * agent and its pi session file, which is the same handle the app stores for its
 * own sessions. Adoption records that handle — it does **not** create a
 * workspace, doesn't touch the pane, and leaves a session someone is actively
 * using exactly as it was.
 *
 * The log is probed first. If the file has rotated, was deleted, or the machine
 * cannot be read, this fails with `log_unavailable` so the UI can say "open it in
 * herdr" rather than showing an empty transcript that looks like a broken app.
 */
export async function adoptSession(input: {
  machineId: string;
  sessionPath: string;
  paneId?: string | null;
  agentName?: string | null;
  title?: string | null;
}): Promise<CreateResult & { code?: string }> {
  const machine = listMachines().find((m) => m.id === input.machineId && m.enabled === 1);
  if (!machine) return { ok: false, error: `unknown or disabled machine: ${input.machineId}` };
  if (!input.sessionPath) return { ok: false, error: 'this pane reports no transcript path', code: 'log_unavailable' };

  const existing = db
    .query<SessionRecord, [string, string]>('SELECT * FROM session WHERE machine_id = ? AND session_path = ?')
    .get(machine.id, input.sessionPath);
  if (existing) return { ok: true, session: existing };

  const probe = await readTranscript(machine, input.sessionPath, 5);
  if (!probe.ok && probe.missing !== true) {
    // Missing-but-known is still worth recording; a genuinely unreadable log is not.
    return { ok: false, error: probe.error, code: 'log_unavailable' };
  }

  const id = randomUUID();
  db.run(
    `INSERT INTO session (id, machine_id, workspace_id, tab_id, pane_id, agent_name, session_path, state, created_at, last_seen, title)
     VALUES (?, ?, NULL, NULL, ?, ?, ?, 'running', ?, ?, ?)`,
    [
      id,
      machine.id,
      input.paneId ?? null,
      input.agentName ?? null,
      input.sessionPath,
      Date.now(),
      Date.now(),
      input.title ?? input.agentName ?? 'adopted session',
    ],
  );
  return { ok: true, session: getSession(id) };
}

/**
 * Finds the live agent name for a session's pane.
 *
 * The name cannot be assumed: herdr's *snapshot* reports a pane's agent without a
 * name (only `herdr agent list` has it), so an adopted session starts with none —
 * and any name is cleared when its agent exits. Both cases are repaired here by
 * asking the `agent list` on that machine and matching the pane.
 */
export async function ensureAgentName(session: SessionRecord, _machine = listMachines().find((m) => m.id === session.machine_id)): Promise<string | null> {
  if (session.agent_name) return session.agent_name;
  if (!session.pane_id) return null;
  // The terminal address is stable and names its program, which is all a send
  // needs. hc addresses by address or name, so this is a repair, not a lookup
  // race: a name that was cleared when an agent exited is recovered here.
  const terminal = await getTerminal(session.pane_id);
  if (!terminal.ok || terminal.data.state !== 'live') return null;
  const name = terminal.data.name ?? null;
  if (name) update(session.id, { agent_name: name });
  return name;
}

/**
 * Brings a closed session back by reopening its transcript with pi.
 *
 * `pi --session <path>` continues the *same* file, so the conversation resumes
 * in one transcript rather than starting a lookalike that merely references the
 * old one. Three guards, because each corresponds to a way this goes wrong:
 *
 *   * only a `closed` row may resume — a live one would put a second pi process
 *     on the same transcript;
 *   * if any live agent on that machine already reports this path, refuse and
 *     say which one, rather than racing it;
 *   * probe the log first: a deleted file must fail loudly, not start blank.
 *
 * Placement: always a fresh workspace. `close` closes the workspace, so the
 * original is normally gone; reusing it when it happens to survive is a corner
 * that costs more than it returns.
 */
export async function resumeSession(id: string): Promise<CreateResult & { code?: string }> {
  const session = getSession(id);
  if (!session) return { ok: false, error: 'unknown session' };
  if (session.state !== 'closed') {
    return { ok: false, error: `this session is ${session.state}, not closed — it is already running`, session };
  }
  if (!session.session_path) {
    return { ok: false, error: 'this session has no transcript to resume from', code: 'no_path', session };
  }
  const machine = listMachines().find((m) => m.id === session.machine_id);
  if (!machine) return { ok: false, error: 'unknown machine' };

  // Another pi on this file would corrupt it. hc cannot see transcripts, so the
  // app's own rows are the authority here: a second live session on the same
  // path on the same machine is always wrong.
  const holder = db
    .query<SessionRecord, [string, string, string]>(
      "SELECT * FROM session WHERE session_path = ? AND machine_id = ? AND state NOT IN ('closed','failed') AND id != ?",
    )
    .get(session.session_path, machine.id, id);
  if (holder) {
    return {
      ok: false,
      code: 'already_live',
      error: `another live session on ${machine.label} is already using this transcript (${holder.pane_id ?? holder.id}) — resume would put two agents on one file`,
      session,
    };
  }

  const probe = await readTranscript(machine, session.session_path, 5);
  if (!probe.ok) {
    return {
      ok: false,
      code: probe.missing ? 'log_gone' : 'log_unavailable',
      error: probe.missing
        ? 'the transcript is no longer on that machine, so there is nothing to resume'
        : probe.error,
      session,
    };
  }

  // A fresh terminal name on every resume: the old terminal is gone (only a
  // closed row may resume), so the name is free, and a new tag says this is a
  // new process rather than leaving two identical names in an operator's
  // scrollback.
  const name = terminalName(sessionSeq(id), randomTag());
  // `pi --session <path>` continues the same file; hc starts it in a terminal
  // that outlives this request, exactly like a fresh session.
  const started = await runHc<{ address: string }>(
    [
      'run',
      '--bg',
      '--json',
      '--no-parent',
      '--name',
      name,
      ...(machine.hc_name ? ['--on', machine.hc_name] : []),
      '--',
      ...(await piCommand(machine.hc_name, ['--session', session.session_path])),
    ],
    120_000,
  );
  if (!started.ok) {
    update(id, { error: `resume failed: ${started.error}` });
    return { ok: false, error: started.error, session: getSession(id) };
  }

  const address = started.data.address;
  update(id, {
    workspace_id: address,
    tab_id: address,
    pane_id: address,
    agent_name: name,
    session_path: session.session_path,
    state: 'running',
    error: null,
    last_seen: Date.now(),
  });
  return { ok: true, session: getSession(id) };
}

/** Resolves a session's machine and reads its transcript. */
/**
 * Where pi is writing a session's transcript.
 *
 * pi's own layout is the source of truth, and the *identification* of the file
 * is in `sessions/discovery.ts` — by the session's own uuid first (every pi
 * this gateway starts is given `--session-id <session id>`), by start time
 * against the row's `created_at` only for rows that predate that. It is
 * deliberately not "the newest file in this folder": two sessions in one folder
 * is the normal case, and that guess attached the wrong transcript
 * (2026-11-14 — card `demo0card001` showed the `Tweak` session's chat).
 *
 * The terminal must still be live: a finished one is a history question, not a
 * live chat, and guessing there is how a wrong file gets attached. Attempts are
 * throttled per session because the chat panel polls.
 */
const DISCOVERY_TTL_MS = 20_000;
const discoveredAt = new Map<string, number>();

export async function discoverSessionPath(session: SessionRecord): Promise<string | null> {
  if (!session.pane_id || session.kind === 'terminal') return null;
  const last = discoveredAt.get(session.id) ?? 0;
  if (Date.now() - last < DISCOVERY_TTL_MS) return null;
  discoveredAt.set(session.id, Date.now());

  const machine = listMachines().find((m) => m.id === session.machine_id);
  if (!machine) return null;

  const terminal = await getTerminal(session.pane_id);
  if (!terminal.ok || terminal.data.state !== 'live') return null;
  const cwd = terminal.data.cwd ?? terminal.data.foreground?.cwd ?? null;
  if (!cwd) return null;

  const found = await runHcText(
    [
      'exec',
      ...(machine.hc_name ? ['--on', machine.hc_name] : []),
      '--',
      'sh',
      '-c',
      DISCOVER_SCRIPT,
      'sh',
      cwd,
      session.id,
    ],
    20_000,
  );
  if (!found.ok) return null;

  const pick = pickTranscript(parseDiscovery(found.text), {
    id: session.id,
    cwd,
    createdAt: session.created_at ?? Date.now(),
  });
  if (!pick) return null;

  // A path another row already owns is that row's transcript, not this one's.
  // The exact id match makes this a defence rather than the rule, and it is kept
  // because a file can be adopted twice by a cache that was restored from
  // backup, where the ids in it are older than the files.
  const owner = db
    .query<{ id: string }, [string]>('SELECT id FROM session WHERE session_path = ?')
    .get(pick.path);
  if (owner) {
    console.log(`  session ${session.id} did not take ${pick.path} — ${owner.id} owns it`);
    return null;
  }

  update(session.id, { session_path: pick.path, error: null, last_seen: Date.now() });
  console.log(`  session ${session.id} bound to ${pick.path} (discovered by ${pick.why})`);
  return pick.path;
}

/**
 * A session row as the API serves it: the stored usage is JSON in the column, and
 * a client wants the object.
 *
 * `usage` is null while nothing has been recorded — never a zeroed one, because
 * "no record" and "it cost nothing" are different facts and the UI says so.
 */
export function sessionRowForApi(session: SessionRecord): SessionRecord & { usage: RunUsage | null } {
  // The three storage columns stay here: the client gets the parsed record under
  // `usage` and never a JSON string it would have to parse itself.
  const { usage_json: _json, usage_at: _at, usage_turn: _turn, ...rest } = session;
  return { ...rest, usage: storedUsage(session) };
}

function storedUsage(session: SessionRecord): RunUsage | null {
  return parseStoredUsage(session.usage_json ?? null);
}

/**
 * How long a live run's recorded totals are trusted without re-reading.
 *
 * A `finished` run is re-read when its turn changes (`usage_turn`), which is the
 * precise signal; this is the backstop for a row recorded without one (a session
 * closed by reconcile, a discovery read). A closed run is never re-read at all:
 * its file is final.
 */
const USAGE_TTL_MS = 60_000;

/**
 * Writes a run's cost onto its session row.
 *
 * `turn` is hc's turn counter at the moment of the read. Storing it is what makes
 * a board poll cheap: a turn's totals cannot change, so the same turn means the
 * same answer and no transcript read.
 */
export function recordSessionUsage(id: string, usage: RunUsage, turn: number | null = null): void {
  db.run('UPDATE session SET usage_json = ?, usage_at = ?, usage_turn = ? WHERE id = ?', [
    JSON.stringify(usage),
    Date.now(),
    turn,
    id,
  ]);
}

/**
 * The model, tokens and estimated money a session's run used.
 *
 * Reads the stored copy first — a closed run's numbers are final, and a live
 * one's are final for a given turn — and only falls back to the transcript, which
 * is one file read (or an ssh round trip). A transcript that cannot be read
 * keeps whatever was recorded before: yesterday's answer is worth more than none,
 * and the row says when it was measured.
 *
 * Terminal sessions answer null by construction (a shell has no model and pi
 * writes no usage for it), which is why nothing tries to read one.
 */
export async function sessionUsage(
  id: string,
  options: { turn?: number | null; refresh?: boolean } = {},
): Promise<RunUsage | null> {
  const session = getSession(id);
  if (!session || session.kind === 'terminal') return null;
  const stored = storedUsage(session);
  const turn = options.turn ?? null;

  if (stored && !options.refresh) {
    if (session.state === 'closed' || session.state === 'failed') return stored;
    // A known turn is the precise answer: the same turn's totals are final, and a
    // different one means the run moved on and the stored numbers are old. The
    // TTL is only for a row recorded without a turn (a close, a discovery read),
    // where there is nothing better to compare against.
    if (turn !== null) {
      if (session.usage_turn === turn) return stored;
    } else if (Date.now() - (session.usage_at ?? 0) < USAGE_TTL_MS) {
      return stored;
    }
  }

  const machine = machineFor(session.machine_id);
  if (!machine || !session.session_path) return stored;
  const usage = await readUsage(machine, session.session_path);
  if (!usage) return stored;
  recordSessionUsage(id, usage, turn);
  return usage;
}

/**
 * The cost line that comes with a transcript read.
 *
 * The two cases are deliberately different, because their costs are:
 *
 *   * a **finished** session (closed or failed) is a record, and its file is
 *     final — so if nothing was ever recorded, this is the moment to read it
 *     once and keep it. That is what lets a card archived before this feature
 *     existed still answer what its run cost;
 *   * a **live** one is polled every few seconds by an open chat, so it answers
 *     only what is already stored. The board records a live run at its settle
 *     (`applyUsage` in main.ts), which is the moment its totals stop moving.
 *
 * Never a zeroed record: no usage means the field is null and the facts block is
 * not drawn at all.
 */
async function usageForRecord(session: SessionRecord): Promise<RunUsage | null> {
  if (session.state === 'closed' || session.state === 'failed') return sessionUsage(session.id);
  return storedUsage(session);
}

export async function transcriptFor(id: string, limit = 200) {
  const session = getSession(id);
  if (!session) return { ok: false as const, error: 'unknown session' };
  const machine = listMachines().find((m) => m.id === session.machine_id);
  if (!machine) return { ok: false as const, error: 'unknown machine' };
  // A terminal session has no transcript by construction. Answering 404 made a
  // normal state look like a fault in the browser console; an empty, explained
  // answer is the truth and costs nothing.
  if (session.kind === 'terminal') {
    return { ok: true as const, items: [], meta: { terminal: true }, source: 'terminal' };
  }
  // The chat asks first, so this is where a missing path is discovered: the panel
  // needs the file, and its poll is a natural retry.
  const sessionPath = session.session_path ?? (await discoverSessionPath(session));
  if (!sessionPath) {
    // `missing: true` is what the panel already renders as "say something
    // below"; the copy here is only a fallback for a client that shows `error`.
    return {
      ok: false as const,
      missing: true,
      code: 'not_written_yet',
      error: 'the transcript starts with the first message',
    };
  }

  const read = await readTranscript(machine, sessionPath, limit);
  if (read.ok) {
    if (session.messages_seen !== 1) {
      db.run('UPDATE session SET messages_seen = 1 WHERE id = ?', [id]);
    }
    return { ...read, usage: await usageForRecord(session) };
  }

  // Distinguish the two reasons a log can be absent. Both are `missing` on disk.
  if (read.missing) {
    if (session.messages_seen === 1) {
      return {
        ok: false as const,
        missing: true,
        code: 'log_gone',
        error: 'this session had a transcript, but the file is no longer on that machine',
      };
    }
    return { ...read, code: 'not_written_yet' as const };
  }

  return { ...read, code: 'log_unavailable' as const };
}

// The project custodian — a stateless, read-only answer about one project.
//
// Not an agent and not a session: no transcript to resume, no terminal to attach
// to. It is a function with a fixed contract:
//
//   in    one project's facts (board, workspaces, sessions, recent commits)
//   out   a short answer, in markdown, that cites those facts
//
// *Stateless* is about the call, not the record. pi gets `--no-session`, so the
// next question starts from the project's facts and never from the last answer;
// what a person asks here is written to `custodian_log` (`record`, below) purely
// so it can be read back — the log is never fed into a prompt, which is what
// would make this a chat with a memory it does not have.
//
// Two rules make it safe to call any time:
//   * `--no-session` and `--no-tools` — pi cannot write *anything*, so a
//     custodian cannot move a card, kill a terminal or touch git. A role that
//     could act would be a second automation channel beside the board.
//   * bounded input: lists are truncated, so the prompt cannot grow with the
//     project's history.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOME, storeBase } from './config';
import { storeFetch } from './store';
import { listMachines, recordCustodianLog } from './db';
import { homeOf, listFleet, resolvePath, resolvePi, runHcText, statusOf } from './fleet/hc';
import { listSessions } from './sessions/lifecycle';
import { presetQuestion, promptBody } from './prompts';

export type CustodianPreset = 'state' | 'stale' | 'next';

// The ids, not the words: what a preset *says* is a prompt, and prompts live in
// one editable place (`server/prompts.ts` → the settings page). An id is what the
// custodian log records, so editing the text never rewrites history.
export const CUSTODIAN_PRESETS: CustodianPreset[] = ['state', 'stale', 'next'];

// No `--provider/--model` is pinned here: the model is whatever pi's settings
// default is, read at answer time rather than copied into this repo. Pinning it
// was the earlier intent, and `--provider commandcode` really is rejected
// ("Unknown provider") — not because the name is wrong, but because *the
// provider is an extension* and discovery is off (see `defaultProviderArgs`).
//
// `--thinking off` is the one deliberate override: it is what keeps a call to a
// few seconds instead of a minute, and it is about latency, not identity.

const MAX_ANSWER_CHARS = 4_000;

export interface CustodianAnswer {
  ok: true;
  preset: CustodianPreset | 'free';
  answer: string;
  ms: number;
  /** `provider/model` pi reported for this answer, or null when it did not say. */
  model: string | null;
}

export interface CustodianFailure {
  ok: false;
  error: string;
}

interface WatchtowerProject {
  id: string;
  name: string;
  repo: string | null;
  defaultBranch: string;
  state: string;
  needs: string[];
  workspaces: Array<{
    machineId: string;
    path: string | null;
    branch: string;
    state: string;
    /** The one space a session starts in; absent on an older store's read. */
    isDefault?: boolean;
  }>;
  placement: { ranked: string[] };
}

interface WatchtowerTask {
  id: string;
  title: string;
  state: string;
  blockedReason: string | null;
  acceptance: string | null;
  machineId: string | null;
  /** Where the run's agent works — a worktree, or the project's shared space. */
  cwd?: string | null;
}

/**
 * The machine a workspace lives on, as the name `hc --on` takes.
 *
 * The store names machines by its own ids (`machine-a`, `vps`); hc knows the names
 * they were added with (`machine-a-hc`, or no prefix at all for the core's own
 * host). The registry is the only place that holds both halves, so the join is
 * here — and `null` means "the core's own machine", which is what `--on` omits.
 * The id arrives as `machineId` from the store (the registry calls it `store_id`);
 * it is matched against the machine row's `watchtower_id` column, which is the
 * cache's storage name for the same value.
 */
function hcMachineFor(storeId: string | null | undefined): string | null {
  if (!storeId) return null;
  const row = listMachines().find((machine) => machine.watchtower_id === storeId && machine.enabled === 1);
  return row?.hc_name ?? null;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    const res = await storeFetch(`${path}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function trim(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/**
 * The facts a custodian is allowed to see, assembled once, truncated hard.
 *
 * Everything here is already owned by someone else: watchtower owns the project
 * and the board, this gateway owns the sessions, hc owns the terminals, git owns
 * the commits. The custodian is a reader, so it reads their truth rather than a
 * copy.
 */
export async function buildCustodianContext(projectId: string): Promise<{ project: WatchtowerProject; context: string } | null> {
  const [projects, tasks] = await Promise.all([
    readJson<WatchtowerProject[]>('/projects'),
    readJson<WatchtowerTask[]>(`/tasks?project=${encodeURIComponent(projectId)}`),
  ]);
  const project = projects?.find((row) => row.id === projectId);
  if (!project) return null;

  const sessions = listSessions().filter((session) => session.project_id === projectId).slice(0, 8);
  const fleet = await listFleet();
  const terminals = fleet.ok ? fleet.data.terminals : [];
  const sessionPanes = new Set(sessions.map((session) => session.pane_id).filter(Boolean));
  const liveTerminals = terminals
    .filter((terminal) => sessionPanes.has(terminal.address))
    .slice(0, 8)
    .map(
      (terminal) =>
        `${terminal.address} ${terminal.name ?? terminal.agent ?? '?'} ${terminal.state}` +
        `${statusOf(terminal) ? ` ${statusOf(terminal)}` : ''} turn ${terminal.turn ?? 0}`,
    );

  // Commits come from the newest workspace we can reach; a custodian without a
  // checkout gets no commit list rather than a wrong one from another repo.
  const workspace = [...project.workspaces].reverse()[0];
  let commits: string[] = [];
  if (workspace?.path) {
    // On the machine that owns the checkout. `--cwd` alone is the core's own host,
    // and a machine-a path there does not exist: "cannot start folder" was the whole
    // answer for every project whose work does not live on the gateway's host.
    const machine = hcMachineFor(workspace.machineId);
    const path = await resolvePath(machine);
    const res = await runHcText(
      [
        'exec',
        ...(machine ? ['--on', machine] : []),
        '--cwd',
        workspace.path,
        '--',
        'env',
        `PATH=${path ?? '/usr/bin:/bin'}`,
        'git',
        'log',
        '--oneline',
        '-20',
      ],
      15_000,
    );
    if (res.ok) commits = res.text.trim().split('\n').filter(Boolean).slice(0, 20);
  }

  const lines: string[] = [];
  lines.push(`project: ${project.name} (${project.id})`);
  if (project.repo) {
    lines.push(`repo: ${project.repo} · default branch ${project.defaultBranch} · state ${project.state}`);
  } else {
    lines.push(`anchor: workspace (no repo yet) · default branch ${project.defaultBranch} · state ${project.state}`);
  }
  if (project.needs.length > 0) lines.push(`needs: ${project.needs.join(', ')}`);
  lines.push(`placement: ${project.placement.ranked.join(' > ') || 'none'}`);

  lines.push('', 'workspaces:');
  if (project.workspaces.length === 0) lines.push('- none (nothing has been placed on a machine)');
  for (const space of project.workspaces.slice(0, 6)) {
    lines.push(`- ${space.machineId} ${space.path ?? '?'} branch ${space.branch} (${space.state})`);
  }

  lines.push('', `board (${(tasks ?? []).length} cards):`);
  if (!tasks || tasks.length === 0) lines.push('- empty');
  for (const task of (tasks ?? []).slice(0, 20)) {
    lines.push(
      `- [${task.state}] ${task.title}` +
        `${task.blockedReason ? ` BLOCKED: ${task.blockedReason}` : ''}` +
        `${task.acceptance ? ` · done when: ${task.acceptance}` : ' · no done test'}` +
        // A project can have several checkouts on one machine now, so "where is
        // this card running" is a fact the answer needs and the prompt cannot
        // guess. It is context, not prompt text: the same question for every
        // project, answered by the card.
        (task.cwd ? ` · at ${task.cwd}` : ''),
    );
  }

  lines.push('', 'sessions:');
  if (sessions.length === 0) lines.push('- none');
  for (const session of sessions.slice(0, 8)) {
    lines.push(`- ${session.title ?? session.agent_name ?? session.id} · ${session.state} · ${session.machine_id}`);
  }

  lines.push('', 'live terminals:');
  if (liveTerminals.length === 0) lines.push('- none');
  for (const line of liveTerminals) lines.push(`- ${line}`);

  lines.push('', 'recent commits:');
  if (commits.length === 0) lines.push('- unavailable (no reachable checkout)');
  for (const commit of commits) lines.push(`- ${commit}`);

  return { project, context: trim(lines.join('\n'), 6_000) };
}

/**
 * The `-e` flags that make pi's *configured* default provider exist.
 *
 * `--no-extensions` is not negotiable in this call: a socket-dialing extension
 * left in `~/.pi/agent/extensions` (older watchtower stream copies are still on
 * some machines) never lets the process exit (measured: >100 s for a one-word
 * answer, i.e. a timeout), and `pi-agents` costs ~19 s of load. But a *provider can be an extension too* — this fleet's
 * `defaultProvider` is `commandcode`, which comes from the `npm:pi-commandcode-provider`
 * package — and with discovery off pi does not fail on an unknown provider, it
 * falls back to a built-in provider that carries a similarly named model
 * (`openrouter / deepseek/deepseek-v4-flash`). The default then looks respected
 * and is not, which is exactly how this went unnoticed.
 *
 * Resolved **on the machine that will run pi**: a custodian for a machine-a project
 * runs there, and both halves of the answer — the settings file and the installed
 * package — are that machine's, not this host's. One `hc exec` does the whole
 * question, so a remote project costs one round trip rather than a local guess
 * with a path that does not exist over there.
 *
 * A package installed as `pi-<provider>-provider`, `<provider>-provider` or
 * `pi-<provider>` is the provider's home; a built-in default (`deepseek`,
 * `openrouter`, …) needs nothing and gets nothing, and an unrecognised one
 * degrades to the previous behaviour — visible, because the answer carries the
 * model that produced it and a mismatch is logged.
 */
const PROVIDER_PROBE = [
  's="$HOME/.pi/agent/settings.json"',
  '[ -f "$s" ] || exit 0',
  'p=$(sed -n \'s/^[[:space:]]*"defaultProvider"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' "$s" | head -n 1)',
  '[ -n "$p" ] || exit 0',
  'echo "PIPROVIDER $p"',
  'for n in "pi-$p-provider" "$p-provider" "pi-$p"; do',
  '  d="$HOME/.pi/agent/npm/node_modules/$n"',
  '  [ -d "$d" ] || continue',
  '  e=$(sed -n \'s/.*"extensions"[[:space:]]*:[[:space:]]*\\[[[:space:]]*"\\([^"]*\\)".*/\\1/p\' "$d/package.json" 2>/dev/null | head -n 1)',
  '  if [ -n "$e" ] && [ -f "$d/$e" ]; then echo "PIPROVIDEREXT $d/$e"; exit 0; fi',
  '  if [ -f "$d/index.ts" ]; then echo "PIPROVIDEREXT $d/index.ts"; exit 0; fi',
  'done',
  'exit 0',
].join('\n');

const providerCache = new Map<string, { provider: string | null; args: string[] }>();

async function defaultProviderArgs(machine: string | null): Promise<{ provider: string | null; args: string[] }> {
  const key = machine ?? '';
  const cached = providerCache.get(key);
  if (cached) return cached;

  const probe = await runHcText(
    ['exec', ...(machine ? ['--on', machine] : []), '--', 'sh', '-c', PROVIDER_PROBE],
    20_000,
  );
  let provider: string | null = null;
  let args: string[] = [];
  if (probe.ok) {
    for (const line of probe.text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('PIPROVIDER ')) provider = trimmed.slice('PIPROVIDER '.length).trim() || null;
      const entry = /^PIPROVIDEREXT (\S+)$/.exec(trimmed);
      if (entry?.[1]) args = ['-e', entry[1]];
    }
  }
  // Cached per machine for the process lifetime: "which pi package provides the
  // default" is an install question, and one extra probe per custodian call is
  // not worth re-asking on a machine whose packages did not change.
  const result = { provider, args };
  providerCache.set(key, result);
  return result;
}

/**
 * The answer and the model that wrote it, out of `pi -p --mode json`.
 *
 * One JSON object per line; the reply is the last assistant `message_end`
 * (a `turn_end` carries the same message). `parsed` is false when nothing on
 * stdout was JSON at all, which is how an older pi in text mode is tolerated:
 * the caller then treats stdout as the answer, as it always did.
 *
 * `error` is the last assistant message's `errorMessage`, and it exists because
 * an assistant reply can *be* a failure: a provider that cannot be reached (DNS,
 * a socket, a 5xx) answers `stopReason: "error"` with empty content, pi retries
 * three times and then exits **0**. Without this the gateway reported only
 * "custodian returned nothing", which is a sentence that names no cause — the
 * machine-a outage read that way for two runs while the real line was
 * `getaddrinfo ENOTFOUND api.commandcode.ai`.
 */
export function readPiReply(stdout: string): {
  text: string;
  provider: string | null;
  model: string | null;
  error: string | null;
  parsed: boolean;
} {
  let text = '';
  let provider: string | null = null;
  let model: string | null = null;
  let error: string | null = null;
  let parsed = false;
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let event: {
      type?: string;
      message?: {
        role?: string;
        content?: unknown;
        provider?: unknown;
        model?: unknown;
        stopReason?: unknown;
        errorMessage?: unknown;
      };
    };
    try {
      event = JSON.parse(trimmed) as typeof event;
    } catch {
      continue;
    }
    parsed = true;
    if (event.type !== 'message_end' && event.type !== 'turn_end') continue;
    const message = event.message;
    if (!message || message.role !== 'assistant') continue;
    const parts = Array.isArray(message.content) ? message.content : [];
    const chunk = parts
      .map((part) =>
        part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : '',
      )
      .join('');
    if (chunk.trim()) text = chunk;
    if (typeof message.provider === 'string') provider = message.provider;
    if (typeof message.model === 'string') model = message.model;
    // A message that carries text did not fail, whatever an earlier retry said;
    // only the last word counts (a retry sequence ends with either a real reply
    // or the error that stopped it).
    if (chunk.trim()) error = null;
    else if (message.stopReason === 'error' && typeof message.errorMessage === 'string' && message.errorMessage.trim()) {
      error = message.errorMessage.trim().slice(0, 300);
    }
  }
  return { text, provider, model, error, parsed };
}

/**
 * Ask the custodian one question about one project.
 *
 * Concurrency is the caller's problem only in the sense that two pi processes
 * for one project is a waste; the gateway serialises per project.
 */
export async function askCustodian(input: {
  projectId: string;
  preset?: CustodianPreset;
  question?: string;
}): Promise<CustodianAnswer | CustodianFailure> {
  const built = await buildCustodianContext(input.projectId);
  if (!built) return { ok: false, error: 'project_not_found' };

  const question =
    input.preset && CUSTODIAN_PRESETS.includes(input.preset)
      ? presetQuestion(input.preset)
      : (input.question ?? '').trim();
  if (!question) return { ok: false, error: 'question_required' };

  // A custodian without a checkout still answers: it just cannot read commits,
  // and the context already says so. Requiring a workspace made the feature
  // useless for exactly the projects that need triage — new ones.
  //
  // It runs **on the machine that owns the project's default space**, because
  // that is where the checkout is and where a `--cwd` means something: a machine-a
  // project asked on the core's own host failed with `cannot start folder
  // /home/you/...` before a single token was spent. The default is the same
  // answer a session start uses (`defaultSpace` in `src/lib/spaces.ts`); a space
  // without the marker — an older row — falls back to the newest, which is what
  // this used to do unconditionally.
  const workspace =
    built.project.workspaces.find((space) => space.isDefault) ?? built.project.workspaces.slice(-1)[0];
  const machine = hcMachineFor(workspace?.machineId);
  const cwd = workspace?.path ?? (await homeOf(machine)) ?? '/';

  const [pi, path] = await Promise.all([resolvePi(machine), resolvePath(machine)]);
  const defaults = await defaultProviderArgs(machine);
  const started = Date.now();

  /**
   * Writes the question and its outcome into the gateway's own log.
   *
   * Every answered question lands here, success or failure, because the thing
   * worth reading back is often the run that *did not* answer — `checkout
   * unreachable` last night explains the card that did not move. Asking is a
   * deliberate act with a cost, so the record is the whole of it.
   *
   * A database error may not turn an answer into a failure: the answer is what
   * was asked for, and a log that cannot be written is a warning.
   */
  const record = (outcome: { answer: string | null; error: string | null; model: string | null }): void => {
    try {
      recordCustodianLog({
        projectId: input.projectId,
        preset: input.preset ?? 'free',
        question,
        answer: outcome.answer,
        error: outcome.error,
        model: outcome.model,
        machine,
        ms: Date.now() - started,
        askedAt: started,
      });
    } catch (err) {
      console.warn(
        `[custodian] could not record the question: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const args = [
    'exec',
    ...(machine ? ['--on', machine] : []),
    '--cwd',
    cwd,
    '--',
    'env',
    `PATH=${path ?? '/usr/bin:/bin'}`,
    pi,
    '-p',
    // JSON, so the answer comes with the provider/model that actually produced
    // it. That is the difference between honouring the default and quietly
    // using something else: the fallback is otherwise invisible.
    '--mode',
    'json',
    '--no-session',
    '--no-tools',
    '--no-extensions',
    ...defaults.args,
    '--thinking',
    'off',
    '--system-prompt',
    // Read at answer time, from this gateway's own table: a prompt edited on the
    // settings page is the next answer's, with no restart.
    promptBody('custodian.system'),
    `${built.context}\n\nQuestion: ${question}`,
  ];

  const res = await runHcText(args, 180_000);
  if (!res.ok) {
    const error = `custodian failed: ${res.error}`;
    record({ answer: null, error, model: null });
    return { ok: false, error };
  }
  // pi writes provider/config warnings to stderr; stdout is the answer only.
  const reply = readPiReply(res.text);
  const answer = (reply.parsed ? reply.text : res.text).trim().slice(0, MAX_ANSWER_CHARS);
  const model = reply.provider && reply.model ? `${reply.provider}/${reply.model}` : null;
  if (!answer) {
    // The last assistant message said *why* (DNS, a refused connection, a
    // provider 5xx). Carrying its words is the whole difference between a
    // failure somebody can act on and one that reads as the feature breaking.
    const error = reply.error ? `custodian failed: ${reply.error}` : 'custodian returned nothing';
    record({ answer: null, error, model });
    return { ok: false, error };
  }

  if (defaults.provider && reply.provider && reply.provider !== defaults.provider) {
    // The model is now visible, so a provider that could not be loaded is a
    // sentence in the log instead of a silent change of model.
    console.warn(
      `[custodian] pi answered on ${model} although the default provider is ${defaults.provider}` +
        (defaults.args.length === 0 ? ' (no provider extension was loaded for it)' : ''),
    );
  }

  const ms = Date.now() - started;
  console.log(
    `[custodian] project=${input.projectId} preset=${input.preset ?? 'free'} machine=${machine ?? 'local'} ms=${ms} chars=${answer.length} model=${model ?? 'unknown'}`,
  );
  record({ answer, error: null, model });
  return { ok: true, preset: input.preset ?? 'free', answer, ms, model };
}

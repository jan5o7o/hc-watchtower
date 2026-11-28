// Layer 2a — the hc source.
//
// This branch has one backend: a herdr-core core owns every terminal and dials
// the other machines itself. So there is no socket per machine and no ssh
// forward to keep alive: `hc ls --all --json` returns the whole fleet in one
// call, and `hc events --json` streams every change on every machine as JSON
// lines. That is the entire read path.
//
// Shapes below are the subset of `hc schema` this gateway reads, verified
// against hc 0.1.14. Terminal addresses are `t7` on the core's own machine and
// `mini/t7` on an added one — the prefix is the machine name, which is the
// only routing this layer needs.

import { HC_BIN } from '../config';

/** What hc reports for a running program. */
export type TerminalStatus = { state: string; app?: string; kind?: string | null; msg?: string };

export interface Terminal {
  address: string;
  name: string | null;
  state: 'live' | 'finished' | string;
  /** The program's own name as hc sees it (`pi`, `sh`, `node`). */
  agent?: string | null;
  cwd?: string | null;
  /** OSC 7501 root record: idle | working | done | blocked | error.
   *
   * hc answers this two ways: an object from `hc get`, and a bare string from
   * `hc ls`. Both are real (0.1.17), so readers go through `statusReport` /
   * `statusOf` instead of assuming a shape — the shape assumption is why the
   * fleet's status pills went blank without an error anywhere. */
  status?: string | TerminalStatus | null;
  /** When `status` last changed, ms since epoch. For a settled program that is
   *  when it stopped working — so it is a "finished since", not activity.
   *  Only `hc get` reports it; `hc ls` does not. */
  status_ms?: number;
  title?: string | null;
  labels?: Record<string, string>;
  argv?: string[];
  pid?: number | null;
  /** What runs in it right now, with its pid; null once finished. */
  foreground?: { pid: number; name?: string; cwd?: string; argv?: string[] } | null;
  exit_code?: number | null;
  reason?: string | null;
  signal?: number | null;
  created_ms?: number;
  finished_ms?: number | null;
  turn?: number;
}

export interface HcMachine {
  name: string;
  /** connecting | connected | needs_login | unreachable */
  state: string;
  host?: string;
  version?: string;
  target?: string;
}

export interface ListResult {
  terminals: Terminal[];
  machines: HcMachine[];
  hidden_finished?: number;
}

/** One JSON payload from hc: the result on stdout, or `{error}` on stderr. */
export type HcResult<T> = { ok: true; data: T } | { ok: false; error: string; kind?: string };

/** The status as an object, whichever shape hc used. */
export function statusReport(terminal: Terminal): TerminalStatus | null {
  const status = terminal.status;
  if (!status) return null;
  return typeof status === 'string' ? { state: status } : status;
}

/** The status as one word: `working`, `done`, `idle`, `blocked`, `error`. */
export function statusOf(terminal: Terminal): string | null {
  return statusReport(terminal)?.state ?? null;
}

interface Envelope {
  error?: { kind?: string; message?: string; hint?: string };
  [field: string]: unknown;
}

function parseFailure(stderr: string, exitCode: number): { ok: false; error: string; kind?: string } {
  const text = stderr.trim();
  if (text) {
    try {
      const parsed = JSON.parse(text) as Envelope;
      if (parsed.error) {
        return {
          ok: false,
          error: parsed.error.message ?? text,
          kind: parsed.error.kind,
        };
      }
    } catch {
      /* not JSON — fall through to the raw text */
    }
    return { ok: false, error: text };
  }
  return { ok: false, error: `hc exited ${exitCode} with no output` };
}

function decode<T>(stdout: string): HcResult<T> {
  const out = stdout.trim();
  if (!out) return { ok: false, error: 'empty response' };
  try {
    const parsed = JSON.parse(out) as Envelope;
    if (parsed.error) return { ok: false, error: parsed.error.message ?? 'unknown error', kind: parsed.error.kind };
    return { ok: true, data: parsed as T };
  } catch (err) {
    return { ok: false, error: `unparseable response: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Runs `hc <args>` and returns its JSON. Async: a snapshot blocks for ms, not seconds. */
export async function runHc<T>(args: string[], timeoutMs = 15_000): Promise<HcResult<T>> {
  let proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
  try {
    proc = Bun.spawn([HC_BIN, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      /* already gone */
    }
  }, timeoutMs);
  timer.unref?.();

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);

  if (timedOut) return { ok: false, error: `hc ${args[0] ?? ''} timed out after ${timeoutMs} ms` };
  if (exitCode !== 0) return parseFailure(stderr, exitCode);
  return decode<T>(stdout);
}

/**
 * Runs `hc <args>` whose output is plain text (`exec`, `read` without --json).
 *
 * `hc exec` prints exactly what the program wrote and exits with its code, so
 * this is the transport for questions like "where is pi on that machine".
 */
export async function runHcText(
  args: string[],
  timeoutMs = 20_000,
): Promise<{ ok: true; text: string } | { ok: false; error: string; kind?: string }> {
  let proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
  try {
    proc = Bun.spawn([HC_BIN, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      /* already gone */
    }
  }, timeoutMs);
  timer.unref?.();
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  if (exitCode !== 0) return parseFailure(stderr, exitCode);
  return { ok: true, text: stdout };
}

/**
 * Where `pi` is on a machine, as an absolute path.
 *
 * hc starts programs with the *core's* environment. On a core that was not
 * started from an interactive shell that PATH is `/usr/bin:/bin:…`, so `pi`
 * lives in `~/.local/bin` and is not found: `hc run pi` answers
 * `spawn_failed: cannot start "pi"`. Resolving once per machine and running the
 * absolute path is deterministic, and works whether or not a profile puts
 * `~/.local/bin` on PATH.
 *
 * Cached for the process lifetime: a pi install does not move between sessions,
 * and a miss is re-tried on the next call.
 */
const piPaths = new Map<string, string>();

/**
 * The pi lookup every pi question starts from: PATH first, then the two places
 * an install hides when the core's PATH is thin (`~/.local/bin`, `~/.bun/bin`).
 */
const PI_LOOKUP =
  'command -v pi || { [ -x "$HOME/.local/bin/pi" ] && echo "$HOME/.local/bin/pi"; } || ' +
  '{ [ -x "$HOME/.bun/bin/pi" ] && echo "$HOME/.bun/bin/pi"; } || true';

/** The absolute path of pi on that machine, or why it could not be learned. */
async function findPi(machine: string | null): Promise<{ path: string | null; error: string | null }> {
  const found = await runHcText(
    ['exec', ...(machine ? ['--on', machine] : []), '--', 'sh', '-c', PI_LOOKUP],
    20_000,
  );
  if (!found.ok) return { path: null, error: found.error };
  const path = found.text.trim().split('\n')[0]?.trim() ?? '';
  return { path: path.startsWith('/') ? path : null, error: null };
}

export async function resolvePi(machine: string | null): Promise<string> {
  const key = machine ?? '';
  const known = piPaths.get(key);
  if (known) return known;

  const { path } = await findPi(machine);
  // A bare `pi` is the old behaviour and still the right guess when the machine
  // cannot be asked: the error is the same one the user can act on.
  if (!path) return 'pi';
  piPaths.set(key, path);
  return path;
}

/**
 * Whether pi exists on a machine *and runs there*, for a caller that has to
 * say so.
 *
 * `resolvePi` cannot answer this: it answers with a bare `pi` when the machine
 * has none (or cannot be asked), because a launch then fails with the error a
 * person can act on. A health check needs the cases apart — "found at
 * ~/.local/bin/pi, 1.5.0" and "there is no pi here" are different answers, and
 * the difference is the banner the web app shows.
 *
 * Existence is not enough, and that is not theoretical: pi is a
 * `#!/usr/bin/env node` shim, node comes from nvm on the *interactive* PATH, and
 * on both hosts in this fleet `/abs/pi --version` under hc's environment answers
 * `/usr/bin/env: 'node': No such file or directory` (measured, hc 0.1.17). So the
 * probe runs the binary in exactly the shape `piCommand` launches it — the login
 * PATH from the same probe `resolvePath` uses (`LOGIN_PATH_FN`, the machine's own
 * shell), then the absolute path — and reports `broken` when a file is there but
 * does not run.
 *
 * One `hc exec` per check. A working pi is verified once per process; a failure
 * is retried every [PI_PROBE_TTL_MS], so installing pi (or fixing node) clears
 * the banner without restarting the gateway.
 */
export type PiReason = 'missing' | 'unreachable' | 'broken';

export interface PiProbe {
  ok: boolean;
  path: string | null;
  /** What `pi --version` printed, when it ran. */
  version: string | null;
  /** One clause that fits after a dash: why pi is not usable. */
  error: string | null;
  reason: PiReason | null;
  checkedAt: number;
}

const PI_PROBE_TTL_MS = 30_000;
const piProbes = new Map<string, { at: number; result: PiProbe }>();

/**
 * The login PATH, asked of *the machine's own shell*.
 *
 * `bash -ic` was the wrong question on a Mac. The login shell there is zsh,
 * PATH additions live in `.zshrc`, and nvm's `node` is one of them — so a pi
 * started with a bash-dialect PATH died 32 ms after it began with
 * `/usr/bin/env: node: No such file or directory` (exit 127) while the same pi
 * ran perfectly in the person's terminal, and the pi audit reported "pi is there
 * but does not run" for two Macs in this fleet (2026-11-17).
 *
 * So: the login shell first (`$SHELL`, which sshd and `hc exec` both set), then
 * zsh, bash, `/usr/bin/bash`, sh — the first one that answers, and each asked as
 * a **login interactive** shell (`-lic`), because that is what a Terminal window
 * is and a PATH may be set in `.zprofile` rather than `.zshrc` (the mini's node
 * is). `-ic` is the fallback. The sentinel keeps an rc file's `printf` out of the
 * answer.
 */
export const LOGIN_PATH_FN = [
  'login_path() {',
  '  for s in "$SHELL" /bin/zsh /bin/bash /usr/bin/bash /bin/sh; do',
  '    [ -n "$s" ] && [ -x "$s" ] || continue',
  // `-lic` first: a terminal on a Mac is a *login* interactive shell, and PATH
  // additions live in `.zprofile`/`.zshenv` as often as in `.zshrc` (measured:
  // the mini's node is only in the login PATH). `-ic` second, for a shell whose
  // profile is broken or absent.
  '    for flags in -lic -ic; do',
  `      p=$("$s" $flags 'printf "\\nPWSENTINEL%s" "$PATH"' 2>/dev/null | sed -n 's/.*PWSENTINEL//p' | tail -n 1)`,
  '      [ -n "$p" ] && { printf "%s" "$p"; return 0; }',
  '    done',
  '  done',
  '  return 1',
  '}',
].join('\n');

/** The same thing as one script: print that machine's login PATH. */
export const LOGIN_PATH_PROBE = `${LOGIN_PATH_FN}\nlogin_path`;

/**
 * The probe, as one shell script. Exported the way the frame codec is exported
 * from `terminal/live.ts`: the only way to exercise the missing and broken
 * branches is to run these exact lines through `hc exec` with a HOME (or a pi)
 * that fails, and a copy in a test is not the thing that ships.
 */
export const PI_PROBE_SCRIPT = [
  LOGIN_PATH_FN,
  `p=$(${PI_LOOKUP})`,
  '[ -n "$p" ] || { echo "PISTATE missing"; exit 0; }',
  'login=$(login_path)',
  'raw=$(env PATH="${login:-$PATH}" "$p" --version 2>&1); code=$?',
  `first=$(printf '%s' "$raw" | head -n 1)`,
  'if [ "$code" -eq 0 ] && [ -n "$first" ]; then',
  '  echo "PISTATE ok $p $first"',
  'else',
  '  echo "PISTATE broken $p $first"',
  'fi',
].join('\n');

function parseProbe(output: string): { state: 'ok' | 'missing' | 'broken'; path: string | null; detail: string | null } {
  const line = output
    .split('\n')
    .map((candidate) => candidate.trim())
    .reverse()
    .find((candidate) => candidate.startsWith('PISTATE ')) ?? '';
  const match = /^PISTATE (ok|missing|broken)(?: (\/\S*))?(?: (.*))?$/.exec(line);
  if (!match) return { state: 'missing', path: null, detail: null };
  return {
    state: match[1] as 'ok' | 'missing' | 'broken',
    path: match[2] ?? null,
    detail: match[3]?.trim() || null,
  };
}

export async function probePi(machine: string | null = null): Promise<PiProbe> {
  const key = machine ?? '';
  const hit = piProbes.get(key);
  // A verified pi stays verified; anything else is worth re-asking.
  if (hit && (hit.result.ok || Date.now() - hit.at < PI_PROBE_TTL_MS)) return hit.result;

  const found = await runHcText(
    ['exec', ...(machine ? ['--on', machine] : []), '--', 'sh', '-c', PI_PROBE_SCRIPT],
    30_000,
  );
  const checkedAt = Date.now();

  let result: PiProbe;
  if (!found.ok) {
    // hc could not ask: not the same fact as "there is no pi", and not worded
    // as one.
    result = { ok: false, path: null, version: null, error: found.error, reason: 'unreachable', checkedAt };
  } else {
    const parsed = parseProbe(found.text);
    if (parsed.state === 'ok' && parsed.path) {
      result = { ok: true, path: parsed.path, version: parsed.detail, error: null, reason: null, checkedAt };
      piPaths.set(key, parsed.path);
    } else if (parsed.state === 'broken') {
      result = {
        ok: false,
        path: parsed.path,
        version: null,
        error: parsed.detail ? `does not run: ${parsed.detail}` : 'does not run',
        reason: 'broken',
        checkedAt,
      };
    } else {
      result = {
        ok: false,
        path: null,
        version: null,
        error: 'not found on PATH, ~/.local/bin or ~/.bun/bin',
        reason: 'missing',
        checkedAt,
      };
    }
  }

  piProbes.set(key, { at: checkedAt, result });
  return result;
}

/**
 * The PATH a *person* gets on that machine, not the one the core inherits.
 *
 * hc spawns with the core's environment, and a core started by an installer or a
 * service has `/usr/bin:/bin:…`. On machine-a that means `pi` is found (it is a
 * `#!/bin/sh` shim) but the `node` its shebang needs is not, because node comes
 * from nvm in `.bashrc` — interactive only. Asking an interactive shell is the
 * honest way to learn what a session would have gotten in a terminal, and it has
 * to be *that machine's* shell: on a Mac a bash-dialect answer has no nvm in it
 * at all (`LOGIN_PATH_FN` says why that cost a session).
 */
const loginPaths = new Map<string, string>();

export async function resolvePath(machine: string | null): Promise<string | null> {
  const key = machine ?? '';
  const known = loginPaths.get(key);
  if (known) return known;

  const found = await runHcText(
    ['exec', ...(machine ? ['--on', machine] : []), '--', 'sh', '-c', LOGIN_PATH_PROBE],
    20_000,
  );
  if (!found.ok) return null;
  // `login_path` prints the PATH alone (the sentinel filtered rc noise inside it),
  // so the answer is the output, not a slice of it.
  const path = found.text.trim();
  if (!path.includes(':')) return null;
  loginPaths.set(key, path);
  return path;
}

/**
 * argv that starts pi the way a person's terminal would: absolute path, plus the
 * interactive PATH so pi's shim can find its own node.
 */
export async function piCommand(machine: string | null, extra: string[] = []): Promise<string[]> {
  const [pi, path] = await Promise.all([resolvePi(machine), resolvePath(machine)]);
  return path ? ['env', `PATH=${path}`, pi, ...extra] : [pi, ...extra];
}

/**
 * The core's own machine list — `hc machine ls`.
 *
 * This is the truth about *which machines the core dials*, and it is richer than
 * the registry: an entry carries the core's state, the hc version on the far
 * side, and the ssh target/`--via` it was added with. A registry row that names
 * a machine the core has never heard of is a config error, and a core entry with
 * no registry row is a machine this app cannot label — both are worth showing,
 * which is why this is read rather than assumed.
 */
export interface CoreMachine {
  name: string;
  state: string;
  target: string | null;
  host: string | null;
  version: string | null;
  via: boolean;
  temporary: boolean;
}

export async function listCoreMachines(): Promise<HcResult<{ machines: CoreMachine[] }>> {
  return runHc<{ machines: CoreMachine[] }>(['machine', 'ls', '--json'], 10_000);
}

/**
 * The home directory on a machine, cached for the process lifetime.
 *
 * `hc run --cwd '~'` does not expand the tilde: it chdirs to a directory named
 * `~`, fails, and reports the failure against the *program* ("cannot start
 * \"/usr/bin/env\": No such file or directory") which sends you looking in
 * entirely the wrong place. So `~` is expanded here, on the right machine.
 */
const homes = new Map<string, string | null>();

export async function homeOf(machine: string | null): Promise<string | null> {
  const key = machine ?? '';
  if (homes.has(key)) return homes.get(key) ?? null;
  const res = await runHcText(
    ['exec', ...(machine ? ['--on', machine] : []), '--', 'sh', '-c', 'printf %s "$HOME"'],
    10_000,
  );
  const home = res.ok ? res.text.trim() : '';
  const value = home.startsWith('/') ? home : null;
  homes.set(key, value);
  return value;
}

/** `~/x` → `/home/user/x` on that machine; other paths pass through. */
export async function expandHome(machine: string | null, path: string): Promise<string | null> {
  if (!path.startsWith('~')) return path;
  const home = await homeOf(machine);
  if (!home) return null;
  if (path === '~') return home;
  if (path.startsWith('~/')) return `${home}/${path.slice(2)}`;
  return null; // `~user/…` is not supported: nobody has asked for it
}

/** Whether a path is a directory on that machine (so a bad cwd fails clearly). */
export async function isDirectory(machine: string | null, path: string): Promise<boolean> {
  const res = await runHcText(
    ['exec', ...(machine ? ['--on', machine] : []), '--', 'sh', '-c', 'test -d "$1" && echo YES', 'sh', path],
    10_000,
  );
  return res.ok && res.text.includes('YES');
}

/** The whole fleet in one call: live terminals, plus each added machine's line. */
export async function listFleet(all = false): Promise<HcResult<ListResult>> {
  return runHc<ListResult>(['ls', '--json', ...(all ? ['--all'] : [])], 20_000);
}

/** The machine a terminal belongs to, as a name hc knows (`machine-a-hc` or null). */
export function machineFor(terminal: Terminal): string | null {
  // The address prefix is the machine; `t7` on the core's own machine has none.
  const slash = terminal.address.indexOf('/');
  return slash > 0 ? terminal.address.slice(0, slash) : null;
}

/**
 * `hc events --json`: one line of snapshot, then one JSON line per change.
 *
 *   {"seq":51,"terminals":[…]}                                   (first)
 *   {"jsonrpc":"2.0","method":"event","params":{"type":"created",
 *     "terminal":"t16","seq":52,"data":{…Terminal}}}
 *
 * Events are invalidation signals, not truth: the handler re-reads the fleet,
 * which is one call. That keeps this module free of merge logic that would
 * have to track hc's every field forever.
 */
export interface HcEvent {
  type: string;
  terminal: string;
  seq: number;
  data: unknown;
}

export interface FleetStreamOptions {
  onSnapshot?: (terminals: Terminal[]) => void;
  onEvent: (event: HcEvent) => void;
  onState?: (state: 'connecting' | 'streaming' | 'down', detail?: string) => void;
  backoffMs?: number[];
}

export class FleetStream {
  private proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | null = null;
  private stopped = false;
  private attempt = 0;
  private readonly backoff: number[];
  private timer?: ReturnType<typeof setTimeout>;
  private state: 'connecting' | 'streaming' | 'down' = 'connecting';
  events = 0;
  reconnects = 0;
  lastEventAt: number | null = null;
  lastError?: string;
  startedAt = Date.now();

  constructor(private readonly opts: FleetStreamOptions) {
    this.backoff = opts.backoffMs ?? [500, 1_000, 2_000, 5_000, 10_000];
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  private setState(state: 'connecting' | 'streaming' | 'down', detail?: string): void {
    this.state = state;
    if (detail) this.lastError = detail;
    this.opts.onState?.(state, detail);
  }

  private open(): void {
    if (this.stopped) return;
    this.setState('connecting');
    let proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
    try {
      proc = Bun.spawn([HC_BIN, 'events', '--json'], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    } catch (err) {
      this.closed(err instanceof Error ? err.message : String(err));
      return;
    }
    this.proc = proc;
    this.setState('streaming');
    this.attempt = 0;
    void this.read(proc);
  }

  private async read(proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) this.line(line);
          nl = buffer.indexOf('\n');
        }
      }
    } catch {
      /* the process died; closed() reports it */
    }
    const stderr = await new Response(proc.stderr).text().catch(() => '');
    await proc.exited.catch(() => -1);
    if (this.proc === proc) this.closed(stderr.trim() || 'stream ended');
  }

  private line(line: string): void {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    // The first line is the snapshot, not an event.
    if (Array.isArray(payload.terminals)) {
      this.opts.onSnapshot?.(payload.terminals as Terminal[]);
      return;
    }

    if (payload.method === 'event') {
      const params = payload.params as { type?: string; terminal?: string; seq?: number; data?: unknown } | undefined;
      if (!params?.type || !params.terminal) return;
      this.events += 1;
      this.lastEventAt = Date.now();
      this.opts.onEvent({
        type: params.type,
        terminal: params.terminal,
        seq: typeof params.seq === 'number' ? params.seq : 0,
        data: params.data,
      });
    }
    // Heartbeats and anything else are ignored on purpose: they carry no state.
  }

  private closed(reason: string): void {
    if (this.stopped) return;
    this.proc = null;
    this.setState('down', reason);
    const delay = this.backoff[Math.min(this.attempt, this.backoff.length - 1)];
    this.attempt += 1;
    this.reconnects += 1;
    this.timer = setTimeout(() => this.open(), delay);
    this.timer.unref?.();
  }

  status(): {
    state: string;
    events: number;
    reconnects: number;
    lastEventAt: number | null;
    lastError?: string;
    uptimeMs: number;
  } {
    return {
      state: this.state,
      events: this.events,
      reconnects: this.reconnects,
      lastEventAt: this.lastEventAt,
      lastError: this.lastError,
      uptimeMs: Date.now() - this.startedAt,
    };
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    try {
      this.proc?.kill();
    } catch {
      /* already gone */
    }
    this.proc = null;
  }
}

/** `hc get <address>` — one terminal, with the fields the fleet view needs. */
export async function getTerminal(address: string): Promise<HcResult<Terminal>> {
  return runHc<Terminal>(['get', address, '--json'], 10_000);
}

/** The screen plus `lines` of history. What `pane read` used to be. */
export async function readTerminal(address: string, lines = 12): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const read = await runHc<{ text?: string }>(['read', address, '--json', '--lines', String(lines)], 30_000);
  if (!read.ok) return { ok: false, error: read.error };
  return { ok: true, text: read.data.text ?? '' };
}

/** Paste text and press Enter, once the program is quiet. What `agent prompt` was. */
export async function sendText(address: string, text: string): Promise<HcResult<Terminal>> {
  return runHc<Terminal>(['send', address, text, '--json'], 120_000);
}

/** Press named keys (`tab`, `enter`, `esc`). What `agent send-keys` was. */
export async function pressKeys(address: string, keys: string[]): Promise<HcResult<Terminal>> {
  return runHc<Terminal>(['keys', address, ...keys, '--json'], 30_000);
}

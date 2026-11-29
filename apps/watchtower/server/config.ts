// Static configuration and defaults for the watchtower gateway.
//
// Environment quirks this file encodes (learned the hard way on Termux):
//   - `/tmp` is Android's and is NOT writable. Every runtime path here lives
//     under $HOME, never /tmp.
//   - `bun` is frequently absent from the non-interactive PATH (it lives in
//     ~/.bun/bin), so binaries are resolved to absolute paths instead of being
//     looked up.
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { parseInstance } from './instance';

export const HOME = homedir();

/**
 * Absolute path to the herdr-core CLI. `HC_BIN` is the whole fleet backend:
 * one core owns the terminals and dials the other machines. The old herdr
 * multiplexer (`~/.config/herdr/herdr.sock`) is not supported.
 */
export const HC_BIN = process.env.HC_BIN ?? join(HOME, '.local/bin/hc');

export const PORT = Number(process.env.PORT ?? 5270);
export const HOST = process.env.HOST ?? '127.0.0.1';

/**
 * Runtime state lives outside the repo, under $HOME.
 *
 * `WATCHTOWER_DATA` is the whole of it: the cache and the machine registry sit
 * under this one directory, so an instance is one path.
 */
export const DATA_DIR = process.env.WATCHTOWER_DATA?.trim() || join(HOME, '.local/share/watchtower');
export const DB_PATH = join(DATA_DIR, 'watchtower.sqlite');

/**
 * Is this host one only this machine can reach?
 *
 * The name, not a socket: `localhost` and `127.0.0.1` and `::1` are the three
 * spellings that mean loopback, and Bun accepts all of them. Anything else —
 * including `0.0.0.0`, which is *every* interface — is reachable by somebody
 * else, and that is the fact the boot guard asks about.
 */
export function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return value === '127.0.0.1' || value === '::1' || value === 'localhost' || value === '0:0:0:0:0:0:0:1';
}

/**
 * The one way to bind a reachable interface with auth off.
 *
 * Deliberately an exact `1` and deliberately loud at boot: a container fixture
 * binds `0.0.0.0` so the host can reach the published port, and that is a
 * legitimate thing to want. What is not legitimate is doing it by accident,
 * which is why the default is to refuse.
 */
export const ALLOW_INSECURE_BIND = process.env.WATCHTOWER_ALLOW_INSECURE_BIND?.trim() === '1';

/**
 * The store's shared secret, when the store is not on this host.
 *
 * Both sides read this one variable: the store refuses to bind a non-loopback
 * address without it, and `storeFetch` attaches it to every request. Unset means
 * "loopback, no credential", which is the single-host model.
 */
export function storeToken(): string | null {
  return process.env.WATCHTOWER_STORE_TOKEN?.trim() || null;
}

/**
 * The store's base URL (projects, workspaces, cards, runs).
 *
 * Read per request, not at boot: it is optional, and an unset value must not be
 * a boot-time decision (dev runs without one and reads a loopback store).
 */
/**
 * Where the board lives: in this process, or in the service beside it.
 *
 * `embedded` is the default and the shape this repo ships: the gateway loads the
 * store's handler and calls it, so the board costs no port, no unit and no
 * second process. `standalone` is the shape a host with more than one gateway
 * needs — a prod instance and a stage instance share one board by sharing one
 * store — and it is what every version before this one ran.
 */
export const STORE_MODE: 'embedded' | 'standalone' =
  process.env.WATCHTOWER_STORE?.trim() === 'standalone' ? 'standalone' : 'embedded';

/**
 * The store's database, when the store is embedded.
 *
 * Under `WATCHTOWER_DATA` so an instance is still one directory; `WATCHTOWER_STORE_DB`
 * still wins for anyone who keeps the file elsewhere. Only read in embedded mode —
 * a standalone store reads the path from its own environment.
 */
export const STORE_DB = process.env.WATCHTOWER_STORE_DB?.trim() || join(DATA_DIR, 'store.sqlite');

export function storeBase(): string {
  return (process.env.WATCHTOWER_STORE_URL?.trim() || 'http://127.0.0.1:5281').replace(/\/+$/, '');
}

/**
 * Where a new, repo-less project's checkout is created by default.
 *
 * A project with no repo *is* its directory, so this is the one path in the app
 * that holds the only copy of the work. It is a single constant on purpose: the
 * create route, the form's prefill and the docs must not each grow their own
 * guess. `~` is expanded on the target machine, not here, so the same default
 * works for a remote host.
 */
export const PROJECTS_ROOT = process.env.PROJECTS_ROOT ?? '~/projects';

/**
 * Where a card's run gets its own checkout.
 *
 * A git worktree per change (`git worktree add`) lives here, one directory per
 * branch: `<root>/<project slug>/<branch slug>`. `~` is expanded on the target
 * machine, like `PROJECTS_ROOT`, so the same default works on a remote host.
 *
 * The root is deliberately *not* under `PROJECTS_ROOT`: that directory is
 * "folders a person owns" (a repo-less project's anchor is created there), and a
 * worktree is machinery that comes and goes with a run.
 */
export const WORKTREES_ROOT = process.env.WORKTREES_ROOT ?? '~/worktrees';

/**
 * Where the built SPA is read from.
 *
 * A plain Vite build lands in `dist/`; a TanStack Start build lands in
 * `dist/client/` with the shell at `dist/client/index.html`. Both are served the
 * same way (`Bun.file` per request), so the only difference is the root, decided
 * once by looking at the disk rather than by a second environment variable that
 * can disagree with what was actually built.
 */
export const DIST_DIR = existsSync(join(import.meta.dir, '..', 'dist', 'client'))
  ? join(import.meta.dir, '..', 'dist', 'client')
  : join(import.meta.dir, '..', 'dist');

export const AUTH_USER = process.env.BASIC_AUTH_USER ?? '';
export const AUTH_PASS = process.env.BASIC_AUTH_PASS ?? '';
/** Ungated only when both are missing — loud warning at boot in that case. */
export const AUTH_ENABLED = AUTH_USER.length > 0 && AUTH_PASS.length > 0;

/**
 * What this gateway *is*, from `WATCHTOWER_INSTANCE` — `kind` or `kind:detail`.
 *
 * One host runs three of them (stage 8075, prod 8076, an evaluation worktree on
 * 8077, from a git worktree) and they all serve the same page, so the
 * process names itself and the shell draws it in the header. Unset is the fleet's
 * own deployment and draws nothing. Parsing and the shape are in
 * `server/instance.ts`; this is only where the environment is read.
 */
export const INSTANCE = parseInstance(process.env.WATCHTOWER_INSTANCE);

export type HostKind = 'hc' | 'offline';

export interface MachineSeed {
  id: string;
  label: string;
  target: string | null;
  host_kind: HostKind;
  /**
   * This machine's name in the hc core's machine list — the string `--on`
   * takes and the prefix of a `machine-a-hc/t7` address. `null` means the core's
   * own machine, whose terminals carry no prefix.
   */
  hc?: string | null;
  /**
   * This machine's id in the store (`vps`, `machine-a`), so a project can find its
   * sessions.
   *
   * `null` is a real answer — the machine is a gateway host, not a store one — but
   * an *absent* key is not: it means a registry written before the rename, and
   * that is warned about at boot rather than joined by some other name.
   */
  store_id?: string | null;
  session: string | null;
  notes: string | null;
}

/**
 * The one machine a gateway always has: the host it is running on.
 *
 * A gateway that has been told no fleet still has itself, and that is the whole
 * of what it may assume: id `local`, named by the machine's own hostname, the
 * hc core's own machine (`hc: null` — its terminals carry no prefix), no board
 * id and no ssh target. Everything else is the operator's to declare.
 */
export function localMachine(hostLabel: string = hostname()): MachineSeed {
  return {
    id: 'local',
    label: hostLabel,
    target: null,
    host_kind: 'hc',
    hc: null, // the core's own machine: terminals are `t7`, no prefix
    store_id: null,
    session: null,
    notes: null,
  };
}

/**
 * Machine registry.
 *
 * The fleet is *data*, because it is not this file's to know: `$WATCHTOWER_MACHINES`
 * (the rows as JSON, or a path to a file holding them) or `machines.json` beside
 * the database. With none of that, a gateway derives exactly one machine — the
 * host it is running on — and shows the core's own machines as `register me`.
 * It never seeds a fleet of its own: a stranger's first boot must not display
 * three machines they do not have, and must not try to publish a socket into a
 * path somebody else's home directory happens to hold.
 *
 * Note this only *adds and updates* rows on an existing database; removing a
 * machine from the file leaves its row behind. Delete the row (or the database)
 * to drop one.
 *
 * Rows are normalised on the way in: `store_id` is the only key this file reads
 * for a machine's id in the store, and there is no fallback. A registry written
 * under an older key therefore yields no store id at all — a boot line naming the
 * machines concerned, not a machine a project is silently placed on under a
 * second name. The fix is one key in one file per host.
 */
function normaliseSeeds(rows: unknown[], source: string): MachineSeed[] {
  const seeds = rows.map((raw) => {
    const row = (raw ?? {}) as Record<string, unknown>;
    // `lens_id` is what this key was called before the module was renamed. A registry
    // written then still has it, and dropping it would silently unplace every machine,
    // so it is read as an alias and named in a warning once.
    const renamed = typeof row.lens_id === 'string' && row.lens_id.trim() ? row.lens_id.trim() : null;
    const declared = typeof row.store_id === 'string' && row.store_id.trim() ? row.store_id.trim() : null;
    if (renamed && !declared) {
      console.warn(`  machines  ${source} uses the old key \`lens_id\` — rename it to \`store_id\``);
    }
    const storeId = declared ?? renamed;
    return { ...(row as unknown as MachineSeed), store_id: storeId };
  });
  const missing = seeds.filter((seed) => !seed.store_id).map((seed) => seed.id);
  if (missing.length > 0) {
    console.warn(
      `  machines  ${source} sets no store_id for ${missing.join(', ')} — projects cannot be placed on those; ` +
        'the registry key is `store_id`',
    );
  }
  return seeds;
}

/** The rows themselves in the environment, or the file they are read from. */
export type MachineRegistrySource = { kind: 'json' } | { kind: 'file'; path: string };

const ENV_REGISTRY = process.env.WATCHTOWER_MACHINES?.trim() ?? '';

/**
 * Where the machine registry is read from — and, for the machines page, where a
 * newly discovered machine is written.
 *
 * `WATCHTOWER_MACHINES` answers in two spellings and both are real: the rows as
 * JSON, or a path to a file holding them. The installers write
 * `WATCHTOWER_MACHINES=$DATA/machines.json` — a path — and this file used to
 * parse the variable as JSON only, so every deployed instance logged
 * `WATCHTOWER_MACHINES is not valid JSON, ignoring` at boot and then read the
 * same file anyway by falling through to the default. A path names a file this
 * process owns; a JSON value is the environment's, and nothing here rewrites it.
 */
export function machineRegistrySource(env: string = ENV_REGISTRY): MachineRegistrySource {
  const looksLikeJson = env.startsWith('[') || env.startsWith('{');
  if (env && looksLikeJson) return { kind: 'json' };
  return { kind: 'file', path: env ? resolve(env) : join(DATA_DIR, 'machines.json') };
}

/** What one registry payload (the env value, or the file's text) actually says. */
type RegistryPayload =
  | { kind: 'rows'; rows: MachineSeed[] }
  | { kind: 'empty' }
  | { kind: 'unreadable'; reason: string };

function readRegistryPayload(text: string, source: string): RegistryPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { kind: 'unreadable', reason: `is not valid JSON (${err instanceof Error ? err.message : String(err)})` };
  }
  if (!Array.isArray(parsed)) return { kind: 'unreadable', reason: 'is not a JSON array of machines' };
  if (parsed.length === 0) return { kind: 'empty' };
  return { kind: 'rows', rows: normaliseSeeds(parsed, source) };
}

/**
 * What a gateway knows about its fleet before it has spoken to the core.
 *
 * `from: 'derived'` is not a fallback fleet, it is the one machine that cannot
 * be wrong: this host. Everything else is the operator's registry or nothing.
 */
export interface MachineRegistryRead {
  /** The rows to seed, in order. Never empty: a gateway that was told nothing still has itself. */
  seeds: MachineSeed[];
  from: 'registry' | 'derived';
  /** Where the rows came from, in the words a boot line uses. */
  source: string;
  /** Worth saying at boot, but not a refusal (an unparsed env value, a file not written yet). */
  note?: string;
  /**
   * A registry the operator provided that cannot be obeyed — empty, or
   * unreadable. This is a **boot refusal**, not a fallback: an empty registry
   * says "no machines" where the app would otherwise derive one, and quietly
   * substituting a different world is how the old built-in fleet kept coming
   * back. `MACHINES` below exits on it.
   */
  fatal?: string;
}

const REGISTRY_FIX = 'name the machines you own, or remove the registry so this gateway derives this host as its only machine';

/**
 * Decide the fleet, in the order the sources are authoritative: the value in the
 * environment, then the file it names (or `machines.json` beside the cache), then
 * — with nothing to read — **this host alone**.
 *
 * The rules worth knowing:
 *   - an explicit registry that parses and is **empty** is a refusal, not a
 *     fleet of zero and not a reason to invent one;
 *   - a registry that exists but does not parse is the same kind of answer: the
 *     operator named it, so the gateway says so instead of serving a different
 *     fleet than the one written down;
 *   - a *missing* file is ordinary (a fresh install, and the path
 *     `WATCHTOWER_MACHINES=$DATA/machines.json` before the machines page has
 *     written it) and derives this host, with a note when the operator named it.
 */
export function resolveMachineRegistry(
  options: { env?: string; dataDir?: string; hostLabel?: string } = {},
): MachineRegistryRead {
  const env = (options.env ?? ENV_REGISTRY).trim();
  const dataDir = options.dataDir ?? DATA_DIR;
  const host = options.hostLabel ?? hostname();

  const derived = (note?: string): MachineRegistryRead => ({
    seeds: [localMachine(host)],
    from: 'derived',
    source: 'this host',
    ...(note ? { note } : {}),
  });
  const refuse = (what: string, note?: string): MachineRegistryRead => ({
    ...derived(note),
    fatal: `${what} — ${REGISTRY_FIX}`,
  });

  let note: string | undefined;
  const source = machineRegistrySource(env);

  if (source.kind === 'json') {
    const payload = readRegistryPayload(env, 'WATCHTOWER_MACHINES');
    if (payload.kind === 'rows') return { seeds: payload.rows, from: 'registry', source: 'WATCHTOWER_MACHINES' };
    if (payload.kind === 'empty') return refuse('WATCHTOWER_MACHINES is an empty array of machines');
    // An env value that does not parse names no file this process owns, so the
    // file is still read — it is this operator's own answer, unlike a seed.
    note = `WATCHTOWER_MACHINES ${payload.reason}; ignoring it`;
  }

  // The file the environment named, or the one beside the cache — the same rule
  // `machineRegistrySource()` states for every caller, with this call's data
  // directory on the default branch so a test can point it at a scratch one.
  const fileSource = source.kind === 'file' ? source : undefined;
  const named = fileSource !== undefined && env.length > 0;
  const path = named && fileSource ? fileSource.path : join(dataDir, 'machines.json');
  let text: string | undefined;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    text = undefined;
  }

  if (text === undefined) {
    return derived(note ?? (named ? `${path} does not exist yet; deriving this host as the only machine` : undefined));
  }

  const payload = readRegistryPayload(text, path);
  if (payload.kind === 'rows') return { seeds: payload.rows, from: 'registry', source: path };
  if (payload.kind === 'empty') return refuse(`${path} is an empty array of machines`, note);
  return refuse(`${path} ${payload.reason}`, note);
}

const REGISTRY: MachineRegistryRead = resolveMachineRegistry();

if (REGISTRY.note) console.warn(`  machines  ${REGISTRY.note}`);

if (REGISTRY.fatal) {
  // Loud on purpose: an empty or broken registry is an instruction, and the one
  // thing a boot must not do is obey it by inventing a fleet or by pretending
  // this gateway has only the machines it can see.
  console.error(`\nwatchtower: ${REGISTRY.fatal}\n`);
  process.exit(1);
}

/**
 * The machines this gateway seeds on boot: the operator's registry, or this host
 * alone. There is no third answer, and nothing personal to anyone in it.
 */
export const MACHINES: MachineSeed[] = REGISTRY.seeds;

/**
 * Delete the socket the retired StreamBridge used to bind in a data directory.
 *
 * The bridge is gone (a chat reads pi's transcript, and the live terminal is the
 * real-time view), so `<data>/stream.sock` is inert state left by an older
 * release. Every boot unlinks it, which is how an instance that upgraded in
 * place — and never removed the file — becomes clean without an operator
 * remembering a one-time step.
 *
 * Deliberately narrow: only a *socket* at that exact name is removed. A regular
 * file or a directory that happens to be called `stream.sock` is somebody
 * else's, and a boot is not the place to delete it. Returns whether a socket was
 * removed, so the caller can say so once instead of every time.
 */
export function retireStreamSocket(dataDir: string = DATA_DIR): boolean {
  const path = join(dataDir, 'stream.sock');
  try {
    if (!lstatSync(path).isSocket()) return false;
    rmSync(path, { force: true });
    return true;
  } catch {
    // ENOENT is the ordinary case: a boot after the first cleanup.
    return false;
  }
}

export function ensureRuntimeDirs(): void {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  if (retireStreamSocket(DATA_DIR)) {
    console.log(`  data    removed ${join(DATA_DIR, 'stream.sock')} (the retired stream bridge's socket)`);
  }
}

// watchtower gateway — layer 3 entry point.
//
// One Bun process serves the API, the built SPA, and (from M1 on) the websocket
// event fan-out. Everything herdr-facing lives in server/fleet/*; this file is
// routing, auth, and process lifecycle only.
//
//   GET /api/health    gateway + local herdr + cache status
//   GET /api/machines  the machine registry with live-ish metadata
//   GET /api/projects  proxy to the store ($WATCHTOWER_STORE_URL, default
//                      http://127.0.0.1:5281) — the one non-herdr upstream
//   POST /api/projects same upstream, creating a project (needs WATCHTOWER_STORE_URL)
//   GET /*             dist/ with SPA fallback (dev falls back to a notice)
//
// Auth is a session cookie carrying a signed JWT, issued by the login form from
// the same `BASIC_AUTH_USER`/`BASIC_AUTH_PASS` pair the env file holds; Basic is
// still accepted for scripts (see server/auth.ts). The browser never holds a
// herdr or SSH credential.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  ALLOW_INSECURE_BIND,
  AUTH_ENABLED,
  AUTH_PASS,
  AUTH_USER,
  DB_PATH,
  DATA_DIR,
  DIST_DIR,
  HOME,
  HC_BIN,
  HOST,
  INSTANCE,
  isLoopbackHost,
  storeToken,
  STORE_DB,
  STORE_MODE,
  PORT,
  ensureRuntimeDirs,
  storeBase,
  PROJECTS_ROOT,
} from './config';
import { useEmbeddedStore, storeIsEmbedded } from './store';
import { readFileSync } from 'node:fs';
import {
  claimProposal,
  confirmProposal,
  deleteCustodianLog,
  deleteQueue,
  findWorktreeByPath,
  isLocalMachine,
  isSessionRevoked,
  listCustodianLogs,
  listMachines,
  listQueue,
  machineCount,
  markMachineSeen,
  releaseProposal,
  remapProjectId,
  renameProjectSnapshot,
  reorderQueue,
  revokeSession,
  upsertQueue,
} from './db';
import { holderFor, lineRanks, nextToStart, prune, queueSlot, type QueueSlot, type QueueTerminal } from './queue';
import { storeFetch } from './store';
import { fleetTree, unregisteredCoreMachines, type FleetAgent } from './fleet/snapshot';
import { machineLivePayload } from './fleet/live';
import { editMachine } from './editMachine';
import { registerMachine } from './registerMachine';
import { askCustodian, CUSTODIAN_PRESETS, type CustodianPreset } from './custodian';
import { cardBrief, listPrompts, resetPrompt, savePrompt, sessionBrief } from './prompts';
import {
  createWorktree,
  gitWorktreesFor,
  listWorktrees,
  projectHasRepo,
  removeWorktree,
  setWorktreePreviewUrl,
} from './worktrees';
import {
  LoginLimiter,
  authenticate,
  clearSessionCookie,
  credentialsMatch,
  crossSiteWrite,
  loadSecret,
  passwordTag,
  secureRequest,
  sessionCookie,
  sessionSeconds,
  signJwt,
} from './auth';
import { computeNudges, machineNames } from './nudges';
import { listCoreMachines, runHcText, resolvePath, expandHome, isDirectory, probePi, getTerminal, statusOf } from './fleet/hc';
import { EventHub } from './fleet/events';
import {
  adoptSession,
  ensureAgentName,
  cancelSession,
  closeSession,
  createSession,
  deleteSession,
  listSessions,
  promptSession,
  reconcileSessions,
  resumeSession,
  sessionRowForApi,
  sessionUsage,
  transcriptFor,
  type SessionRecord,
} from './sessions/lifecycle';
import { listModelsCached, machineForSession, readLiveModel, sessionModels, switchModel } from './sessions/models';
import { listDirectories, resolveDirectory } from './sessions/dirs';
import { listTree, readFileForSession } from './files';
import { attachTerminal, type AttachHandle } from './terminal/live';
import { STT_MAX_BYTES, STT_MAX_SECONDS, sttConfig, sttEnabled, sttPrompt, takeSttSlot, transcribeClip } from './stt';
import {
  deleteVerdict,
  deriveRun,
  handoffMoves,
  handoffOf,
  proposalSourceOf,
  stalledRun,
  type CardRun,
  type DeleteVerdict,
  type Handoff,
  type ProposalSource,
} from './board';
// The store's contract (plan W3). Types only, deliberately: the gateway ships as a
// flat tarball with no `node_modules`, so a runtime import of a workspace package
// would leave the release broken (§5). `Task` replaces the hand-copied `CardRow`.
import type { Task } from '@watchtower/contract';
import { handlePiAudit } from './piAuditRoutes';
import { fallbackFor } from './staticFiles';
import { auditMachineById } from './piAudit';

ensureRuntimeDirs();

// ── Layer 3: browser fan-out ──────────────────────────────────────────
// Browsers are told *that* something changed, not what: the payload would be a
// second, weaker copy of state herdr already owns. The UI refetches /api/fleet,
// which reconciles from an authoritative snapshot.
/** What a browser socket is for: plain fleet invalidation, or one live terminal. */
interface TerminalSocketData {
  kind: 'terminal';
  terminal: string;
  cols: number;
  rows: number;
  attach: AttachHandle | null;
}
type ClientData = { kind?: never } | TerminalSocketData;
type Client = import('bun').ServerWebSocket<ClientData>;
/** Fleet-invalidation subscribers only; kept apart so the terminal union cannot leak into them. */
type SessionSocket = import('bun').ServerWebSocket<{ kind?: never }>;

/** Clamp a number into a range, for sizes that come from a URL. */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Runs `fn` over every item with at most `limit` in flight, and resolves when
 * all have finished.
 *
 * For the board's join: each card's `hc get`/transcript read is an independent
 * round trip (an ssh one on a remote terminal), and doing them one after another
 * made a cold read cost the sum of every round trip instead of the slowest few.
 * The cap is what keeps that from turning into an unbounded herd of ssh sessions
 * on a shared core when a board has a hundred settled cards.
 */
async function forEachLimit<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (let index = next++; index < items.length; index = next++) {
      await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
}
const clients = new Set<SessionSocket>();

function broadcast(message: unknown): void {
  const text = JSON.stringify(message);
  for (const client of clients) {
    try {
      client.send(text);
    } catch {
      clients.delete(client);
    }
  }
}

// ── Layer 2: the fleet ────────────────────────────────────────────────
// There is no per-machine transport to bring up: the hc core already dials
// every machine, and one `hc events` stream carries their changes.
//
// ── Layer 2c: subscription manager ────────────────────────────────────
// One stream for the whole fleet. Events are invalidation signals: each one is
// broadcast to browsers and coalesced into one `hc ls` re-read.
const hub = new EventHub({
  onEvent: (event) =>
    broadcast({ type: 'fleet-changed', machineId: event.machineId, kind: event.kind, at: event.at }),
});

hub.start();

// Repair the local view of anything a previous run left half-created, and
// settle rows whose panes have since gone.
void reconcileSessions().then(({ checked, changed }) => {
  if (checked > 0) console.log(`  sessions reconcile: ${checked} checked, ${changed} updated`);
});

const STARTED_AT = Date.now();



/** The core's own line: enough for the Gateway tab to say what is running. */
function hcStatus(): { ok: boolean; version?: string; socket?: string; status?: string; error?: string } {
  try {
    const proc = Bun.spawnSync([HC_BIN, 'server', 'status', '--json'], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 5_000,
    });
    if (proc.exitCode !== 0) {
      return { ok: false, error: proc.stderr.toString().trim() || `exit ${proc.exitCode}` };
    }
    const parsed = JSON.parse(proc.stdout.toString()) as {
      version?: string;
      pid?: number;
      live?: number;
      finished?: number;
    };
    return {
      ok: true,
      version: parsed.version,
      status: `pid ${parsed.pid ?? '?'} · ${parsed.live ?? 0} live · ${parsed.finished ?? 0} finished`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}


/**
 * The store contract this gateway is written against (plan W3).
 *
 * A copy, not an import: the gateway ships as a flat tarball with no
 * `node_modules` (§5), so `CONTRACT_VERSION` from `packages/contract` cannot be
 * imported at runtime. `checkStoreContract` below is what keeps the copy honest —
 * it asks the store and says so when the two disagree.
 */
const CONTRACT_VERSION = 4;

/** The store's port in standalone mode, for `/api/health`. Never the whole URL. */
function storeBasePort(): number {
  try {
    const parsed = new URL(storeBase());
    return parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  } catch {
    return 5281;
  }
}

/**
 * Which build this is: the commit and the release stamp, from `.release-id`.
 *
 * A release prefix keeps `.release-id` (`20261129T020335059666363Z-7520143`) beside
 * `server/`, and `release.sh` writes it on every swap. A checkout has no such file,
 * so this is `null` there — which is the honest answer, not a zero.
 *
 * It exists because `version` cannot tell builds apart: every instance of 0.1.1
 * reports `0.1.1`, and the question "which instance am I looking at" is answered by
 * the commit, not by the release number.
 */
const BUILD = (() => {
  try {
    const id = readFileSync(new URL('../.release-id', import.meta.url), 'utf8').trim();
    const match = /^(\d{8}T\d+Z)-([0-9a-f]{7,40})$/.exec(id);
    if (!match) return null;
    const [, stamp, commit] = match;
    return {
      commit,
      releasedAt: `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`,
    };
  } catch {
    return null;
  }
})();

/**
 * The version this build is, read from the package.json beside `server/`.
 *
 * It used to be a literal here, which made five places to bump for one release
 * (four package.json files and this line) and one of them always forgotten. Both
 * layouts have the file next to the code: `apps/watchtower/package.json` in the
 * repo, `<prefix>/package.json` in a release. A parse failure is not worth a crash
 * on a health route, so it degrades to `unknown` — which is a version nobody ships
 * by accident.
 */
const VERSION = (() => {
  try {
    return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string })
      .version ?? 'unknown';
  } catch {
    return 'unknown';
  }
})();

/** One `GET /health` at boot: log the store's contract, warn loudly on drift. */
/**
 * Refuse to start a gateway the network can reach without a password.
 *
 * A warning is not a control: this process starts terminals that run arbitrary
 * code on every machine in the fleet, so "auth is off" is only acceptable when
 * nobody but this machine can connect. `WATCHTOWER_ALLOW_INSECURE_BIND=1` is the
 * single, named exception — a container publishing `0.0.0.0` inside a private
 * docker network is a real need, and it says so out loud at boot.
 *
 * Returns false (after saying why) rather than throwing, because the caller is
 * boot: the process must exit with a sentence a person can act on, not a stack.
 */
function bindIsAllowed(): boolean {
  if (AUTH_ENABLED || isLoopbackHost(HOST) || ALLOW_INSECURE_BIND) return true;
  console.error(
    `watchtower: refusing to bind ${HOST} without credentials — anyone who can reach this port could start ` +
      'a session on your machines.\n' +
      '  set BASIC_AUTH_USER and BASIC_AUTH_PASS, or bind HOST=127.0.0.1, or set\n' +
      '  WATCHTOWER_ALLOW_INSECURE_BIND=1 if the interface really is private.',
  );
  return false;
}

/**
 * Boot the board in this process, when that is the shape this host runs.
 *
 * The store's handler is the same one its own server would pass to `Bun.serve`, so
 * this is not a second implementation of the routes: it is the same routes with the
 * socket taken out. Done before the gateway binds, because a board that cannot open
 * its database is a startup failure — the failure this arrangement exists to make
 * loud instead of a `502` on the first request that touches a project.
 */
/**
 * Does this instance deliberately keep its own board?
 *
 * Only meaningful when the board is embedded and something already answers on the
 * store port: the demo and a second instance on a busy host set it, the accident the
 * guard exists for does not.
 */
function storeOwnsItsBoard(): boolean {
  return process.env.WATCHTOWER_STORE_OWN?.trim() === '1';
}

async function startEmbeddedStore(): Promise<void> {
  if (STORE_MODE !== 'embedded') return;
  // An old `hc-watchtower-store.service` still running is a second writer on one
  // SQLite file: two archive sweeps, two caches, and bugs that look like corruption.
  const busy = await fetch('http://127.0.0.1:5281/health', { signal: AbortSignal.timeout(600) })
    .then((res) => res.ok)
    .catch(() => false);
  // The check catches the accident — an upgrade that embedded the board while the
  // old service kept running. A second *deliberate* instance on the same host is a
  // different thing, and the port cannot tell them apart, so the operator says so
  // once: `WATCHTOWER_STORE_OWN=1` means "this board is its own, not the service".
  if (busy && !storeOwnsItsBoard()) {
    console.error(
      'watchtower: a store is already listening on 127.0.0.1:5281, and this gateway embeds its own.\n' +
        '  Two writers on one board: stop the old service (systemctl disable --now hc-watchtower-store),\n' +
        '  run this gateway with WATCHTOWER_STORE=standalone to keep using it, or set\n' +
        '  WATCHTOWER_STORE_OWN=1 when this instance deliberately keeps a board of its own.',
    );
    process.exit(1);
  }
  const { createStore } = await import('@watchtower/store');
  const store = createStore({ dbPath: STORE_DB });
  useEmbeddedStore(store.handler);
  console.log(`  store    embedded at ${store.dbPath}`);
}

async function checkStoreContract(): Promise<void> {
  const base = storeBase();
  try {
    const res = await storeFetch(`/health`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) {
      console.warn(`  store    cannot check — ${base}/health answered ${res.status}`);
      return;
    }
    const body = (await res.json()) as { contract?: unknown };
    if (body.contract === CONTRACT_VERSION) {
      console.log(`  store    contract ${body.contract}`);
      return;
    }
    console.warn(
      `  store    CONTRACT MISMATCH — this gateway expects ${CONTRACT_VERSION}, the store at ${base} reports ` +
        `${JSON.stringify(body.contract)}; card reads will answer 502 contract_mismatch until they agree`,
    );
  } catch (err) {
    // Not fatal, same as the pi probe: the store may simply be starting, and every
    // route that does not read a card works without it. The board's 502 is the
    // per-request version of this line.
    console.warn(`  store    cannot check — ${storeReason(err)}`);
  }
}

/**
 * A project that the store renumbered, seen from this cache's side.
 *
 * The store used to derive a project's id from its name; it assigns one now, so
 * the ids this cache wrote down before that (`p_etch`) name nothing. The project
 * read carries `legacyId` for exactly this: one pass moves this cache's own
 * references — a session's project, a custodian question — onto the new id, so a
 * renumbering does not quietly empty every project's sessions tab. Runs once per
 * process (the ids only change when the store migrates, which is once), retried
 * on the project read if the store was not up at boot.
 */
let projectIdsReconciled = false;

interface StoreProjectRow {
  id: string;
  name: string;
  legacyId?: string | null;
}

function reconcileProjectRows(rows: unknown): number {
  if (!Array.isArray(rows)) return 0;
  let changed = 0;
  for (const row of rows as StoreProjectRow[]) {
    if (!row || typeof row.id !== 'string' || typeof row.legacyId !== 'string') continue;
    changed += remapProjectId(row.legacyId, row.id);
  }
  if (changed > 0) console.log(`  projects ${changed} cached reference(s) moved onto the store's assigned ids`);
  projectIdsReconciled = true;
  return changed;
}

async function reconcileProjectIds(): Promise<void> {
  try {
    const res = await storeFetch(`/projects`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return;
    reconcileProjectRows(await res.json());
  } catch {
    // The store may simply be starting: the project read retries this.
  }
}

/**
 * How many cards of this project point at each directory.
 *
 * The worktree list shows it so a person can see which checkout is in use
 * *before* starting a run in it — the same fact `checkout_busy` is about, said
 * earlier. Best effort by design: a missing store is a count of zero, never a
 * failed read of the list itself.
 */
async function countCardsByCwd(projectId: string): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  try {
    const res = await storeFetch(`/tasks?project=${encodeURIComponent(projectId)}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return counts;
    const rows = (await res.json()) as Array<{ cwd?: string | null }>;
    for (const row of rows) {
      if (!row.cwd) continue;
      counts.set(row.cwd, (counts.get(row.cwd) ?? 0) + 1);
    }
  } catch {
    /* the count is decoration; the list is the answer */
  }
  return counts;
}

/** The project a card belongs to, for the session row's label. Best effort: a
 * session with a project id but no name is still correctly scoped. */
async function projectNameOf(projectId: string): Promise<string | null> {
  try {
    const res = await storeFetch(`/projects`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as Array<{ id: string; name: string }>;
    return rows.find((row) => row.id === projectId)?.name ?? null;
  } catch {
    return null;
  }
}

/**
 * The store answers a card shape this gateway was not written for.
 *
 * A response that parses as JSON but is missing `title` or `state` used to fail
 * later and somewhere else — `card.title.toLowerCase()` threw a 500 deep inside
 * a start, and the board rendered a card that was not one. This error carries
 * the two facts a person needs (`expected`, `got`) so the route can answer
 * `502 {error:'contract_mismatch'}` instead.
 */
class ContractMismatch extends Error {
  constructor(readonly expected: string, readonly got: string) {
    super(`contract mismatch: expected ${expected}, got ${got}`);
    this.name = 'ContractMismatch';
  }
}

/** The shape of a value, in one word, for a `contract_mismatch` body. */
function describeShape(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `array(${value.length})`;
  return typeof value;
}

/**
 * The fields every card must carry for anything here to read it. Shape, not
 * enum: a lane this gateway has not heard of is a UI gap, not a broken read.
 */
function assertCards(payload: unknown): Task[] {
  if (!Array.isArray(payload)) throw new ContractMismatch('an array of cards', describeShape(payload));
  for (const row of payload) {
    if (!row || typeof row !== 'object') throw new ContractMismatch('card objects', describeShape(row));
    const card = row as Record<string, unknown>;
    for (const field of ['id', 'projectId', 'title', 'state'] as const) {
      if (typeof card[field] !== 'string') {
        throw new ContractMismatch(`card.${field} (string)`, describeShape(card[field]));
      }
    }
  }
  return payload as Task[];
}

/** The `contract_mismatch` answer, or null when the error is something else. */
function contractMismatchResponse(err: unknown): Response | null {
  if (!(err instanceof ContractMismatch)) return null;
  return json({ error: 'contract_mismatch', expected: err.expected, got: err.got }, 502);
}

async function readCard(id: string): Promise<Task | null> {
  const res = await storeFetch(`/tasks`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(3_000),
  });
  if (!res.ok) throw new Error(`the store answered ${res.status}`);
  const rows = assertCards(await res.json());
  return rows.find((row) => row.id === id) ?? null;
}

async function patchCard(id: string, patch: Record<string, unknown>): Promise<void> {
  const res = await storeFetch(`/tasks/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(patch),
    signal: AbortSignal.timeout(3_000),
  });
  if (!res.ok) throw new Error(`the store answered ${res.status}`);
}

/**
 * Records the cost of a card's settled run on the card itself.
 *
 * A card in `done` is finished work, and what it cost is part of that record —
 * so it is written to the store, which outlives this cache and is shared with
 * every other gateway on the host. Two guards keep the write off a poll loop:
 * only a card whose run is `finished` (a settled turn) has a total to record, and
 * only a card that has none yet is written to; a failure is retried after
 * `USAGE_MIRROR_RETRY_MS` rather than on every read.
 *
 * The PATCH is deliberately the card's own `usage` field, not a second table:
 * the archive reads a card, and a card that carries its cost needs no join, no
 * session row and no ssh to answer what it cost.
 */
async function applyUsage(cards: BoardCard[]): Promise<void> {
  // `sessionUsage` can be an `hc file read` (an ssh round trip on a remote
  // machine) for a finished card whose cost was never recorded — the state a
  // card archived before this feature existed is in. One card at a time made a
  // board holding many such cards stall; they are independent, so they go
  // together. The PATCHes are per-card and `usage` is the card's own field, so
  // nothing here races a sibling.
  const USAGE_CONCURRENCY = 8;
  await forEachLimit(cards, USAGE_CONCURRENCY, async (card) => {
    if (!card.sessionId || card.usage || card.run.state !== 'finished') return;
    const triedAt = usageMirrored.get(card.id) ?? 0;
    if (Date.now() - triedAt < USAGE_MIRROR_RETRY_MS) return;
    const usage = await sessionUsage(card.sessionId, { turn: card.run.turn });
    if (!usage) return;
    usageMirrored.set(card.id, Date.now());
    try {
      await patchCard(card.id, { usage });
      card.usage = usage;
    } catch (err) {
      // The card keeps no cost, and the archive falls back to the session's own
      // record. A board read must not fail because a write about money did.
      console.warn(
        `  card ${card.id}: could not record its run's cost: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });
}

/** Cards whose cost this process has already tried to record, and when. */
const usageMirrored = new Map<string, number>();
const USAGE_MIRROR_RETRY_MS = 10 * 60_000;

/** Every card, or one project's. Watchtower owns them; this only reads. */
async function readTasks(projectId?: string): Promise<Task[]> {
  const query = projectId ? `?project=${encodeURIComponent(projectId)}` : '';
  const res = await storeFetch(`/tasks${query}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(3_000),
  });
  if (!res.ok) throw new Error(`the store answered ${res.status}`);
  return assertCards(await res.json());
}

/** A card, plus the run its `sessionId` points at. Derived, never stored. */
interface BoardCard extends Task {
  run: CardRun;
  /**
   * Its place in a checkout's queue, if a person asked for one — `QueueSlot` in
   * `server/queue.ts`, the row's own target included. The type lives there because
   * the rule does: the target is the queue row's checkout, never the card's run's.
   */
  queue: QueueSlot | null;
}

/**
 * How long a transcript's claim is trusted before it is read again.
 *
 * Reading a transcript is an `hc file read` (an ssh round trip for a remote
 * machine), so the board poll — not the agent — pays for it. The cache is keyed
 * by session *and turn*: a claim can only be the last thing an agent said in a
 * turn, so a new turn is a new question, and the old answer must not be reused.
 * A negative answer expires faster than a positive one, because pi flushes the
 * last message a moment after hc reports the status as settled — caching "no
 * claim" forever would be caching a race.
 */
const HANDOFF_TTL_MS = 10_000;
const HANDOFF_NONE_TTL_MS = 30_000;
const handoffSeen = new Map<string, { at: number; value: Handoff | null }>();
/** One PATCH per card per run: two board reads racing must not move it twice. */
const handoffInFlight = new Set<string>();
/** Cards moved this minute, so a stale read cannot bump `updatedAt` twice. */
const handoffMoved = new Map<string, number>();
const HANDOFF_MOVED_MS = 60_000;

async function handoffFor(sessionId: string, turn: number | null): Promise<Handoff | null> {
  const key = `${sessionId}:${turn ?? 0}`;
  const seen = handoffSeen.get(key);
  if (seen && Date.now() - seen.at < (seen.value ? HANDOFF_TTL_MS : HANDOFF_NONE_TTL_MS)) return seen.value;
  let value: Handoff | null = null;
  try {
    // The last few messages are enough: `handoffOf` only reads the final
    // assistant message, and a 200-message read of a long run is waste here.
    const read = await transcriptFor(sessionId, 20);
    if (read.ok) value = handoffOf(read.items);
  } catch {
    value = null; // a transcript that cannot be read is not a claim
  }
  handoffSeen.set(key, { at: Date.now(), value });
  return value;
}

/**
 * The join key for a terminal name.
 *
 * `hc` collapses repeated dashes in the name it stores (`under-project-view-
 * remove--4a39` from `agentNameFor` arrives as `under-project-view-remove-4a39`),
 * so a fallback that matched the composed name verbatim never joined anything.
 * Both sides go through this, which also makes the match tolerant of the
 * punctuation hc already refused.
 */
function slugKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The board, as one read: cards from watchtower, runs joined from this process.
 *
 * Two facts meet here — a card's `sessionId` (watchtower's id space) and a
 * terminal address (hc's, per machine) — and the session row is the only bridge,
 * which is why the join is `${machine_id}/${pane_id}` and not `t7`: that address
 * exists on every machine.
 */
async function boardFor(projectId?: string): Promise<BoardCard[]> {
  const cards = await readTasks(projectId);
  const sessions = new Map(listSessions().map((session) => [session.id, session]));
  const terminals = new Map<string, { agent: FleetAgent; address: string }>();
  // The same terminals the run join reads, flattened for the queue: "is anything
  // working in this directory" is a question about a *directory*, not about one
  // card's pane, so it needs the whole list, not a lookup by address.
  const allTerminals: QueueTerminal[] = [];
  const byName = new Map<string, { agent: FleetAgent; address: string }>();
  const hcNames = new Map(listMachines().map((machine) => [machine.id, machine.hc_name]));
  for (const machine of await fleetTree()) {
    const hcName = hcNames.get(machine.id) ?? null;
    for (const agent of machine.agents) {
      // The address `hc get` wants: a machine's own terminal has no prefix.
      const entry = { agent, address: hcName ? `${hcName}/${agent.pane_id}` : agent.pane_id };
      terminals.set(`${machine.id}/${agent.pane_id}`, entry);
      allTerminals.push({
        machineId: machine.id,
        paneId: agent.pane_id,
        name: agent.name,
        cwd: agent.cwd,
        live: true, // fleetTree reads live terminals only; a gone one is absent
        status: agent.status,
      });
      // A run started by another instance (dev, argus) has no session row here,
      // and a missing row is not proof that nothing is running — the slug hc
      // shows as the terminal's name is the same one `agentNameFor` composed.
      if (agent.name) byName.set(`${machine.id}/${slugKey(agent.name)}`, entry);
    }
  }

  // The join is cheap; the two questions after it are not. `settledFor` is an
  // `hc get` per settled card and `handoffFor` a transcript read per finished
  // one, and on a remote terminal each is an ssh round trip of a third of a
  // second. Asking them one card at a time made a cold all-project read (21
  // settled cards on the live fleet) cost seconds — and because the page polls
  // the whole board every 15 s, just as `SETTLED_TTL_MS` expires, every poll paid
  // it. The cards are independent, so they go together, a bounded few at a time.
  const SETTLED_CONCURRENCY = 8;
  const out: BoardCard[] = new Array(cards.length);
  await forEachLimit(cards, SETTLED_CONCURRENCY, async (card, index) => {
    const session = card.sessionId ? sessions.get(card.sessionId) : null;
    const key = session?.pane_id ? `${session.machine_id}/${session.pane_id}` : null;
    // When this gateway has no session row (a run started by another instance),
    // the terminal's own name is the only join left.
    const entry =
      (key ? terminals.get(key) : undefined) ??
      byName.get(`${card.machineId ?? 'local'}/${slugKey(agentNameFor(card))}`);
    const agent = entry?.agent;
    // A run this process did not create still has a start: hc's creation stamp.
    // Synthesising the fields the derivation reads keeps one set of rules.
    const runSession = session ?? (agent ? { state: 'running', kind: 'pi', created_at: agent.created_ms, error: null } : null);
    const run = deriveRun(
      card,
      runSession,
      agent
        ? {
            live: true, // fleetTree reads live terminals only; a gone one is absent
            status: agent.status,
            turn: agent.turn,
            statusMs: agent.status_ms,
            reason: agent.reason,
            exitCode: agent.exit_code,
          }
        : null,
    );
    if (agent) {
      // `hc ls` says *that* a program settled; only `hc get` says *when* and
      // *since when*. One call per settled card, cached for a poll.
      if (entry && (run.state === 'finished' || run.state === 'blocked')) {
        const settled = await settledFor(entry.address);
        if (settled?.statusMs) run.settledAt = settled.statusMs;
        if (run.startedAt === null) run.startedAt = settled?.createdMs ?? null;
      }
      // Only a settled run can have a claim: a working one has not said anything last.
      if (card.sessionId && run.state === 'finished') run.handoff = await handoffFor(card.sessionId, run.turn);
    }
    out[index] = { ...card, run, queue: null };
  });

  // Before the queue, deliberately: the hand-off is what frees a checkout on its
  // own (`doing → review` needs no person), so a card that just claimed review
  // starts the card waiting behind it in this same read rather than the next one.
  await applyHandoffs(out);
  // The other line an agent may write: a card it proposes. Same read, same
  // "the last message decides" rule — the write is this process's, and it lands
  // in `backlog` where a person triages it.
  await applyProposals(sessions, terminals, projectId);
  // The fallback for a run that never claimed: a card in `doing` holds its
  // checkout, so leaving it there refuses the queue behind it for as long as
  // nobody notices. Same move, same lane, a second trigger.
  await applyStalls(out);
  // A settled run's cost is recorded after the hand-off, because the move may
  // have taken the card out of `doing` and the card is what keeps the record.
  await applyUsage(out);
  await drainQueue(out, allTerminals, sessions, projectId === undefined, listSessions());
  return out;
}

/**
 * Attaches each card's place in a checkout's queue, and starts the first one the
 * checkout is free for.
 *
 * `prune` is pure and only filters its answer, so a row for a card this read did
 * not ask for (another project's board) stays in the table untouched — the pills
 * and the start are scoped to the cards in hand, while the start itself is still
 * guarded by `startTask`, which reads *every* card.
 *
 * One thing here is *not* scoped to the cards in hand — the deletion below — and
 * it is the one thing that has to be careful: a board read scoped to a single
 * project must never clear another project's queue.
 */
async function drainQueue(
  cards: BoardCard[],
  terminals: QueueTerminal[],
  sessions: Map<string, { state: string }>,
  /** True when `cards` is every card watchtower has, not one project's. */
  everyProject: boolean,
  /** The full session rows: the queue needs `pane_id` to know what to close. */
  sessionRows: Array<{ id: string; machine_id: string; pane_id: string | null; state: string }>,
): Promise<void> {
  // The table is snake_case because it is a table; the rules are camelCase because
  // they are not — this is the one place the two meet.
  const stored = listQueue().map((row) => ({
    cardId: row.card_id,
    machineId: row.machine_id,
    cwd: row.cwd,
    requestedAt: row.requested_at,
  }));
  const rows = prune(stored, cards);

  // A request is over the moment its card leaves `ready`, so the row is deleted,
  // not merely hidden: a hidden one comes back the moment the card is dragged
  // back to ready for a re-run, and the gateway would start it by itself — an
  // automatic start nobody asked for, which is the worst thing a queue can do.
  //
  // Two ways to be sure the row is really over, and nothing else is touched: the
  // card is in this read (whatever its state), or the read was the whole board and
  // watchtower no longer has the card at all. A row for a card a *project-scoped*
  // read did not ask for is not stale — it is another project's, and deleting it
  // here is how opening one project would empty another one's queue.
  const kept = new Set(rows.map((row) => row.cardId));
  const held = new Set(cards.map((card) => card.id));
  const dropped = new Set<string>();
  for (const row of stored) {
    if (!kept.has(row.cardId) && (held.has(row.cardId) || everyProject)) {
      deleteQueue(row.cardId);
      dropped.add(row.cardId);
    }
  }

  // The ranks come from the whole table, not from `rows`: a project read holds
  // some of a checkout's cards, and "2nd of 2" for the second of three would be
  // the pill lying about the wait. A row this read just deleted is not in the
  // line any more, so it is not counted either.
  const ranks = lineRanks(stored.filter((row) => !dropped.has(row.cardId)));
  const slots = new Map<string, QueueSlot>();
  for (const row of rows) {
    const rank = ranks.get(row.cardId)!;
    // The row's target, not the card's: that is what lets the board renumber one
    // line before the answer arrives. See `queueSlot`.
    slots.set(row.cardId, queueSlot(row, holderFor(row, cards, terminals, sessions), rank));
  }
  for (const card of cards) card.queue = slots.get(card.id) ?? null;

  const next = nextToStart(rows, cards, terminals, sessions);
  // One start per card at a time: every open tab polls the board, so without
  // this two reads seconds apart would both see the same free checkout and both
  // create a session. The second would be refused by `startTask`'s own re-read,
  // but betting the one-run-per-checkout rule on two reads landing in the right
  // order is not a bet worth placing.
  if (!next || queuedStarts.has(next.cardId)) return;
  queuedStarts.add(next.cardId);

  // One agent per directory, not one *run*: a handed-off card leaves its pi
  // sitting idle at the prompt in the checkout we are about to use, so the next
  // keystroke there would be a second editor — the very thing the refusal above
  // exists to prevent. The closed session keeps its transcript, so a person can
  // reopen it; the card shows `finished` (see `deriveRun`), not a failure.
  await closeSettledInCheckout(next, cards, terminals, sessionRows);

  void startTask(next.cardId, { machineId: next.machineId, cwd: next.cwd })
    .then(async (res) => {
      if (res.ok) {
        // The request has been honoured, so the row goes now rather than on the
        // next poll — a card whose `doing` write failed would otherwise keep
        // reporting itself as queued behind its own terminal.
        deleteQueue(next.cardId);
        console.log(`  card ${next.cardId} started from the queue`);
        return;
      }
      // The row stays. A checkout another project's card holds, a machine that is
      // down, a brief that was emptied — each is a reason to wait, not a reason
      // to forget the request a person made.
      let detail = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { detail?: string; error?: string };
        detail = body.detail ?? body.error ?? detail;
      } catch {
        /* the status is the answer; the body is a bonus */
      }
      console.warn(`  queued card ${next.cardId} did not start: ${detail}`);
    })
    .catch((err) => {
      // A failed start must not throw out of `boardFor`: the board is the only
      // page the queue is visible on, and a 500 here would hide the very pill
      // that explains why nothing happened.
      console.warn(`  queued card ${next.cardId} did not start: ${err instanceof Error ? err.message : String(err)}`);
    })
    .finally(() => queuedStarts.delete(next.cardId));
}

/** The queued starts this process has in flight; see `drainQueue`. */
const queuedStarts = new Set<string>();

/**
 * Take a settled agent out of the checkout the queue is about to use.
 *
 * A handed-off run leaves its pi idle at the prompt in the same directory, so
 * the next keystroke there would be a second editor in one checkout — the exact
 * failure the `checkout_busy` refusal exists to prevent. Only a session this
 * process owns, whose card has already left `doing` (so the board itself says
 * the run is over), is closed: a card this read does not hold is not evidence
 * the run ended, and a `blocked` agent is waiting for an answer that killing it
 * would drop. The transcript survives, and `deriveRun` shows the card as
 * `finished` rather than a failure.
 */
async function closeSettledInCheckout(
  next: { machineId: string; cwd: string },
  cards: BoardCard[],
  terminals: QueueTerminal[],
  sessionRows: Array<{ id: string; machine_id: string; pane_id: string | null; state: string }>,
): Promise<void> {
  const byPane = new Map(sessionRows.map((row) => [`${row.machine_id}/${row.pane_id}`, row]));
  const bySession = new Map(cards.map((card) => [card.sessionId, card]));
  for (const terminal of terminals) {
    if (terminal.machineId !== next.machineId || terminal.cwd !== next.cwd) continue;
    if (!terminal.live || (terminal.status !== 'done' && terminal.status !== 'idle')) continue;
    const session = byPane.get(`${terminal.machineId}/${terminal.paneId}`);
    if (!session || session.state !== 'running') continue;
    const owner = bySession.get(session.id);
    if (!owner || owner.state === 'doing' || owner.state === 'ready') continue;
    const closed = await closeSession(session.id);
    console.log(
      `  closed ${terminal.paneId} in ${next.cwd} before the queued start${closed.ok ? '' : ` (${closed.error})`}`,
    );
  }
}

/**
 * What `hc get` adds to a settled terminal: when it stopped, and any message.
 *
 * `hc ls` reports no timestamps at all (the same reason `LiveTerminal` carries
 * `session_created_ms`), so "finished 4m ago" is one call — but only for cards
 * that already settled, and only once per poll.
 */
const SETTLED_TTL_MS = 15_000;
const settledSeen = new Map<
  string,
  { at: number; value: { status: string | null; statusMs: number | null; createdMs: number | null } | null }
>();

async function settledFor(
  address: string,
): Promise<{ status: string | null; statusMs: number | null; createdMs: number | null } | null> {
  const seen = settledSeen.get(address);
  if (seen && Date.now() - seen.at < SETTLED_TTL_MS) return seen.value;
  const res = await getTerminal(address);
  const value = res.ok
    ? {
        status: statusOf(res.data),
        statusMs: res.data.status_ms ?? null,
        createdMs: typeof res.data.created_ms === 'number' ? res.data.created_ms : null,
      }
    : null;
  settledSeen.set(address, { at: Date.now(), value });
  return value;
}

/**
 * The one write this file does to a card on its own account.
 *
 * An agent that ends its final message with `HANDOFF: review`, on a run that has
 * settled, has said "this is reviewable" — and review is not a verdict: a person
 * still decides `done`. So moving it is recording the agent's claim, not making
 * one; the guard that matters (an agent never moves its own card to `done`) is
 * untouched, and `blocked` never moves anything.
 */
async function applyHandoffs(cards: BoardCard[]): Promise<void> {
  for (const card of cards) {
    // The three conditions are board.ts's (`handoffMoves`), not this loop's:
    // `tests/boardLive.test.ts` asserts "moved once, and not again" against the
    // same function, so the rule cannot drift out from under that test.
    if (!handoffMoves(card, card.run)) continue;
    await moveToReview(card, `the agent claimed it, and the run settled`);
  }
}

/**
 * How long a session's turn is trusted before its transcript is read again.
 *
 * The same shape as the hand-off cache and for the same reason: reading a
 * transcript is an `hc file read` (an ssh round trip on a remote machine), so the
 * board poll pays for it, not the agent. Keyed by session *and turn* — a new turn
 * is a new chance to read — and a closed session's last turn is final, so that
 * key is read once per process rather than on a timer. This is an optimisation
 * only: the claim (`claimProposal`) is what makes a second card impossible, and
 * it is keyed on the message rather than this cache's key.
 */
const PROPOSAL_TTL_MS = 15_000;
const PROPOSAL_CLOSED_FRESH_MS = 10 * 60_000;
const proposalSeen = new Map<string, number>();

/**
 * The cards an agent asked for, created on its project's board.
 *
 * The read is the same one the hand-off uses (the last assistant message of a
 * settled turn) and so is the reasoning: an agent may *ask*, a person decides.
 * Everything written here is `backlog` — a proposal never starts a run, never
 * moves a card and never claims one is done — and the card records the session
 * that asked, so the reasoning is one tap away from the card.
 *
 * A session with no project cannot propose: there is no board to put a card on,
 * and inventing one would be the app choosing a project for a person.
 */
async function applyProposals(
  sessions: Map<string, SessionRecord>,
  terminals: Map<string, { agent: FleetAgent }>,
  projectId?: string,
): Promise<void> {
  // Every candidate below costs a transcript read, which on a remote session is
  // an `hc file read` over ssh. The live fleet carries well over a hundred
  // sessions (149 on the day this was measured), and reading them one at a time
  // made a cold all-project board read cost the *sum* of every round trip — the
  // other half of the multi-second stalls `boardFor` had. They are independent
  // reads, so they go together, bounded like the settled lookups there.
  const PROPOSAL_CONCURRENCY = 8;
  const candidates = [...sessions.values()];
  await forEachLimit(candidates, PROPOSAL_CONCURRENCY, async (session) => {
    const project = session.project_id;
    if (!project) return;
    if (projectId && project !== projectId) return;
    // A shell has no transcript, and no model to have read the rules.
    if (session.kind === 'terminal') return;
    if (session.state !== 'running' && session.state !== 'closed') return;
    // A closed session is read once, while it is recent: its last turn is final,
    // and its proposal is worth catching even if the person closed the chat
    // before the board looked.
    if (session.state === 'closed' && Date.now() - (session.last_seen ?? 0) > PROPOSAL_CLOSED_FRESH_MS) {
      return;
    }
    const entry = session.pane_id ? terminals.get(`${session.machine_id}/${session.pane_id}`) : undefined;
    // hc's turn counter, recorded on the claim as provenance. It is *not* the
    // identity of a proposal: once the run settles the terminal (and its counter)
    // is gone, so a closed session reads at `-1` — the same message under a
    // different number. `proposalSourceOf` supplies the message id instead.
    const turn = entry?.agent.turn ?? -1;
    // Nothing has been said yet: there is no final message to read, and reading
    // would discover a transcript pi has not written.
    if (session.state === 'running' && turn <= 0) return;

    const key = `${session.id}:${turn}`;
    const last = proposalSeen.get(key);
    const ttl = session.state === 'running' ? PROPOSAL_TTL_MS : Number.POSITIVE_INFINITY;
    if (last !== undefined && Date.now() - last < ttl) return;
    proposalSeen.set(key, Date.now());

    let source: ProposalSource | null = null;
    try {
      const read = await transcriptFor(session.id, 20);
      if (!read.ok) return;
      source = proposalSourceOf(read.items);
    } catch {
      return; // a transcript that cannot be read is not a proposal
    }
    if (!source) return;

    for (const [idx, proposal] of source.proposals.entries()) {
      // The claim is the lock: two board reads (or a read and the tick) cannot
      // both create the same card. It is keyed on the *message*, not the turn, so
      // the closed session's re-read of the same message finds its own claim.
      const claim = {
        sessionId: session.id,
        turn,
        message: source.id,
        idx,
        // A closed session's last message is final: the migration guard matches
        // an old claim on its line, because the turn it was read at then is gone.
        sessionClosed: session.state === 'closed',
      };
      if (!claimProposal(claim)) continue;
      try {
        const res = await storeFetch(`/tasks`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            projectId: project,
            title: proposal.title,
            brief: proposal.brief,
            acceptance: proposal.acceptance,
            // A proposal is a note to a person: it lands where work waits to be
            // picked up, never in `ready`, and nothing starts it.
            state: 'backlog',
            proposedBy: session.id,
          }),
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string; detail?: string } | null;
          releaseProposal(claim);
          console.warn(
            `  proposal from session ${session.id} refused: ${body?.detail ?? body?.error ?? `HTTP ${res.status}`}`,
          );
          break; // the store is refusing everything this read; stop asking
        }
        const card = (await res.json()) as { id?: string };
        if (card.id) confirmProposal({ ...claim, cardId: card.id });
        console.log(`  card ${card.id ?? '?'} proposed by session ${session.id}: ${proposal.title}`);
      } catch (err) {
        releaseProposal(claim);
        console.warn(
          `  proposal from session ${session.id} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        break;
      }
    }
  });
}

/**
 * A settled run that nobody claimed and nobody moved.
 *
 * The hand-off is the agent volunteering; this is the board refusing to keep a
 * card in `doing` forever because it did not. The rule is board.ts's
 * (`stalledRun`), and the action is the same move the hand-off makes — `review`,
 * never `done` — so the human step is untouched: the card becomes work waiting
 * on a person, which is exactly what it is.
 *
 * Worth being explicit about why this matters beyond tidiness: **a `doing` card
 * holds its checkout**, and the queue behind it is refused (`checkout_busy`) on
 * every tick until the card leaves the lane. Measured on the live board — one run
 * settled without a claim, two queued cards behind it, an hour of nothing moving.
 */
async function applyStalls(cards: BoardCard[]): Promise<void> {
  const now = Date.now();
  for (const card of cards) {
    if (!stalledRun(card, card.run, now)) continue;
    const settled = card.run.settledAt === null ? 0 : Math.round((now - card.run.settledAt) / 60_000);
    await moveToReview(card, `its run settled ${settled}m ago with no hand-off`);
  }
}

/**
 * The one move a machine may make on its own: a card out of `doing`, to `review`.
 *
 * Shared by the hand-off and the stall sweep because they are the same write with
 * two triggers, and two copies of the guards would be two chances to bump
 * `updatedAt` twice (the rail reads that as "this project was just worked on").
 * `done` is not reachable from here on purpose — review is where a person decides.
 */
async function moveToReview(card: BoardCard, why: string): Promise<void> {
  const key = `${card.id}:${card.sessionId}`;
  if (handoffInFlight.has(key)) return;
  // A board read that started before the move still holds `doing`, and its
  // reason is the same reason: PATCHing again is idempotent for the state but
  // bumps `updatedAt`, which the rail reads as "this project was just edited".
  const movedAt = handoffMoved.get(key);
  if (movedAt && Date.now() - movedAt < HANDOFF_MOVED_MS) {
    card.state = 'review';
    return;
  }
  handoffInFlight.add(key);
  try {
    await patchCard(card.id, { state: 'review' });
    card.state = 'review';
    handoffMoved.set(key, Date.now());
    if (handoffMoved.size > 64) {
      for (const [oldKey, at] of handoffMoved) if (Date.now() - at > HANDOFF_MOVED_MS) handoffMoved.delete(oldKey);
    }
    console.log(`  card ${card.id} → review (${why})`);
  } catch (err) {
    // A failed PATCH must not fail the board: the next read retries, and the
    // card is still honestly in `doing` with its finished pill.
    console.warn(`  card ${card.id} could not move to review: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    handoffInFlight.delete(key);
  }
}

/** An hc terminal name an operator recognises: the card's slug, plus a suffix
 * so two cards with the same title do not collide in the fleet list. */
function agentNameFor(card: Task): string {
  const slug = card.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 26);
  const suffix = card.id.slice(-4);
  return slug ? `${slug}-${suffix}` : `task-${suffix}`;
}

/**
 * Starts one agent on one card.
 *
 * The refusals are the feature, not the obstacle:
 *   - no acceptance test  → the agent cannot know when it is done, only argue;
 *   - no cwd              → it would work in the wrong checkout;
 *   - already doing/done  → two runs on one card is how a board goes stale.
 *
 * The brief goes in as the first message after the session exists, and the card
 * moves to `doing` only once the session is real. It never moves itself out of
 * `doing`: a person reviews and moves it, or the board becomes fiction.
 */
async function startTask(id: string, body: { machineId?: string; cwd?: string }): Promise<Response> {
  let card: Task | null;
  try {
    card = await readCard(id);
  } catch (err) {
    return contractMismatchResponse(err) ?? json({ error: 'store_unreachable', detail: storeReason(err) }, 502);
  }
  if (!card) return json({ error: 'task_not_found', task: id }, 404);
  if (card.state === 'doing') {
    return json({ error: 'already_started', detail: 'this card already has a run — move it back to ready first' }, 409);
  }
  if (card.state === 'done') return json({ error: 'already_done', detail: 'this card is done' }, 409);

  const acceptance = (card.acceptance ?? '').trim();
  if (!acceptance) {
    return json(
      { error: 'acceptance_required', detail: 'add the command that proves this card is done, then start it' },
      400,
    );
  }
  if (!card.brief.trim()) {
    return json({ error: 'brief_required', detail: 'add the scope for the agent: what to touch, what not to' }, 400);
  }

  const machineId = (body.machineId ?? card.machineId ?? 'local').trim();
  const machine = listMachines().find((m) => m.id === machineId);
  if (!machine) return json({ error: 'machine_unknown', machineId }, 400);

  const cwd = (body.cwd ?? card.cwd ?? '').trim();
  if (!cwd) {
    return json({ error: 'cwd_required', detail: 'say which checkout the agent should work in' }, 400);
  }

  // One run per checkout, not just one per card. Two agents in the same
  // directory edit the same files, and no later step can untangle that — so the
  // second start is refused with the card that holds the checkout.
  try {
    const res = await storeFetch(`/tasks`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(3_000),
    });
    if (res.ok) {
      const all = (await res.json()) as Array<{ id: string; title: string; state: string; machineId: string | null; cwd: string | null }>;
      const holder = all.find(
        (other) => other.id !== id && other.state === 'doing' && other.machineId === machineId && other.cwd === cwd,
      );
      if (holder) {
        return json(
          {
            error: 'checkout_busy',
            detail: `${cwd} is already being worked in by "${holder.title}" — one run per checkout`,
          },
          409,
        );
      }
    }
  } catch {
    /* a failed check must not block a legitimate start */
  }

  // A card whose own brief says it will create the repository needs `gh` on the
  // machine that runs it — otherwise the agent spends a turn discovering that.
  // Only checked for that case: a repo-less project doing design work must not be
  // blocked by a missing GitHub CLI.
  const createsRepo = /gh repo create|git remote add|git init/i.test(`${card.title} ${card.brief} ${acceptance}`);
  const project = await (async () => {
    try {
      const res = await storeFetch(`/projects`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(3_000),
      });
      if (!res.ok) return null;
      const rows = (await res.json()) as Array<{
        id: string;
        repo: string | null;
        anchor: string;
        needs?: unknown;
      }>;
      return rows.find((candidate) => candidate.id === card.projectId) ?? null;
    } catch {
      return null;
    }
  })();
  const projectIsRepoLess = Boolean(project && (!project.repo || project.anchor === 'workspace'));

  // A project can declare that its cards need sub-agents (`needs: ['pi-agents']`).
  // Then the machine has to be able to spawn them, and "it ran and did nothing"
  // is the failure this refusal prevents: the extension is per machine, so the
  // same project is fine on one host and incapable on another.
  const needs = Array.isArray(project?.needs) ? (project.needs as unknown[]) : [];
  const wantsAgents = needs.some((need) => need === 'pi-agents' || need === 'sub-agents');
  if (wantsAgents) {
    const found = await auditMachineById(machineId);
    const state = found?.audit.status ?? 'unreachable';
    if (state !== 'present') {
      return json(
        {
          error: 'agents_unavailable',
          detail:
            state === 'unreachable'
              ? `${machine.label} could not be asked for pi-agents — the project needs sub-agents`
              : `${machine.label} cannot spawn sub-agents (${state === 'absent' ? 'pi-agents is not installed' : 'no usable pi'}) — \`pi install npm:pi-agents\` there, or run this card on another machine`,
          machineId,
          audit: state,
        },
        409,
      );
    }
  }
  if (createsRepo && projectIsRepoLess) {
    const path = await resolvePath(machine.hc_name ?? null);
    // `gh auth status` exits 0 even with an invalid token (measured: machine-a
    // reported "authentication failed" and still succeeded), so ask for something
    // that can only answer when authenticated.
    const gh = await runHcText(
      ['exec', ...(machine.hc_name ? ['--on', machine.hc_name] : []), '--', 'env', `PATH=${path ?? '/usr/bin:/bin'}`, 'gh', 'api', 'user', '--jq', '.login'],
      20_000,
    );
    if (!gh.ok || !gh.text.trim()) {
      return json(
        {
          error: 'gh_unavailable',
          detail: `${machine.label} cannot run an authenticated \`gh\` — log in there first, or run this card on the host`,
        },
        409,
      );
    }
    // Being logged in is not enough: machine-a is authenticated as a *different*
    // account, so a card that creates `owner/name` would create it under
    // somebody else's GitHub identity. The operator's account is the host's.
    const wanted = await hostGhLogin();
    const actual = gh.text.trim();
    if (wanted && actual !== wanted) {
      return json(
        {
          error: 'gh_wrong_account',
          detail: `${machine.label} runs \`gh\` as ${actual}, but this host acts as ${wanted} — the repo would be created under the wrong account`,
        },
        409,
      );
    }
  }

  const created = await createSession({
    machineId,
    // `hcName` is the terminal's own name and `label` the phrase a person reads
    // in the session list. A card's run keeps a name made from the card
    // (`agentNameFor`) because the board joins a run started by *another*
    // instance back to its card by that name — a session a person starts gets the
    // assigned `wt-<rowid>-<tag>` instead, which no title can collide with.
    name: card.title,
    hcName: agentNameFor(card),
    label: card.title,
    cwd,
    projectId: card.projectId,
    projectName: await projectNameOf(card.projectId),
  });
  if (!created.ok || !created.session) {
    return json({ ok: false, error: 'create_failed', detail: created.error }, 502);
  }

  // The run's *place*, and the branch that is really checked out. A card started
  // in a worktree usually names no branch (`card.branch` is the old free-text
  // field), so without this the brief would drop its branch line — it would never
  // tell the agent which branch it is on, in which directory.
  const runWorktree = findWorktreeByPath(machineId, cwd);
  const prompted = await promptSession(
    created.session.id,
    cardBrief({
      title: card.title,
      brief: card.brief.trim(),
      acceptance,
      branch: (card.branch ?? '').trim() || runWorktree?.branch || null,
      cwd,
      // The one thing an agent cannot discover: where its change is being served.
      preview: runWorktree?.preview_url ?? null,
    }),
  );

  // The card records what actually happened. A prompt that failed to send is
  // still a started run, so the state moves; the warning says the brief may not
  // have arrived, and the UI shows the session so it can be re-sent.
  try {
    await patchCard(id, {
      state: 'doing',
      sessionId: created.session.id,
      machineId,
      cwd,
    });
  } catch {
    /* the run is real either way; the board catches up on the next move */
  }

  return json(
    {
      ok: true,
      taskId: id,
      session: created.session,
      briefSent: prompted.ok,
      ...(prompted.ok ? {} : { warning: prompted.error ?? 'the brief could not be sent' }),
    },
    201,
  );
}


/**
 * Puts a card in line for a checkout another card holds.
 *
 * The refusals are `startTask`'s own, in its own order and its own words, because
 * a card that could not start now cannot start from the queue either — and a row
 * that can never start is worse than a refusal: it is a pill saying "queued" that
 * gets retried every poll while nothing about the card can change. What *may*
 * change (a brief, a done test, the checkout freeing up) is exactly what the
 * retry is for.
 */
async function enqueueTask(id: string, body: { machineId?: string; cwd?: string }): Promise<Response> {
  let card: Task | null;
  try {
    card = await readCard(id);
  } catch (err) {
    return contractMismatchResponse(err) ?? json({ error: 'store_unreachable', detail: storeReason(err) }, 502);
  }
  if (!card) return json({ error: 'task_not_found', task: id }, 404);
  if (card.state === 'doing') {
    return json({ error: 'already_started', detail: 'this card already has a run — move it back to ready first' }, 409);
  }
  if (card.state === 'done') return json({ error: 'already_done', detail: 'this card is done' }, 409);
  // `review` too, though `startTask` would allow it: a card in review has left the
  // lane the queue starts from, so the row would be pruned and deleted on the very
  // next board read. Answering `queued: true` for that is a promise nothing keeps.
  if (card.state === 'review') {
    return json({ error: 'not_ready', detail: 'this card is in review — move it back to ready to queue it' }, 409);
  }
  if (!(card.acceptance ?? '').trim()) {
    return json(
      { error: 'acceptance_required', detail: 'add the command that proves this card is done, then start it' },
      400,
    );
  }

  const machineId = (body.machineId ?? card.machineId ?? 'local').trim();
  if (!listMachines().some((m) => m.id === machineId)) return json({ error: 'machine_unknown', machineId }, 400);

  const cwd = (body.cwd ?? card.cwd ?? '').trim();
  if (!cwd) {
    return json({ error: 'cwd_required', detail: 'say which checkout the agent should work in' }, 400);
  }

  return json({ queued: true, requestedAt: upsertQueue({ cardId: id, machineId, cwd }) }, 201);
}

/**
 * Make the checkout a repo-less project will live in.
 *
 * A project with no repo *is* its directory, so the directory has to exist and
 * has to be empty: an agent started with `--cwd` at a path that is not there
 * fails as `spawn_failed`, and adopting a populated folder as a "new" project
 * is how somebody else's work gets treated as scratch. Runs through `hc exec`,
 * so it works the same on the core's own machine and on a remote one.
 */
async function prepareWorkspaceDir(
  hcMachine: string | null,
  path: string,
): Promise<{ ok: true; path: string } | { ok: false; error: string; detail: string }> {
  // `~` is expanded *on that machine*, not here: the home directory of machine-a is
  // not the home directory of this host, and `mkdir -p "~/x"` creates a literal
  // directory called `~`. The script echoes the absolute path it settled on, and
  // that is what the registry records, so both sides agree on one string.
  // Always exit 0 and say what happened in the output: `hc exec` reserves small
  // exit codes for its own errors (3 = not_found) and drops stdout when the
  // command fails, so a non-zero exit here would be misread as "machine gone".
  const script = [
    'case "$1" in "~/"*) d="$HOME/${1#"~/"}" ;; *) d="$1" ;; esac',
    'if [ -e "$d" ] && [ ! -d "$d" ]; then echo NOTADIR; exit 0; fi',
    'if [ -d "$d" ] && [ -n "$(ls -A "$d" 2>/dev/null | head -n 1)" ]; then echo NONEMPTY; exit 0; fi',
    'mkdir -p "$d" || { echo MKDIRFAIL; exit 0; }',
    'echo "OK $d"',
  ].join('; ');
  const res = await runHcText(
    ['exec', ...(hcMachine ? ['--on', hcMachine] : []), '--', 'sh', '-c', script, 'sh', path],
    15_000,
  );
  if (!res.ok) return { ok: false, error: 'workspace_dir_failed', detail: res.error };
  const out = res.text.trim();
  const okLine = /^OK (.+)$/m.exec(out);
  if (okLine?.[1]) return { ok: true, path: okLine[1].trim() };
  if (out.includes('NONEMPTY')) {
    return { ok: false, error: 'path_not_empty', detail: `${path} already has files in it — a new project needs an empty directory` };
  }
  if (out.includes('NOTADIR')) {
    return { ok: false, error: 'path_not_a_directory', detail: `${path} exists and is not a directory` };
  }
  return { ok: false, error: 'workspace_dir_failed', detail: out || 'could not create the directory' };
}

/** The same slug the watchtower uses, so the default path agrees on both sides. */
function projectSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return slug || 'project';
}


/**
 * Does the repository actually exist?
 *
 * Promotion used to accept any well-formed `owner/name`, so a project could be
 * recorded as repo-anchored pointing at a repo that was never created — and then
 * every placement would try to clone nothing. `gh repo view` is the one honest
 * check available from this host (it is authenticated as the operator).
 */
/** The GitHub login this host acts as; the operator's identity for promotions. */
async function hostGhLogin(): Promise<string | null> {
  const path = await resolvePath(null);
  const res = await runHcText(['exec', '--', 'env', `PATH=${path ?? '/usr/bin:/bin'}`, 'gh', 'api', 'user', '--jq', '.login'], 20_000);
  return res.ok ? res.text.trim() || null : null;
}

async function repoExists(repo: string): Promise<{ ok: true } | { ok: false; detail: string }> {
  const path = await resolvePath(null);
  const res = await runHcText(
    ['exec', '--', 'env', `PATH=${path ?? '/usr/bin:/bin'}`, 'gh', 'repo', 'view', repo, '--json', 'nameWithOwner'],
    20_000,
  );
  if (!res.ok) return { ok: false, detail: res.error };
  return { ok: true };
}

function storeReason(err: unknown): string {
  if (err instanceof Error) {
    // `AbortSignal.timeout` rejects with a TimeoutError; its message is the
    // uninformative "The operation was aborted", so say what actually happened.
    if (err.name === 'TimeoutError') return 'the store did not answer within 3000 ms';
    return err.message;
  }
  return String(err);
}

/**
 * Session signing, resolved once at boot.
 *
 * `loadSecret` writes `<DATA_DIR>/auth-secret` (mode 600) on the first boot of a
 * deployment that has no `AUTH_SECRET`, so enabling sessions needs no new
 * environment variable — and each instance's cookies mean nothing to the other,
 * because each data dir has its own key. A secret that is set but too short, or
 * a key file that cannot be read, stops the process here: serving sessions that
 * can never verify is worse than not booting.
 */
const AUTH_SECRET = (() => {
  if (!AUTH_ENABLED) return '';
  try {
    return loadSecret(DATA_DIR, process.env.AUTH_SECRET);
  } catch (err) {
    console.error(`auth: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
})();

/** `AUTH_ALLOW_BASIC=0` serves sessions only; scripts in `deploy/` pass Basic. */
const AUTH_ALLOW_BASIC = process.env.AUTH_ALLOW_BASIC !== '0';

/** How long a login lasts; `AUTH_SESSION_HOURS`, 12 h by default. */
const AUTH_TTL_SECONDS = sessionSeconds(process.env.AUTH_SESSION_HOURS);

/** One brake for the whole process, keyed by the peer that made the attempt. */
const loginLimiter = new LoginLimiter();

/**
 * Who to count a login attempt against.
 *
 * Behind nginx every peer address is `127.0.0.1`, so keying the brake on the
 * socket would put every user in one bucket — eight wrong guesses from one
 * person and nobody else could log in. The forwarded hop is used only when the
 * peer is loopback, i.e. when the request really came through our own proxy.
 */
function loginKey(req: Request, peer: string | undefined): string {
  if (isLoopback(peer)) {
    const forwarded = (req.headers.get('x-forwarded-for') ?? '').split(',')[0]?.trim();
    if (forwarded) return forwarded;
  }
  return peer ?? 'unknown';
}

function unauthorized(): Response {
  // Deliberately **no** `WWW-Authenticate`. That header is what makes a browser
  // open its native password prompt — a prompt with no logout, which would send
  // the password on every request and would sit in front of our own login
  // screen. A JSON 401 is the app's cue to show the form; scripts pass Basic
  // explicitly and never needed the challenge.
  return json({ error: 'unauthorized' }, 401);
}

/**
 * A loopback peer address, from the socket rather than from a header.
 *
 * `::ffff:127.0.0.1` is what a v4 connection looks like on a v6 socket, which is
 * how it usually shows up here.
 */
function isLoopback(address: string | null | undefined): boolean {
  if (!address) return false;
  return (
    address.startsWith('127.') ||
    address === '::1' ||
    address === '::ffff:127.0.0.1'
  );
}

/**
 * Whether this request may skip Basic auth, which is what makes the dev gateway
 * on this phone usable without a password prompt.
 *
 * Both conditions are required, and the second one is the important one:
 *
 *   1. **The peer address is loopback.** Read from the socket, not from a
 *      header, so it cannot be spoofed from off the machine.
 *   2. **No proxy headers.** In prod the gateway is reachable *only* through
 *      nginx, which connects from 127.0.0.1 and sets `X-Forwarded-For`. Testing
 *      "is the peer local" without this would mean "is the request proxied from
 *      nginx", and every request on the internet would skip the password.
 *
 * So this trusts exactly a browser or curl talking to the dev gateway directly.
 * `AUTH_TRUST_LOCALHOST=0` turns it off.
 */
const TRUST_LOCALHOST = process.env.AUTH_TRUST_LOCALHOST !== '0';

function isDirectLocalRequest(req: Request, address: string | null | undefined): boolean {
  if (!TRUST_LOCALHOST) return false;
  if (!isLoopback(address)) return false;
  return !req.headers.has('x-forwarded-for') && !req.headers.has('x-real-ip');
}

/**
 * The auth configuration, rebuilt per request because only `localDirect`
 * varies. `AUTH_SECRET`/`AUTH_TTL_SECONDS`/`AUTH_ALLOW_BASIC` are resolved once
 * at boot, and a failure to resolve them is a boot failure, not a request one.
 */
function AUTH_OPTIONS(localDirect = false) {
  return {
    enabled: AUTH_ENABLED,
    user: AUTH_USER,
    pass: AUTH_PASS,
    secret: AUTH_SECRET,
    local: localDirect,
    allowBasic: AUTH_ALLOW_BASIC,
    isRevoked: isSessionRevoked,
  };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/**
 * A write's answer, on one line.
 *
 * Reads are pretty-printed because a person reads them in a terminal; a write's
 * answer is small, and the machines page's own check (and any shell that greps
 * for `"ok":true`) must not depend on where the body happens to wrap.
 */
function jsonLine(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function serveStatic(pathname: string): Promise<Response> {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const candidate = join(DIST_DIR, rel);
  const file = Bun.file(candidate);
  if (await file.exists()) {
    const headers: Record<string, string> = {};
    if (rel.startsWith('assets/')) headers['cache-control'] = 'public, max-age=31536000, immutable';
    return new Response(file, { headers });
  }
  // SPA fallback for client routes, and a real 404 for a file that is not there.
  //
  // Answering the shell for `/assets/<chunk>.js` is what a tab that outlived a
  // deploy used to get, and what the browser reported as `'text/html' is not a
  // valid JavaScript MIME type` — a message that names neither the chunk nor the
  // cause. The rule lives in server/staticFiles.ts; see the comment there.
  if (fallbackFor(pathname) === 'not_found') {
    return new Response(`not found: ${pathname}\n`, {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  }

  const indexPath = join(DIST_DIR, 'index.html');
  const index = Bun.file(indexPath);
  if (await index.exists()) return new Response(index, { headers: { 'cache-control': 'no-store' } });

  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
     <body style="font:14px ui-sans-serif;background:#0b0b0c;color:#eee;padding:2rem">
     <h1 style="margin:0 0 .5rem">watchtower gateway</h1>
     <p>The API is up, but <code>dist/</code> has not been built.</p>
     <p>Dev: <code>npm run dev</code> and open <a style="color:#8ab4f8" href="http://127.0.0.1:5271/">:5271</a>.
        Prod: <code>npm run build</code>.</p>
     <p><a style="color:#8ab4f8" href="/api/health">/api/health</a> ·
        <a style="color:#8ab4f8" href="/api/machines">/api/machines</a></p>
     </body>`,
    { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

const custodianBusy = new Set<string>();

// Refuse before binding: a gateway the network can reach with no password is a
// remote shell for everybody who finds the port.
if (!bindIsAllowed()) process.exit(1);

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  idleTimeout: 120,
  websocket: {
    open(ws: Client) {
      const client = ws;

      // A terminal socket carries one attach stream: first paint, then the
      // program's raw output. Everything the viewer types goes back as DATA on
      // the same channel; `resize`/`focus` are control frames.
      if (ws.data && 'kind' in ws.data && ws.data.kind === 'terminal') {
        const { terminal, cols, rows } = ws.data;
        let closed = false;
        ws.data.attach = attachTerminal(
          { terminal, cols, rows },
          {
            onData: (bytes) => {
              if (closed) return;
              try {
                ws.send(bytes);
              } catch {
                closed = true;
              }
            },
            onEnd: (info) => {
              if (closed) return;
              closed = true;
              try {
                ws.send(JSON.stringify({ type: 'ended', ...info }));
                ws.close(1000, 'terminal ended');
              } catch {
                /* already gone */
              }
            },
            onError: (err) => {
              if (closed) return;
              closed = true;
              const message = err instanceof Error ? err.message : String(err);
              try {
                ws.send(JSON.stringify({ type: 'error', error: message }));
                ws.close(1011, 'attach failed');
              } catch {
                /* already gone */
              }
            },
          },
        );
        ws.send(JSON.stringify({ type: 'ready', terminal, cols, rows }));
        return;
      }

      clients.add(client as SessionSocket);
      client.send(JSON.stringify({ type: 'hello', at: Date.now() }));
    },
    message(ws: Client, raw: string | Buffer) {
      const client = ws as unknown as SessionSocket;

      if (ws.data && 'kind' in ws.data && ws.data.kind === 'terminal') {
        const attach = ws.data.attach;
        if (!attach) return;
        if (typeof raw === 'string') {
          let msg: { type?: string; cols?: number; rows?: number; focused?: boolean };
          try {
            msg = JSON.parse(raw) as typeof msg;
          } catch {
            return;
          }
          if (msg.type === 'resize' && Number.isFinite(msg.cols) && Number.isFinite(msg.rows)) {
            attach.resize(clamp(Number(msg.cols), 20, 300), clamp(Number(msg.rows), 5, 120));
          } else if (msg.type === 'focus') {
            attach.focus(msg.focused === true);
          } else if (msg.type === 'close') {
            attach.close();
            ws.close(1000, 'viewer closed');
          }
          return;
        }
        attach.write(new Uint8Array(raw instanceof ArrayBuffer ? raw : raw.buffer));
        return;
      }

      if (typeof raw !== 'string') return;
      let msg: { type?: string };
      try {
        msg = JSON.parse(raw) as typeof msg;
      } catch {
        return;
      }
      if (msg.type === 'ping') {
        client.send(JSON.stringify({ type: 'pong', at: Date.now() }));
      }
    },
    close(ws: Client) {
      if (ws.data && 'kind' in ws.data && ws.data.kind === 'terminal') {
        ws.data.attach?.close();
        return;
      }
      clients.delete(ws as SessionSocket);
    },
  },
  async fetch(req, srv) {
    const url = new URL(req.url);
    const pathname = url.pathname;
    const peer = srv.requestIP(req)?.address ?? 'unknown';
    const ip = loginKey(req, peer);

    // A request straight to this process from loopback (the dev gateway on
    // 127.0.0.1:5270) needs no password; anything proxied still does.
    const auth = authenticate(req, AUTH_OPTIONS(isDirectLocalRequest(req, peer)));

    // ── session: login, logout, who am I ───────────────────────────────
    // The only routes that answer before the gate — a form that needs a session
    // to be read cannot exist.
    if (pathname === '/api/login' && req.method === 'POST') {
      // JSON only. A cross-site HTML form cannot set this content type without a
      // preflight, so this is one half of the CSRF answer and the cookie's
      // `SameSite=Lax` is the other.
      if (!(req.headers.get('content-type') ?? '').toLowerCase().includes('application/json')) {
        return json({ error: 'json_required' }, 415);
      }
      const wait = loginLimiter.retryIn(ip);
      if (wait > 0) {
        return new Response(JSON.stringify({ error: 'too_many_attempts', retryAfterMs: wait }, null, 2), {
          status: 429,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'retry-after': String(Math.ceil(wait / 1000)),
          },
        });
      }
      let body: { username?: unknown; password?: unknown };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const user = typeof body.username === 'string' ? body.username : '';
      const pass = typeof body.password === 'string' ? body.password : '';
      if (!AUTH_ENABLED) {
        // Nothing to check against. Say so rather than pretend a password was
        // verified; the client never shows the form in this mode anyway.
        return json({ ok: true, user: 'anonymous', via: 'disabled', expiresAt: null });
      }
      if (!credentialsMatch(AUTH_USER, AUTH_PASS, user, pass)) {
        loginLimiter.fail(ip);
        console.warn(`auth    failed login from ${ip}`);
        // A fixed delay makes a guess cost what checking a password should cost,
        // whichever way the comparison went.
        await new Promise((resolve) => setTimeout(resolve, 250));
        return json({ error: 'invalid_credentials' }, 401);
      }
      loginLimiter.clear(ip);
      const now = Math.floor(Date.now() / 1000);
      const claims = {
        sub: AUTH_USER,
        iat: now,
        exp: now + AUTH_TTL_SECONDS,
        jti: randomUUID(),
        // End this session when the password changes (`authenticate` compares it).
        ver: passwordTag(AUTH_PASS),
      };
      const response = json({ ok: true, user: AUTH_USER, via: 'cookie', expiresAt: claims.exp * 1000 });
      response.headers.set(
        'set-cookie',
        sessionCookie(signJwt(claims, AUTH_SECRET), AUTH_TTL_SECONDS, secureRequest(req)),
      );
      console.log(`auth    login ${AUTH_USER} from ${ip}`);
      return response;
    }

    if (pathname === '/api/logout' && req.method === 'POST') {
      // Safe without a session: the only thing it can end is the caller's own
      // cookie, and ending it twice is the same answer.
      const response = json({ ok: true });
      response.headers.set('set-cookie', clearSessionCookie(secureRequest(req)));
      if (auth.via === 'cookie' && auth.claims) {
        // Clearing the cookie ends the session in *this* browser; remembering
        // the jti ends it everywhere, until the token would have expired anyway.
        revokeSession(auth.claims.jti, auth.claims.exp);
        console.log(`auth    logout ${auth.user} from ${ip}`);
      }
      return response;
    }

    if (pathname === '/api/auth' && req.method === 'GET') {
      if (!auth.ok) return unauthorized();
      return json({
        ok: true,
        user: auth.user,
        via: auth.via,
        // No expiry on the trusted-loopback dev path: there is no token.
        expiresAt: auth.claims ? auth.claims.exp * 1000 : null,
      });
    }

    // Everything under `/api` and every websocket needs a session. Static files
    // stay public on purpose: the shell has to load before there is a form to
    // log in with, and it carries no data — every byte it could show comes from
    // `/api`, which is gated.
    const needsAuth = pathname.startsWith('/api/') || pathname === '/ws' || pathname === '/ws/terminal';
    if (needsAuth && !auth.ok) return unauthorized();
    // A cookie-authenticated write from another origin is CSRF. A header
    // credential cannot be sent by a page that does not already have it, which
    // is why this only looks at cookies.
    if (needsAuth && auth.via === 'cookie' && crossSiteWrite(req)) {
      return json({ error: 'cross_origin_write' }, 403);
    }

    if (pathname === '/ws') {
      // Upgraded connections are handled by the websocket callbacks below.
      // No data: a session socket only receives fleet invalidation.
      if (srv.upgrade(req, { data: {} as ClientData })) {
        return undefined as unknown as Response;
      }
      return new Response('websocket upgrade failed\n', { status: 400 });
    }

    // ── live terminal (one attach stream per socket) ───────────────────
    // The browser mirrors the real TUI here. Resolution happens before the
    // upgrade so a bad session id is an ordinary JSON error, not a dead socket.
    if (pathname === '/ws/terminal') {
      const sessionId = url.searchParams.get('session') ?? '';
      const session = listSessions().find((s) => s.id === sessionId);
      if (!session) return json({ error: 'unknown_session' }, 404);
      if (!session.pane_id) return json({ error: 'session_has_no_terminal' }, 409);
      if (session.state !== 'running') return json({ error: `session_is_${session.state}` }, 409);
      const cols = clamp(Number(url.searchParams.get('cols') ?? 120) || 120, 20, 300);
      const rows = clamp(Number(url.searchParams.get('rows') ?? 30) || 30, 5, 120);
      const data: TerminalSocketData = { kind: 'terminal', terminal: session.pane_id, cols, rows, attach: null };
      if (srv.upgrade(req, { data })) return undefined as unknown as Response;
      return new Response('websocket upgrade failed\n', { status: 400 });
    }

    // ── sessions (M3) ─────────────────────────────────────────────────
    if (pathname === '/api/sessions' && req.method === 'GET') {
      // `usage` is handed over as an object rather than the JSON column the row
      // stores, so a client never parses a string it does not own.
      return json(listSessions().map(sessionRowForApi));
    }

    if (pathname === '/api/sessions' && req.method === 'POST') {
      let body: {
        machineId?: string;
        name?: string;
        cwd?: string;
        projectId?: string | null;
        projectName?: string | null;
        kind?: string;
      };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const machineId = (body.machineId ?? '').trim();
      const name = (body.name ?? '').trim();
      if (!machineId || !name) return json({ error: 'machineId and name are required' }, 400);
      // A project link is optional: it is what makes a session a project session
      // rather than a direct one. Ids come from the store; anything that
      // does not look like one is refused rather than stored.
      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      if (projectId && !/^[A-Za-z0-9_-]{1,64}$/.test(projectId)) {
        return json({ error: 'projectId must be 1-64 of A-Za-z0-9_-' }, 400);
      }
      const projectName = typeof body.projectName === 'string' ? body.projectName.trim().slice(0, 120) : '';
      const kind = body.kind === 'terminal' ? 'terminal' : 'pi';
      const result = await createSession({
        machineId,
        name,
        cwd: body.cwd,
        projectId: projectId || null,
        projectName: projectName || null,
        kind,
        // A session started from a project is *about* that project, and this is
        // the only place it is told so — including that the project has a board
        // and how to propose work for it. A shell gets nothing: there is no
        // model to instruct.
        systemBrief: kind === 'pi' && projectId ? sessionBrief(projectName || null) : null,
      });
      // A project's second session is evidence it has outgrown one machine, so
      // the create answers with any nudge instead of waiting for the next visit.
      if (result.ok && projectId) {
        const names = await machineNames();
        const nudges = await computeNudges(projectId, { hcMachineForWorkspace: (id) => names.get(id) ?? null });
        if (nudges.length > 0) return json({ ...result, nudges }, 201);
      }
      return json(result, result.ok ? 201 : 400);
    }

    // The model each of these sessions is running, for a list showing several
    // at once. One request rather than one `/status` per row: the batch is where
    // the caching and the remote-read cap live. Terminal sessions are skipped
    // (a shell has no model), and an unknown id is simply absent from the answer.
    if (pathname === '/api/sessions/models' && req.method === 'GET') {
      const ids = (url.searchParams.get('ids') ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
        .slice(0, 64);
      if (ids.length === 0) return json({});
      const wanted = new Set(ids);
      const rows = listSessions().filter((session) => wanted.has(session.id));
      return json(await sessionModels(rows));
    }

    const transcriptMatch = /^\/api\/sessions\/([^/]+)\/transcript$/.exec(pathname);
    if (transcriptMatch && req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit') ?? 200);
      const result = await transcriptFor(decodeURIComponent(transcriptMatch[1]), Number.isFinite(limit) ? limit : 200);
      return json(result, result.ok ? 200 : 404);
    }

    // ── model inspection and switching ────────────────────────────────
    if (pathname === '/api/dirs/check' && req.method === 'POST') {
      let body: { machineId?: string; path?: string; create?: boolean };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const machine = machineForSession(body.machineId ?? '');
      if (!machine) return json({ error: 'unknown machine' }, 400);
      const result = await resolveDirectory(machine, body.path ?? '~', body.create === true);
      return json(result, result.ok ? 200 : 400);
    }

    // Speech to text for the chat composer: the browser posts the recorded clip,
    // this forwards it and answers with the transcript. Nothing is stored — see
    // `stt.ts` — and the clip is capped at STT_MAX_SECONDS' worth of bytes.
    //
    // The clip arrives as a raw `audio/*` body, not multipart: the client already
    // has the bytes, and this is the only consumer. Context (project, session,
    // machine) comes in the query string because it only shapes the decoder hint.
    if (pathname === '/api/stt') {
      if (req.method === 'GET') {
        // What the composer asks before it draws a microphone at all.
        return json({ ok: true, enabled: sttEnabled(), model: sttConfig().model, maxSeconds: STT_MAX_SECONDS });
      }
      if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
      if (!sttEnabled()) {
        return json({ error: 'stt_disabled', message: 'dictation is not configured on this gateway (OPENROUTER_API_KEY)' }, 503);
      }
      const contentType = (req.headers.get('content-type') ?? '').split(';')[0].trim();
      if (!contentType.startsWith('audio/')) {
        return json({ error: 'stt_unsupported_audio', message: `expected an audio/* body, got ${contentType || 'nothing'}` }, 415);
      }
      const declared = Number(req.headers.get('content-length') ?? '0');
      if (declared > STT_MAX_BYTES) {
        return json({ error: 'stt_audio_too_large', message: 'that recording is too large to send' }, 413);
      }
      // One at a time per session, with a burst budget: a dictation is one request
      // every few seconds by nature, and a held button is cheap to refuse.
      const slot = takeSttSlot(auth.user ?? auth.via ?? 'anon');
      if (!slot.ok) return json({ error: slot.code, message: slot.message }, slot.status);
      try {
        const audio = await req.arrayBuffer();
        const result = await transcribeClip({
          audio,
          contentType,
          language: url.searchParams.get('language') ?? undefined,
          prompt: sttPrompt({
            project: url.searchParams.get('project'),
            session: url.searchParams.get('session'),
            machine: url.searchParams.get('machine'),
          }),
        });
        if (!result.ok) return json({ error: result.code, message: result.message }, result.status);
        console.log(`[stt] ${result.text.length} chars in ${result.ms}ms (${result.model})`);
        return json({ text: result.text, model: result.model, ms: result.ms });
      } finally {
        slot.release();
      }
    }

    // Which repository (if any) lives in a folder on a machine — so "new project
    // from an existing folder" can fill the repo in instead of asking for it.
    if (pathname === '/api/git/detect' && req.method === 'POST') {
      let body: { machineId?: string; path?: string } = {};
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const machine = machineForSession(body.machineId ?? '');
      if (!machine) return json({ error: 'unknown machine' }, 400);
      const asked = (body.path ?? '').trim();
      if (!asked) return json({ error: 'path_required' }, 400);
      const expanded = await expandHome(machine.hc_name, asked);
      if (!expanded) return json({ error: 'path_unresolved', detail: `cannot expand "${asked}"` }, 400);
      if (!(await isDirectory(machine.hc_name, expanded))) {
        return json({ error: 'path_missing', detail: `${expanded} is not a directory on ${machine.label}` }, 400);
      }
      const path = await resolvePath(machine.hc_name);
      const env = ['env', `PATH=${path ?? '/usr/bin:/bin'}`];
      const run = (args: string[]) =>
        runHcText(['exec', ...(machine.hc_name ? ['--on', machine.hc_name] : []), '--', ...env, ...args], 15_000);
      const [remote, branch] = await Promise.all([
        run(['git', '-C', expanded, 'remote', 'get-url', 'origin']),
        run(['git', '-C', expanded, 'rev-parse', '--abbrev-ref', 'HEAD']),
      ]);
      const url = remote.ok ? remote.text.trim() : '';
      // git@github.com:owner/repo.git · https://github.com/owner/repo.git
      const match = /github\.com[:/]([^/]+)\/([^/\s]+?)(?:\.git)?$/.exec(url);
      return json({
        ok: true,
        path: expanded,
        repo: match ? `${match[1]}/${match[2]}` : null,
        branch: branch.ok ? branch.text.trim() || null : null,
        hasGit: remote.ok || branch.ok,
      });
    }

    if (pathname === '/api/dirs' && req.method === 'GET') {
      const machine = machineForSession(url.searchParams.get('machine') ?? '');
      if (!machine) return json({ error: 'unknown machine' }, 400);
      return json(await listDirectories(machine, url.searchParams.get('path') ?? '~'));
    }

    // ── file browser (read-only, confined to the session's workspace) ──
    if (pathname === '/api/files/tree' && req.method === 'GET') {
      const sessionId = url.searchParams.get('sessionId') ?? '';
      if (!sessionId) return json({ error: 'sessionId is required' }, 400);
      const result = await listTree({
        sessionId,
        path: url.searchParams.get('path') ?? '',
        hidden: url.searchParams.get('hidden') === '1',
      });
      return json(result, result.error ? 400 : 200);
    }

    if (pathname === '/api/files/read' && req.method === 'GET') {
      const sessionId = url.searchParams.get('sessionId') ?? '';
      const path = url.searchParams.get('path') ?? '';
      if (!sessionId) return json({ error: 'sessionId is required' }, 400);
      if (!path) return json({ error: 'path is required' }, 400);
      const result = await readFileForSession({ sessionId, path });
      return json(result, result.error ? 400 : 200);
    }

    if (pathname === '/api/models' && req.method === 'GET') {
      const machineId = url.searchParams.get('machine') ?? '';
      const machine = machineForSession(machineId);
      if (!machine) return json({ error: `unknown machine: ${machineId}` }, 400);
      const refresh = url.searchParams.get('refresh') === '1';
      const result = await listModelsCached(machine, refresh);
      // Metadata travels in headers so the body stays the array clients expect.
      return new Response(JSON.stringify(result.models), {
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-models-fetched-at': String(result.fetchedAt),
          'x-models-cached': result.cached ? '1' : '0',
        },
      });
    }

    const statusMatch = /^\/api\/sessions\/([^/]+)\/status$/.exec(pathname);
    if (statusMatch && req.method === 'GET') {
      const session = listSessions().find((s) => s.id === decodeURIComponent(statusMatch[1]));
      if (!session) return json({ error: 'unknown session' }, 404);
      const machine = machineForSession(session.machine_id);
      if (!machine || !session.pane_id) return json({ error: 'machine or pane unavailable' }, 400);
      return json(await readLiveModel(machine, session.pane_id));
    }

    const modelMatch = /^\/api\/sessions\/([^/]+)\/model$/.exec(pathname);
    if (modelMatch && req.method === 'POST') {
      let body: { model?: string };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const wanted = (body.model ?? '').trim();
      if (!wanted) return json({ error: 'model is required' }, 400);
      const session = listSessions().find((s) => s.id === decodeURIComponent(modelMatch[1]));
      if (!session) return json({ error: 'unknown session' }, 404);
      if (session.state !== 'running') return json({ error: `session is ${session.state}, not running` }, 400);
      const machine = machineForSession(session.machine_id);
      if (!machine || !session.pane_id) return json({ error: 'machine or pane unavailable' }, 400);
      const agentName = await ensureAgentName(session, machine);
      if (!agentName) return json({ error: 'no live agent is attached to this session any more' }, 400);
      const result = await switchModel(machine, agentName, session.pane_id, wanted);
      return json(result, result.ok ? 200 : 400);
    }

    const promptMatch = /^\/api\/sessions\/([^/]+)\/prompt$/.exec(pathname);
    if (promptMatch && req.method === 'POST') {
      let body: { text?: string };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const text = (body.text ?? '').trim();
      if (!text) return json({ error: 'text is required' }, 400);
      const result = await promptSession(decodeURIComponent(promptMatch[1]), text);
      return json(result, result.ok ? 200 : 400);
    }

    if (pathname === '/api/sessions/adopt' && req.method === 'POST') {
      let body: { machineId?: string; sessionPath?: string; paneId?: string; agentName?: string; title?: string };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      if (!body.machineId || !body.sessionPath) {
        return json({ error: 'machineId and sessionPath are required' }, 400);
      }
      const result = await adoptSession({
        machineId: body.machineId,
        sessionPath: body.sessionPath,
        paneId: body.paneId ?? null,
        agentName: body.agentName ?? null,
        title: body.title ?? null,
      });
      return json(result, result.ok ? 201 : 400);
    }

    const resumeMatch = /^\/api\/sessions\/([^/]+)\/resume$/.exec(pathname);
    if (resumeMatch && req.method === 'POST') {
      const result = await resumeSession(decodeURIComponent(resumeMatch[1]));
      return json(result, result.ok ? 200 : 400);
    }

    const cancelMatch = /^\/api\/sessions\/([^/]+)\/cancel$/.exec(pathname);
    if (cancelMatch && req.method === 'POST') {
      const result = await cancelSession(decodeURIComponent(cancelMatch[1]));
      return json(result, result.ok ? 200 : 400);
    }

    const closeMatch = /^\/api\/sessions\/([^/]+)\/close$/.exec(pathname);
    if (closeMatch && req.method === 'POST') {
      const result = await closeSession(decodeURIComponent(closeMatch[1]));
      return json(result, result.ok ? 200 : 400);
    }

    // Removing a **failed** row, which is not closing it. `close` turns a session
    // into a closed record — a claim that it ran and was stopped — and for a row
    // whose create never finished that is a lie the list keeps forever, since
    // `reconcile` deliberately leaves a failed row as it failed. The rule (only
    // a failed row, only once its terminal is over) is `removalRefusal`, and the
    // status codes say which answer it was: 404 for an id that is not here, 409
    // for a row that is not removable, 200 only when the row really went.
    const deleteSessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
    if (deleteSessionMatch && req.method === 'DELETE') {
      const result = await deleteSession(decodeURIComponent(deleteSessionMatch[1]));
      const status = result.ok ? 200 : result.code === 'unknown_session' ? 404 : 409;
      return json(result, status);
    }

    if (pathname === '/api/sessions/reconcile' && req.method === 'POST') {
      return json(await reconcileSessions());
    }

    if (pathname === '/api/health') {
      const hc = hcStatus();
      if (hc.ok) {
        markMachineSeen('local', hc.version ?? null);
      }
      // pi is what every session, task start, resume and custodian call runs, and
      // it is a *file on this host*: hc knows programs, not installs, so nothing
      // in the fleet view can say "install it". This is the one place that can,
      // and the shell turns `pi.ok === false` into a banner on every route.
      const pi = await probePi(null);
      const host = listMachines().find(isLocalMachine)?.label ?? null;
      return json({
        ok: true,
        service: 'hc-watchtower',
        version: VERSION,
        // Which of this host's gateways answered — `null` on the fleet's own, and
        // the shell's only way to say "you are on a worktree build"
        // (`WATCHTOWER_INSTANCE`, `server/instance.ts`).
        instance: INSTANCE,
        hc,
        pi: { ok: pi.ok, path: pi.path, version: pi.version, error: pi.error, reason: pi.reason, machine: host },
        // Where the board lives. `mode` is the fact; the port tells two standalone
        // instances apart without naming a host.
        store: { mode: STORE_MODE, port: STORE_MODE === 'standalone' ? storeBasePort() : null },
        build: BUILD,
        db: { path: isDirectLocalRequest(req, peer) ? DB_PATH : null, machines: machineCount() },
        uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
      });
    }

    // ── worktrees (a run's own checkout) ────────────────────────────
    // A project's shared space is where work starts, and where a second run has
    // to wait (`checkout_busy`). A worktree is the way out: the same repo, its
    // own branch and directory, so two cards can be live at once. The rows are
    // this gateway's (`worktree` in db.ts) — git owns whether the directory
    // exists, and every read asks the machine.
    if (pathname === '/api/worktrees' && req.method === 'GET') {
      const projectId = (url.searchParams.get('project') ?? '').trim();
      if (!projectId) return json({ error: 'project_required' }, 400);
      const worktrees = await listWorktrees(projectId);
      // How many cards point at each directory, and the ones git has that this
      // gateway did not cut (a person's own `git worktree add` in a session).
      // Best effort: a missing store is a count of zero, not a failed read.
      const cards = await countCardsByCwd(projectId);
      return json({
        ok: true,
        worktrees: worktrees.map((worktree) => ({ ...worktree, cards: cards.get(worktree.path) ?? 0 })),
        git: await gitWorktreesFor(projectId),
        // A project whose checkout is the only copy has no repo, so it has no
        // worktrees to cut — the panel says that instead of offering a form whose
        // only answer would be a refusal.
        repo: await projectHasRepo(projectId),
      });
    }

    if (pathname === '/api/worktrees' && req.method === 'POST') {
      let body: {
        projectId?: string;
        machineId?: string;
        branch?: string;
        base?: string;
        title?: string;
        previewUrl?: string;
      } = {};
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const projectId = (body.projectId ?? '').trim();
      const machineId = (body.machineId ?? '').trim();
      if (!projectId) return json({ error: 'project_required' }, 400);
      if (!machineId) return json({ error: 'machine_required' }, 400);
      const result = await createWorktree({
        projectId,
        machineId,
        branch: body.branch ?? '',
        base: body.base ?? null,
        title: body.title ?? null,
        previewUrl: body.previewUrl ?? null,
      });
      if (!result.ok) return json({ error: result.error, detail: result.detail }, result.status);
      return json({ ok: true, worktree: result.worktree }, 201);
    }

    const worktreeMatch = /^\/api\/worktrees\/([A-Za-z0-9-]{1,64})$/.exec(pathname);
    // Where the checkout is being served. The app does not host a preview — a dev
    // server or a built instance does — so this is the one place the address is
    // recorded: the panel links it, and the card's brief hands it to the agent.
    if (worktreeMatch && req.method === 'PATCH') {
      let body: { previewUrl?: unknown } = {};
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      if (typeof body.previewUrl !== 'string') return json({ error: 'previewUrl_required' }, 400);
      const result = setWorktreePreviewUrl(worktreeMatch[1]!, body.previewUrl);
      if (!result.ok) return json({ error: 'preview_invalid', detail: result.detail }, 400);
      return json({ ok: true, previewUrl: result.url });
    }

    if (worktreeMatch && req.method === 'DELETE') {
      // `?force=1` is the second click, after the file list has been read. It is
      // never implied: the first refusal names the files.
      const force = url.searchParams.get('force') === '1';
      const result = await removeWorktree(worktreeMatch[1]!, { force });
      if (!result.ok) return json({ error: result.error, detail: result.detail }, result.status);
      return json({ ok: true, ...result.removed });
    }

    // ── prompts (the words this gateway sends to pi) ─────────────────
    // The catalog is code, the edit is a row (`prompt` in db.ts), and the two
    // questions a settings page asks are "what is it now" and "put it back". A
    // read costs one table scan of a handful of rows, and the callers
    // (`askCustodian`, `cardBrief`) read the same table on every use — so an
    // edited prompt is the next call's, with no restart and no cache to clear.
    if (pathname === '/api/prompts' && req.method === 'GET') {
      return json({ ok: true, prompts: listPrompts() });
    }

    const promptEditMatch = /^\/api\/prompts\/([a-z][a-z0-9]*\.[a-z][a-z0-9]*)$/.exec(pathname);
    if (promptEditMatch && req.method === 'PUT') {
      let body: { body?: unknown } = {};
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      // A body that is not a string is not an empty prompt: saying which one it
      // was would let `{"body": 42}` read as "you cannot empty a prompt".
      if (typeof body.body !== 'string') return json({ error: 'body_required' }, 400);
      const result = savePrompt(promptEditMatch[1]!, body.body);
      if (!result.ok) return json({ error: result.error, detail: result.detail }, result.status);
      return json({ ok: true, prompt: result.prompt });
    }

    // The edit, dropped: what the build ships is the default again. A prompt with
    // no row is not an error — that is the state being asked for.
    if (promptEditMatch && req.method === 'DELETE') {
      const prompt = resetPrompt(promptEditMatch[1]!);
      if (!prompt) {
        return json(
          { error: 'unknown_prompt', detail: `${promptEditMatch[1]} is not a prompt this gateway sends` },
          404,
        );
      }
      return json({ ok: true, prompt });
    }

    if (pathname === '/api/fleet') {
      const force = url.searchParams.get('force') === '1';
      return json(await fleetTree(force));
    }

    if (pathname === '/api/machines/live') {
      return json(await machineLivePayload());
    }

    // ── projects (the store) ───────────────────────────────────────────
    // The one upstream that is not herdr. Truth about projects, workspaces,
    // runs and placement lives in the store on loopback; this gateway only
    // forwards it, which is why there is no table, no cache and no import from
    // that repo. `WATCHTOWER_STORE_URL` is read
    // per request by `storeBase()`: it is optional, and an unset value must not
    // be a boot-time decision.
    if (pathname === '/api/projects' && req.method === 'GET') {
      try {
        const upstream = await storeFetch('/projects', {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(3_000),
        });
        const body = await upstream.text();
        if (!upstream.ok) {
          // An upstream that answers with an error is as unusable as one that
          // is not there, and the UI has one card for both.
          return json(
            {
              error: 'store_unreachable',
              detail: `the store answered ${upstream.status}${body ? `: ${body.slice(0, 200)}` : ''}`,
            },
            502,
          );
        }
        // The one thing read out of it: a project the store renumbered carries
        // `legacyId`, and this cache's own references are moved onto the new id
        // once. The body itself is still passed through unchanged below.
        if (!projectIdsReconciled) {
          try {
            reconcileProjectRows(JSON.parse(body));
          } catch {
            /* not JSON: the pass-through below is still the honest answer */
          }
        }
        // Passed through unchanged, deliberately: the body is the watchtower's
        // contract, and re-encoding it here would be a second shape to keep in
        // step with `contract.ts`. Only the caching header is forced.
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (err) {
        return json({ error: 'store_unreachable', detail: storeReason(err) }, 502);
      }
    }

    // The one write. Over a socket it is only accepted when the upstream is
    // *named*: the GET default exists to read a local instance, and creating in a
    // guessed host is not a risk worth taking for one form. Embedded, the store is
    // this process, so there is no host to guess and nothing to name.
    if (pathname === '/api/projects' && req.method === 'POST') {
      const named = (process.env.WATCHTOWER_STORE_URL?.trim() ?? '').replace(/\/+$/, '');
      if (!storeIsEmbedded() && !named) {
        return json(
          {
            error: 'store_unreachable',
            detail: 'WATCHTOWER_STORE_URL is not set — projects are created in the store',
          },
          502,
        );
      }
      // A repo-less project is anchored to a directory, and that directory is
      // created here, before the project row exists: if it cannot be made (taken
      // path, populated folder, no such machine) there is nothing to record.
      let payload = await req.text();
      try {
        const draft = JSON.parse(payload) as { name?: string; repo?: string | null; machineId?: string; path?: string };
        const wantsRepo = typeof draft.repo === 'string' && draft.repo.trim().length > 0;
        if (draft.name && !wantsRepo) {
          const machines = listMachines();
          // The form and the API speak two id spaces: this gateway's (`local`)
          // and the store's (`vps`), bridged by the machine row's store id —
          // `store_id` in the registry seed, the `watchtower_id` column here (the
          // cache's storage name for the same value). Accept both, because the
          // create form posts the one the store can honour.
          const hcMachineOf = (id: string | undefined) => {
            if (!id) return machines.find((m) => !m.hc_name) ?? null;
            return machines.find((m) => m.id === id) ?? machines.find((m) => m.watchtower_id === id) ?? null;
          };
          const target = hcMachineOf(draft.machineId);
          if (!target) {
            return json({ error: 'machine_unknown', detail: `no machine "${draft.machineId}"` }, 400);
          }
          // The store names machines its own way (vps/machine-a/mini); the bridge is
          // this row's store id. Without this the create answers `unknown_machine`
          // for a machine this gateway plainly has.
          const storeId = target.watchtower_id;
          if (!storeId) {
            return json(
              { error: 'machine_unmapped', detail: `${target.label} has no store_id, so a project cannot be placed on it` },
              400,
            );
          }
          const path = draft.path?.trim() || `${PROJECTS_ROOT}/${projectSlug(draft.name)}`;
          const prepared = await prepareWorkspaceDir(target.hc_name, path);
          if (!prepared.ok) return json({ error: prepared.error, detail: prepared.detail }, 400);
          // Send the resolved pair on, so the registry records exactly the path
          // that was just created instead of recomputing a default of its own.
          payload = JSON.stringify({ ...draft, machineId: storeId, path: prepared.path });
        }
      } catch {
        /* not JSON: the watchtower answers with its own 400 */
      }

      try {
        const upstream = await storeFetch('/projects', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: payload,
          signal: AbortSignal.timeout(3_000),
        });
        const body = await upstream.text();
        // Status and body pass through unchanged for the four answers the form
        // knows what to do with: 201 closes it, 400 and 409 explain themselves
        // in `detail`/`error` right under its fields.
        if ([200, 201, 400, 409].includes(upstream.status)) {
          return new Response(body, {
            status: upstream.status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        return json(
          {
            error: 'store_unreachable',
            detail: `the store answered ${upstream.status}${body ? `: ${body.slice(0, 200)}` : ''}`,
          },
          502,
        );
      } catch (err) {
        return json({ error: 'store_unreachable', detail: storeReason(err) }, 502);
      }
    }

    // PATCH /api/projects/<id> — promote a workspace-anchored project to repo
    const projectPatchMatch = /^\/api\/projects\/([A-Za-z0-9_]{1,64})$/.exec(pathname);
    if (projectPatchMatch && req.method === 'PATCH') {
      // A named upstream, like the create: the store's own default is loopback,
      // and this is a write.
      const base = (process.env.WATCHTOWER_STORE_URL?.trim() ?? '').replace(/\/+$/, '');
      if (!base) {
        return json({ error: 'store_unreachable', detail: 'WATCHTOWER_STORE_URL is not set' }, 502);
      }
      const payload = await req.text();
      // A promotion that names a repo which does not exist makes every later
      // placement try to clone nothing, so it is checked before it is recorded.
      try {
        const draft = JSON.parse(payload) as { repo?: string };
        if (draft.repo && draft.repo.trim()) {
          const exists = await repoExists(draft.repo.trim());
          if (!exists.ok) {
            return json(
              {
                error: 'repo_not_found',
                detail: `gh cannot see ${draft.repo.trim()}${exists.detail ? `: ${exists.detail}` : ''} — create it first, then promote`,
              },
              400,
            );
          }
        }
      } catch {
        /* not JSON: the registry answers with its own 400 */
      }
      try {
        const upstream = await storeFetch(`/projects/${encodeURIComponent(projectPatchMatch[1])}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: payload,
          signal: AbortSignal.timeout(3_000),
        });
        const body = await upstream.text();
        // A rename is one column in the store; this cache also keeps the name as
        // a snapshot on every session of that project (so a list still reads
        // when the store is down). The answer — not the request — is what the
        // snapshot is written from: a refused rename must not relabel anything.
        if (upstream.ok && /"name"/.test(body)) {
          try {
            const answered = JSON.parse(body) as { id?: string; name?: string };
            if (answered.id && answered.name) renameProjectSnapshot(answered.id, answered.name);
          } catch {
            /* not JSON: the pass-through below is still the honest answer */
          }
        }
        return new Response(body, {
          status: upstream.status,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (err) {
        return json({ error: 'store_unreachable', detail: storeReason(err) }, 502);
      }
    }

    // ── a project's meta rows and its spaces ─────────────────────────
    // Rows that belong to the project, so they live where the project lives: a
    // note, a link or a screenshot added on stage is the same row on prod,
    // because both read the one store. One route family for the three kinds —
    // `/meta` plus `/meta/<rowId>`, and `/meta/<rowId>/data` for a picture's
    // bytes — because they are one table with a `type` on the row.
    //
    // The gateway stores nothing and interprets nothing here — except the size
    // of an upload, refused before it is forwarded rather than streamed into a
    // loopback port that will only throw it away. A space is the project's
    // machine-and-folder rows: the store validates the path, the machine and the
    // single default, because the store is what owns every other reader's answer.
    const projectPageMatch = /^\/api\/projects\/([A-Za-z0-9_]{1,64})\/(meta|workspaces)(?:\/([A-Za-z0-9_]{1,64})(\/data)?)?$/.exec(pathname);
    if (projectPageMatch) {
      const [, projectId, kind, rowId, dataPath] = projectPageMatch;
      // The store's own size cap is the authority (4 MB); this only stops the
      // gateway buffering something absurd on the way there.
      const MAX_UPLOAD = 8 * 1024 * 1024;
      let body: ArrayBuffer | undefined;
      if (req.method === 'POST' || req.method === 'PATCH') {
        body = await req.arrayBuffer();
        if (body.byteLength > MAX_UPLOAD) {
          return json({ error: 'image_too_large', detail: 'images are capped at 4 MB' }, 413);
        }
      }
      try {
        const upstream = await storeFetch(
          `/projects/${projectId}/${kind}${rowId ? `/${rowId}` : ''}${dataPath ? '/data' : ''}${url.search}`,
          {
            method: req.method,
            headers: {
              accept: 'application/json',
              ...(body ? { 'content-type': req.headers.get('content-type') ?? 'application/json' } : {}),
            },
            body,
            // An image is bytes, not a card read: the extra seconds are one
            // upload on a loopback hop, not a slow upstream.
            signal: AbortSignal.timeout(10_000),
          },
        );
        const type = upstream.headers.get('content-type') ?? 'application/json';
        // The bytes pass through as bytes, with their own type: a JSON
        // re-encoding of a PNG is a corrupt PNG.
        if (!type.startsWith('application/json')) {
          const headers: Record<string, string> = {
            'content-type': type,
            // An image id never changes its bytes, so the store's long cache is
            // safe to keep: a page of screenshots costs nothing on a re-poll.
            'cache-control': upstream.headers.get('cache-control') ?? 'no-store',
          };
          const length = upstream.headers.get('content-length');
          // Only when it is a real length: an empty header would be a claim
          // about a body that is about to be written here.
          if (length) headers['content-length'] = length;
          return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers });
        }
        return new Response(await upstream.text(), {
          status: upstream.status,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (err) {
        return json({ error: 'store_unreachable', detail: storeReason(err) }, 502);
      }
    }

    // ── pi installs (the pi-agents audit) ────────────────────────────
    // An install is not a fleet read: it is why the machines view can say
    // "sub-agents are unavailable on machine-a" and offer the one command that
    // fixes it. The handler owns its own paths and answers null for the rest.
    {
      const piAudit = await handlePiAudit(pathname, req);
      if (piAudit) return piAudit;
    }

    // ── tasks: a project's board ──────────────────────────────────────
    // Cards live in the store (it owns meaning); the gateway forwards the
    // two reads/writes and implements the one thing watchtower cannot do: start
    // an agent, which needs hc and this process's session table.
    if (pathname === '/api/tasks' && (req.method === 'GET' || req.method === 'POST')) {
      // `project` narrows the read and `archived` picks a side of the archive
      // line (`1` = only archived, `all` = both; absent = the board's cards).
      // Both are the store's questions, so they are forwarded rather than
      // interpreted here — an old store ignores the extra param and answers the
      // list it always did, which is a board with no archive page behind it.
      const params = new URLSearchParams();
      if (req.method === 'GET') {
        const project = url.searchParams.get('project');
        const archived = url.searchParams.get('archived');
        if (project) params.set('project', project);
        if (archived) params.set('archived', archived);
      }
      const query = params.toString() ? `?${params.toString()}` : '';
      const payload = req.method === 'POST' ? await req.text() : undefined;
      try {
        const upstream = await storeFetch(`/tasks${query}`, {
          method: req.method,
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: payload,
          signal: AbortSignal.timeout(3_000),
        });
        const body = await upstream.text();
        return new Response(body, {
          status: upstream.status,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (err) {
        return json({ error: 'store_unreachable', detail: storeReason(err) }, 502);
      }
    }

    // ── board: cards with the run each one points at ──────────────────
    // `/api/tasks` stays a plain forward; this is the one read that joins a card
    // to what hc says about its session, because "is this finished" and "did the
    // agent claim it" are this process's to answer. It is also where the one
    // automatic move happens (doing → review, on the agent's own claim).
    if (pathname === '/api/board' && req.method === 'GET') {
      const project = url.searchParams.get('project');
      try {
        return json({ cards: await boardFor(project ?? undefined) });
      } catch (err) {
        // A card shape this gateway does not understand is a *contract* failure,
        // not an unreachable store, and the two need different fixes.
        return contractMismatchResponse(err) ?? json({ error: 'store_unreachable', detail: storeReason(err) }, 502);
      }
    }

    // A card is forwarded, not interpreted: PATCH moves or edits it, DELETE
    // removes it (the store refuses one a run holds — `409 task_active`, passed
    // through unchanged so the sheet can say why).
    const taskMatch = /^\/api\/tasks\/([A-Za-z0-9_]{1,64})$/.exec(pathname);
    if (taskMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const id = taskMatch[1];
      const payload = req.method === 'PATCH' ? await req.text() : undefined;
      let query = '';
      let closedSession: string | null = null;

      if (req.method === 'DELETE') {
        // Delete is the one task write this process judges, because the only
        // fact that matters — is a run working this card — lives here: the card's
        // session row joined to hc's live terminal. `boardFor` is what `/api/board`
        // reads, so the verdict comes from the same rules the pill shows.
        let verdict: DeleteVerdict = 'allow';
        let card: BoardCard | undefined;
        try {
          card = (await boardFor()).find((c) => c.id === id);
          if (card) verdict = deleteVerdict(card.run.state);
        } catch {
          // hc or the store did not answer. Unknown is not "safe": the lane guard
          // in the store still refuses a `doing` card, so the worst case is a
          // refusal with a fix in it, never a deleted live run.
          verdict = 'allow';
        }
        if (verdict === 'refuse') {
          return json(
            {
              error: 'run_active',
              task: id,
              detail:
                card?.run.detail ??
                'this card\'s agent is mid-turn — stop or close the run before deleting the card',
            },
            409,
          );
        }
        if (verdict === 'close' && card?.sessionId) {
          const closed = await closeSession(card.sessionId);
          if (closed.ok) closedSession = card.sessionId;
        }
        // A `doing` card whose run is settled is the case the store cannot see.
        if (card?.state === 'doing') query = '?runs=settled';
      }

      try {
        const upstream = await storeFetch(`/tasks/${id}${query}`, {
          method: req.method,
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: payload,
          signal: AbortSignal.timeout(3_000),
        });
        const body = await upstream.text();
        if (req.method !== 'DELETE' || closedSession === null) {
          return new Response(body, {
            status: upstream.status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        // Only on a successful delete: a refusal must not claim it closed a session.
        let parsed: Record<string, unknown> = {};
        try {
          parsed = upstream.ok ? (JSON.parse(body) as Record<string, unknown>) : {};
        } catch {
          parsed = {};
        }
        return json({ ...parsed, closedSession }, upstream.status);
      } catch (err) {
        return json({ error: 'store_unreachable', detail: storeReason(err) }, 502);
      }
    }

    // ── nudges ────────────────────────────────────────────────────────
    // Deterministic, and only when something is unset: a project with a repo, a
    // default machine and a checkout answers [] without contacting a machine.
    // The project page asks on visit; session create asks when a second session
    // makes "this has outgrown one machine" true.
    const nudgeMatch = /^\/api\/projects\/([A-Za-z0-9_-]{1,64})\/nudges$/.exec(pathname);
    if (nudgeMatch && req.method === 'GET') {
      const names = await machineNames();
      const count = await (async () => {
        try {
          const res = await storeFetch(`/tasks?project=${encodeURIComponent(nudgeMatch[1]!)}`, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(3_000),
          });
          return res.ok ? ((await res.json()) as unknown[]).length : 0;
        } catch {
          return 0;
        }
      })();
      // `count` keeps a cold project from paying for a machine round-trip; the
      // real gate is inside computeNudges.
      void count;
      return json(
        await computeNudges(nudgeMatch[1]!, {
          hcMachineForWorkspace: (id) => names.get(id) ?? null,
        }),
      );
    }

    // ── the project custodian ─────────────────────────────────────────
    // Stateless and read-only: one question, one answer, nothing to track. It is
    // serialised per project because two pi processes summarising one board is
    // just cost.
    const custodianMatch = /^\/api\/projects\/([A-Za-z0-9_-]{1,64})\/custodian$/.exec(pathname);
    if (custodianMatch && req.method === 'POST') {
      let body: { preset?: string; question?: string } = {};
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const preset = body.preset && CUSTODIAN_PRESETS.includes(body.preset as CustodianPreset)
        ? (body.preset as CustodianPreset)
        : undefined;
      const question = (body.question ?? '').trim().slice(0, 500);
      if (!preset && !question) return json({ error: 'preset_or_question_required' }, 400);

      const projectId = custodianMatch[1]!;
      if (custodianBusy.has(projectId)) {
        return json({ error: 'custodian_busy', detail: 'one answer at a time per project' }, 429);
      }
      custodianBusy.add(projectId);
      try {
        const answer = await askCustodian({ projectId, preset, question });
        if (!answer.ok) {
          const status = answer.error === 'project_not_found' ? 404 : 502;
          return json({ error: answer.error }, status);
        }
        return json(answer);
      } finally {
        custodianBusy.delete(projectId);
      }
    }

    // The answers that were given before, newest first. The gateway's own table
    // (`custodian_log` in db.ts) and the only reader of it: an answer exists
    // nowhere else once the browser drops it — pi ran with `--no-session`.
    // `?limit=` is clamped in `listCustodianLogs`, so a caller cannot ask for
    // more than the table keeps.
    const custodianLogsMatch = /^\/api\/projects\/([A-Za-z0-9_-]{1,64})\/custodian\/logs$/.exec(pathname);
    if (custodianLogsMatch && req.method === 'GET') {
      const requested = Number(new URL(req.url).searchParams.get('limit') ?? '');
      const limit = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 50;
      return json({ ok: true, logs: listCustodianLogs(custodianLogsMatch[1]!, limit) });
    }

    // One question off the log. A record is a person's own history, so a row is
    // theirs to drop — the failed runs nobody needs to read again, a question
    // asked against the wrong project — and this is the only write the table
    // takes after a row is written (`recordCustodianLog` appends, never edits).
    // Scoped by project, so a tab left open on one project cannot delete
    // another's row; an id that is already gone answers 404 rather than 200.
    const custodianLogMatch = /^\/api\/projects\/([A-Za-z0-9_-]{1,64})\/custodian\/logs\/(\d{1,19})$/.exec(pathname);
    if (custodianLogMatch && req.method === 'DELETE') {
      const id = Number(custodianLogMatch[2]);
      const removed = deleteCustodianLog(custodianLogMatch[1]!, id);
      return removed ? json({ ok: true, id }) : json({ error: 'unknown_log', detail: `no log row ${id} in this project` }, 404);
    }

    const taskStartMatch = /^\/api\/tasks\/([A-Za-z0-9_]{1,64})\/start$/.exec(pathname);
    if (taskStartMatch && req.method === 'POST') {
      let body: { machineId?: string; cwd?: string } = {};
      try {
        body = (await req.json()) as typeof body;
      } catch {
        /* an empty body is fine: the defaults are the card's own fields */
      }
      return await startTask(taskStartMatch[1]!, body);
    }

    // Queueing a start for a checkout another card holds, and taking the request
    // back. This row is the gateway's own (`queue` in db.ts): the store knows
    // nothing about cards waiting for a directory, and a card it does not know
    // about could not be started from anywhere else.
    const taskQueueMatch = /^\/api\/tasks\/([A-Za-z0-9_]{1,64})\/queue$/.exec(pathname);
    if (taskQueueMatch && req.method === 'POST') {
      let body: { machineId?: string; cwd?: string } = {};
      try {
        body = (await req.json()) as typeof body;
      } catch {
        /* the refusals below say what is missing */
      }
      return await enqueueTask(taskQueueMatch[1]!, body);
    }
    if (taskQueueMatch && req.method === 'DELETE') {
      // Idempotent: a row another tab already removed is exactly the outcome the
      // caller wanted, and "it was not there" would be a second kind of success.
      deleteQueue(taskQueueMatch[1]!);
      return json({ queued: false });
    }
    if (taskQueueMatch && req.method === 'PATCH') {
      // The line's order, moved by a person: `{ index }` is the rank the card
      // takes in its own checkout's queue (1 is the head). Only rows sharing that
      // `(machine_id, cwd)` are renumbered, in one transaction (db.reorderQueue),
      // and the answer is the line as it now stands — the board paints it before
      // the write and reconciles on the next read.
      //
      // This is the one queue write that says nothing about *whether* a card may
      // run: that is still `startTask`'s decision, re-read when the queue drains,
      // exactly as before. So the only refusal here is the row not existing.
      let body: { index?: unknown } = {};
      try {
        body = (await req.json()) as typeof body;
      } catch {
        /* the refusal below says what is missing */
      }
      const index = body.index;
      if (typeof index !== 'number' || !Number.isFinite(index)) {
        return json({ error: 'index_required', detail: 'say which place in the line this card takes' }, 400);
      }
      const moved = reorderQueue(taskQueueMatch[1]!, index);
      if (!moved) {
        return json({ error: 'not_queued', detail: 'this card is not waiting in a queue' }, 404);
      }
      return json(moved);
    }

    // Registering a machine the core dials that this registry has no row for:
    // the `register me` pill on the machines page. Three writes (machines.json,
    // the cache row, the board's row) — see server/registerMachine.ts for why
    // they happen in that order and what a refusal from each one means.
    if (pathname === '/api/machines' && req.method === 'POST') {
      let body: unknown = null;
      try {
        body = await req.json();
      } catch {
        return json({ error: 'invalid_body', detail: 'body must be JSON' }, 400);
      }
      const outcome = await registerMachine(body);
      return json(outcome.body, outcome.status);
    }

    if (pathname === '/api/machines') {
      return json(listMachines());
    }

    // Editing a registered machine's row — the ssh target and the board id, the
    // two facts a typo used to freeze until a `machines.json` edit and a restart.
    // Two writes (the file, then the cache row); see server/editMachine.ts.
    const machineEditMatch = /^\/api\/machines\/([A-Za-z0-9_-]{1,64})$/.exec(pathname);
    if (machineEditMatch && req.method === 'PATCH') {
      let body: unknown = null;
      try {
        body = await req.json();
      } catch {
        return json({ error: 'invalid_body', detail: 'body must be JSON' }, 400);
      }
      const outcome = await editMachine(machineEditMatch[1]!, body);
      return jsonLine(outcome.body, outcome.status);
    }

    // `hc machine ls`, verbatim plus what it means: every machine the core
    // dials, and which of those this registry cannot label yet.
    if (pathname === '/api/machines/core') {
      const [core, unregistered] = await Promise.all([listCoreMachines(), unregisteredCoreMachines()]);
      if (!core.ok) return json({ error: 'hc_unreachable', detail: core.error, machines: [], unregistered: [] }, 502);
      return json({ machines: core.data.machines, unregistered });
    }

    if (pathname.startsWith('/api/')) {
      return json({ error: 'not_found', path: pathname }, 404);
    }

    return serveStatic(pathname);
  },
});

console.log(`hc-watchtower gateway listening on http://${HOST}:${server.port}`);
console.log(`  hc      ${HC_BIN}`);
if (storeToken()) console.log('  store    token   configured (WATCHTOWER_STORE_TOKEN)');
await startEmbeddedStore();
if (!storeIsEmbedded()) void checkStoreContract();
void reconcileProjectIds();
void probePi(null).then((pi) => {
  // Not fatal, and not a boot failure: the gateway serves everything that does
  // not run a program. It *is* the loud line, because the alternative is a
  // session create that fails with `spawn_failed` and no reason.
  if (pi.ok) console.log(`  pi      ${pi.path}`);
  else if (pi.reason === 'unreachable') {
    // Not the same fact as a missing pi, and not worded as one.
    console.warn(`  pi      cannot check — ${pi.error}; sessions will fail if it is not installed`);
  } else {
    console.warn(`  pi      MISSING — ${pi.error}; sessions cannot be created until it is installed`);
  }
});
console.log(`  cache   ${DB_PATH}`);
console.log(`  static  ${DIST_DIR}`);
console.log(
  AUTH_ENABLED
    ? `  auth    session cookie (hs256 jwt, ${Math.round(AUTH_TTL_SECONDS / 3600)}h${AUTH_ALLOW_BASIC ? '; basic kept for scripts' : '; basic off'}${TRUST_LOCALHOST ? '; direct loopback skips it' : ''})`
    : '  auth    DISABLED — set BASIC_AUTH_USER/BASIC_AUTH_PASS before exposing this',
);
// The hatch is only legitimate when it is visible: a bypass nobody can see at
// boot is a bypass that becomes the deployment.
if (!AUTH_ENABLED && !isLoopbackHost(HOST) && ALLOW_INSECURE_BIND) {
  console.warn(`  bind    ${HOST} with no credentials — WATCHTOWER_ALLOW_INSECURE_BIND=1 is doing that`);
}

/**
 * hc wraps a message when its sender looks like an agent from another machine —
 * and the CLI labels a non-terminal caller `server/ppid:<pid>`, whose slash
 * makes `tagged()` treat it as `machine/t7`. The result is a prompt delivered to
 * pi as `<hc from="server/ppid:…">…</hc>`: provenance an agent wants, noise a
 * person does not, and it breaks the chat's echo matching. `notes = false` is
 * hc's own switch for "type nothing on my own"; say so at boot, once.
 */
function warnIfHcNotesWrap(): void {
  const configHome = process.env.XDG_CONFIG_HOME ?? join(HOME, '.config');
  const path = join(configHome, 'herdr-core', 'config.toml');
  try {
    if (/^\s*notes\s*=\s*false\s*$/m.test(readFileSync(path, 'utf8'))) return;
  } catch {
    /* no config file: notes default to on */
  }
  console.warn(`  note    hc notes are on: prompts can arrive wrapped as <hc from="…">…</hc>`);
  console.warn(`          set \`notes = false\` in ${path} and restart the core`);
}

warnIfHcNotesWrap();

/**
 * How often the gateway sweeps its own board: hand-offs, stalled runs, and the
 * queued starts waiting behind both.
 *
 * Until now all three ran *only inside `boardFor`* — that is, only when somebody
 * opened a board. A queue therefore drained on a page view, and a run that
 * settled without a claim held its checkout until a person happened to look. One
 * minute is the resolution a person notices, and the sweep is idempotent: every
 * cutoff is a timestamp, so a missed tick is never a missed card.
 *
 * This is the one place the gateway acts with nobody watching, and what it can
 * do is deliberately small: move a settled card from `doing` to `review` (never
 * `done`), start a card whose queue row already asked to be started, and settle
 * a session row whose terminal has ended. All three are things a read would do
 * anyway; the tick only removes "somebody has to be looking" from the condition.
 * `BOARD_TICK_MS=0` turns it off, which is what a scratch instance wants.
 */
const BOARD_TICK_MS = Number(process.env.BOARD_TICK_MS ?? 60_000);

let boardTickRunning = false;
function startBoardTick(): void {
  if (!(BOARD_TICK_MS > 0)) {
    console.log('  board   tick off (BOARD_TICK_MS=0) — queues drain on a board read only');
    return;
  }
  const tick = async (): Promise<void> => {
    // One at a time: a slow hc read must not stack ticks, and two overlapping
    // sweeps would see the same `doing` card twice.
    if (boardTickRunning) return;
    boardTickRunning = true;
    try {
      await boardFor();
      // Sessions are settled here too, for the same reason the card sweep is:
      // otherwise a pi that died right after its create stays `running` until
      // the process restarts, and the only symptom a person sees is a terminal
      // that will not attach. One `hc ls --all` a minute; rows that are all
      // `closed` cost nothing (`reconcileSessions` returns before reading hc).
      await reconcileSessions();
    } catch (err) {
      // A failed sweep is a log line, never a crashed gateway: the board keeps
      // serving, and the next tick retries the same cards.
      console.warn(`  board   tick failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      boardTickRunning = false;
    }
  };
  setInterval(() => void tick(), BOARD_TICK_MS);
  // One shortly after boot, so a restart does not leave a queue waiting the full
  // first minute. Not at zero: boot is already talking to hc for the machines.
  setTimeout(() => void tick(), 10_000);
  console.log(`  board   tick every ${Math.round(BOARD_TICK_MS / 1000)}s — hand-offs, stalled runs, queued starts`);
}

startBoardTick();

function shutdown(signal: string): void {
  console.log(`\n${signal} — shutting down`);
  hub.stop();
  void server.stop(true).then(() => process.exit(0));
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

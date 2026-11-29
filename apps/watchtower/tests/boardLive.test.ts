/**
 * The board against a real store: cards read, one derived run each, and the one
 * automatic move (`doing → review` on the agent's own claim) happening exactly
 * once — then not again, no matter how often the board is re-read.
 *
 * The live half of the board. `server/board.test.ts` covers the pure
 * rules with hand-made inputs; this one checks that they still hold against the
 * service that owns the cards, over the wire the gateway actually uses.
 *
 * ── what is REAL ───────────────────────────────────────────────────────────
 *   · a real store process — `bun run src/main.ts` in `packages/store` —
 *     on 127.0.0.1, on a port the kernel picked, with its own SQLite file in a
 *     mkdtemp dir under `$HOME/.cache`. It never binds 5281 and never opens the
 *     live board (`~/apps/hc-@watchtower/store/data/watchtower.sqlite`); the DB
 *     path and the port are both handed to it in `WATCHTOWER_STORE_DB`/`_PORT`.
 *   · every card read and every write as HTTP: `POST /projects`, `POST /tasks`,
 *     `PATCH /tasks/:id`, `GET /tasks?project=` — the routes `readTasks`,
 *     `patchCard` and `startTask` in `server/main.ts` call, with the bodies and
 *     headers `patchCard` sends.
 *   · the decision itself out of `server/board.ts`: `deriveRun`,
 *     `handoffMoves`, `needsPerson` — the same functions `boardFor` and
 *     `applyHandoffs` call. Nothing here re-types a lane or a sentinel.
 *   · the transcript through the real reader: `readTranscript` (its local-file
 *     branch) → `parseTranscript` → `handoffOf`, which is exactly the chain
 *     `transcriptFor` + `handoffFor` compose in `server/main.ts`. The JSONL is
 *     written by this test as a *file*, so the sentinel is found the way it is
 *     found in production — not handed to a regex as a fixture string.
 *
 * ── what is STUBBED, and why ───────────────────────────────────────────────
 *   · `hc`. A card's run is a join of three facts — its session row, one
 *     `hc ls --all`, and (when settled) one `hc get` — and hc is the only thing
 *     that knows whether the program in a pane is mid-turn. Booting a real core
 *     with a real pi in it, for a test, is a different test with a fleet behind
 *     it; so the two values `deriveRun` reads are literals in `FACTS` below —
 *     the same fields `boardFor` copies off a `FleetAgent` (`status`, `turn`,
 *     `status_ms`) plus the session row's `state`/`created_at`. Nothing spawns
 *     hc, so this test cannot touch a real terminal or a real machine.
 *   · consequently `boardFor`'s *join* (card.sessionId → session row →
 *     `${machine_id}/${pane_id}` → the terminal from `fleetTree`) is not
 *     exercised; `readBoard` below hands `deriveRun` the facts for a session id
 *     directly. The join is one map lookup in `server/main.ts`; the rules it
 *     feeds are what can be wrong quietly, and they are what this covers.
 *   · `applyHandoffs`' two in-process guards — `handoffInFlight` and the 60 s
 *     `handoffMoved` memo — are not exercised: they exist for two board reads
 *     *racing inside one gateway process*, and they live in `server/main.ts`,
 *     which cannot be imported without binding a port and dialling the fleet.
 *     What this test does prove is the property those guards are a shortcut
 *     around: once the write has landed, the durable state itself refuses a
 *     second one, which is true for every reader, in every process.
 *   · the mover loop (`applyHandoffs` in this file) is the test's own four
 *     lines, each marked with the `server/main.ts` line it mirrors. The
 *     *decision* it applies is not copied: it is `handoffMoves`.
 *
 * What would make this test lie, and therefore what it asserts instead of just
 * "it passed": the move is proved to have *landed* (the store's `updatedAt`
 * moves and a fresh GET says `review`), so the later "no second move" cannot be
 * satisfied by a store that ignored the write.
 *
 * The five tests are one scenario in order, not five independent cases: the move
 * is a state transition, and "it happens once" only means something if the same
 * file read the board before it, caused it, and read the board again after.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  deriveRun,
  handoffMoves,
  handoffOf,
  needsPerson,
  type CardRun,
  type RunSession,
  type RunTerminal,
} from '../server/board';
import type { MachineRow } from '../server/db';
import { readTranscript } from '../server/sessions/transcript';

/** What a card is, as far as the store is concerned (the `Task` the gateway types). */
interface Card {
  id: string;
  projectId: string;
  title: string;
  state: string;
  sessionId: string | null;
  machineId: string | null;
  cwd: string | null;
  acceptance: string | null;
  updatedAt: number;
  createdAt: number;
}

/** A card plus the run its `sessionId` points at — `BoardCard` in server/main.ts. */
interface BoardCard extends Card {
  run: CardRun;
}

const STORE_DIR = join(import.meta.dir, '..', '..', '..', 'packages', 'store');
const CACHE = process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache');

/**
 * The store's contract, as the gateway hardcodes it (`CONTRACT_VERSION` in
 * `server/main.ts` — a literal on purpose, because the release ships without
 * `node_modules`). Asserted below so a store that bumps its contract fails
 * *here*, naming both numbers, instead of answering `502 contract_mismatch`
 * to a person later. This is W3's drift guard, at the smallest size that works.
 */
const GATEWAY_CONTRACT = 4;

/**
 * The gateway's own machine: `hc_name === null`, so `isLocalMachine` says the
 * transcript is a local file. The registry row is built here rather than read
 * from the shared test cache, so the transcript branch is a decision of this
 * file, not of whatever another test left in SQLite.
 */
const LOCAL: MachineRow = {
  id: 'local',
  label: 'local',
  target: null,
  session: null,
  enabled: 1,
  host_kind: 'hc',
  hc_name: null,
  watchtower_id: null,
  last_seen: null,
  server_version: null,
  notes: null,
};

/** The run facts a stubbed hc reports, per session id. */
interface Facts {
  session: RunSession;
  terminal: RunTerminal | null;
  /** The pi session JSONL this run's last assistant message would be read from. */
  transcript: string;
}

const FACTS = new Map<string, Facts>();
const T0 = Date.now() - 600_000;

let scratch = '';
let store: ReturnType<typeof Bun.spawn> | null = null;
let base = '';
/** Every PATCH this test sent, so "exactly once" is counted, not described. */
const patches: Array<{ id: string; body: Record<string, unknown>; at: number }> = [];

// ── the store, in its own process ──────────────────────────────────────────

/**
 * A port nothing is listening on. Bound and released rather than guessed: the
 * gap between the release and the store's bind is microseconds on loopback, and
 * the alternative (`port: 0` and parse the log line) would make the test depend
 * on a message. If someone else does win the race, the store exits with
 * EADDRINUSE and `startStore` fails with its stderr, not with a timeout.
 */
function freePort(): number {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

async function startStore(): Promise<{ url: string; proc: ReturnType<typeof Bun.spawn>; log: () => string }> {
  const port = freePort();
  // `bun src/main.ts` rather than `bun run src/main.ts`: the script form costs an
  // extra process layer, and this test is the one that has to boot a service
  // inside the suite's own CPU budget.
  const proc = Bun.spawn([process.execPath, 'src/main.ts'], {
    cwd: STORE_DIR,
    // The store reads `WATCHTOWER_STORE_DB`, and `tests/preload.ts` already sets
    // it into the suite's shared cache — so a child that merely inherited the
    // environment would open a database this file shares with every other test.
    // (Not hypothetical: it is how the first draft of this test passed once and
    // then failed on `name_taken`.) The `toStartWith` assertion in `beforeAll`
    // is the guard that keeps the override honest.
    env: {
      ...process.env,
      WATCHTOWER_STORE_HOST: '127.0.0.1',
      WATCHTOWER_STORE_PORT: String(port),
      WATCHTOWER_STORE_DB: join(scratch, 'watchtower.sqlite'),
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });

  // Drained, never awaited: a child that fills its pipe blocks forever, and the
  // lines are only wanted in a failure message.
  let log = '';
  void (async () => {
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      log += new TextDecoder().decode(chunk);
    }
  })();
  let err = '';
  void (async () => {
    for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) {
      err += new TextDecoder().decode(chunk);
    }
  })();

  const url = `http://127.0.0.1:${port}`;
  // 30 s, not 20: measured failing once at 20 s while the phone was building the
  // SPA in the same minute (the same cold-start sensitivity the store suite's own
  // 5 s default had). A boot timeout should say "this machine is busy", not
  // "the store is broken".
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`the store exited (${proc.exitCode}) before it served:\n${err || log}`);
    }
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1_000) });
      if (res.ok) return { url, proc, log: () => log };
    } catch {
      /* not listening yet */
    }
    await Bun.sleep(50);
  }
  proc.kill('SIGKILL');
  throw new Error(`the store never answered ${url}/health in 30 s:\n${err || log}`);
}

async function storeCall(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json', accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
}

/**
 * The one write this test makes to a card, and the same call `patchCard` in
 * `server/main.ts` makes: PATCH, JSON headers, a body of just the fields being
 * written. Counted, because "exactly once" is the claim under test — setup uses
 * it too (to attach a session), and `patches` is cleared once setup is done.
 */
async function patchAsGateway(id: string, body: Record<string, unknown>): Promise<void> {
  patches.push({ id, body, at: Date.now() });
  const res = await storeCall('PATCH', `/tasks/${id}`, body);
  if (res.status !== 200) throw new Error(`PATCH /tasks/${id} answered ${res.status}: ${JSON.stringify(res.body)}`);
}

// ── the board, read the way boardFor reads it ─────────────────────────────

/**
 * `boardFor` (server/main.ts), minus the hc join.
 *
 * The order is the same, and it matters: read the cards, derive each run, and
 * only for a *settled* run read the transcript — a working agent has not said
 * its last thing yet, so asking for its claim would read a half-written turn.
 */
async function readBoard(projectId?: string): Promise<BoardCard[]> {
  const query = projectId ? `?project=${encodeURIComponent(projectId)}` : '';
  const res = await storeCall('GET', `/tasks${query}`);
  expect(res.status).toBe(200);
  const cards = res.body as Card[];

  // The four fields `assertCards` (server/main.ts) refuses a card without.
  for (const card of cards) {
    for (const field of ['id', 'projectId', 'title', 'state'] as const) {
      expect(typeof card[field]).toBe('string');
    }
  }

  const out: BoardCard[] = [];
  for (const card of cards) {
    const facts = card.sessionId ? FACTS.get(card.sessionId) : undefined;
    // `deriveRun(card, session, terminal)`: the session row, then the terminal
    // `hc ls` reported for it. A card this process has no session for passes
    // nulls, which is how `boardFor` treats a run another instance started.
    let run = deriveRun(card, facts?.session ?? null, facts?.terminal ?? null);
    if (card.sessionId && run.state === 'finished') {
      // `handoffFor` → `transcriptFor` → here.
      const read = await readTranscript(LOCAL, facts?.transcript ?? '', 20);
      expect(read.ok).toBe(true);
      run = { ...run, handoff: read.ok ? handoffOf(read.items) : null };
    }
    out.push({ ...card, run });
  }
  return out;
}

/**
 * `applyHandoffs` (server/main.ts), minus its in-process guards.
 *
 * Every line is that function's: skip anything `handoffMoves` refuses, PATCH
 * `{state:'review'}`, and hold the card's new state so the caller's own read
 * agrees with the write it just made.
 */
async function applyHandoffs(cards: BoardCard[]): Promise<void> {
  for (const card of cards) {
    if (!handoffMoves(card, card.run)) continue;
    await patchAsGateway(card.id, { state: 'review' });
    card.state = 'review';
  }
}

// ── a pi session, as a file ───────────────────────────────────────────────

function entry(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/**
 * Writes a transcript shaped like pi's: one JSON entry per completed message.
 *
 * `final` is the agent's last assistant message, verbatim. The user message
 * before it is the brief as `taskBrief()` composes it — which *contains* the
 * words the sentinel looks for, on its own line, and is therefore the poison a
 * claim reader has to survive.
 */
function writeTranscript(name: string, final: string, cwd = '/home/you/projects/demo'): string {
  const path = join(scratch, 'sessions', `${name}.jsonl`);
  mkdirSync(join(scratch, 'sessions'), { recursive: true });
  writeFileSync(
    path,
    entry({ type: 'session', id: `s_${name}`, cwd, timestamp: T0 }) +
      entry({ type: 'model_change', provider: 'commandcode', modelId: 'deepseek/deepseek-v4-flash', timestamp: T0 + 1 }) +
      entry({
        type: 'message',
        id: `u_${name}`,
        timestamp: T0 + 2,
        message: {
          role: 'user',
          content: [
            {
              type: 'text',
              // The brief, as taskBrief() composes it: it *contains* the words
              // the sentinel looks for, on its own line, which is why a claim
              // has to be the last thing said.
              text: `wire the checkout\n\nEnd your final message with exactly one line of its own: \`HANDOFF: review\` once the done test\npasses and your work is committed.`,
            },
          ],
        },
      }) +
      entry({
        type: 'message',
        id: `a_${name}`,
        timestamp: T0 + 3,
        message: { role: 'assistant', content: [{ type: 'text', text: final }] },
      }),
    'utf8',
  );
  return path;
}

// ── setup ─────────────────────────────────────────────────────────────────

const ids = {
  project: '',
  claim: '',       // doing, settled, last message says HANDOFF: review  → moves
  blocked: '',     // doing, settled, last message says HANDOFF: blocked → does not
  working: '',     // doing, NOT settled, transcript already claims review → does not
  backlog: '',     // backlog, no session
  orphan: '',      // doing, session id this process knows nothing about
};

let claimUpdatedAt = 0;
let blockedUpdatedAt = 0;

/**
 * Sixty seconds, not the default five: this hook starts a process and talks to
 * it. Run alone it is ~400 ms, but `bun test` imports every file into one
 * process and the same hook measured 3.9 s in that company — close enough to
 * the 5 s default that a slow machine would fail on setup and report a hook
 * timeout rather than anything about the board.
 */
const SETUP_TIMEOUT = { timeout: 60_000 };

beforeAll(async () => {
  scratch = mkdtempSync(join(CACHE, 'wt-board-live-'));
  const started = await startStore();
  store = started.proc;
  base = started.url;

  const health = await storeCall('GET', '/health');
  expect(health.status).toBe(200);
  const body = health.body as { ok: boolean; service: string; contract: number };
  expect(body.ok).toBe(true);
  expect(body.contract).toBe(GATEWAY_CONTRACT);

  // The child opens the database it was *told* to open, and says which one on
  // the way up. Asserted rather than assumed: a store that silently used its
  // default path would write this test's cards into a database shared with the
  // rest of the suite (`tests/preload.ts` sets `WATCHTOWER_STORE_DB` for exactly
  // that reason), and the next run would fail on a project that already exists.
  const deadline = Date.now() + 2_000;
  let opened = '';
  while (Date.now() < deadline && !opened) {
    opened = /\(db ([^)]+)\)/.exec(started.log())?.[1] ?? '';
    if (!opened) await Bun.sleep(20);
  }
  expect(opened).toStartWith(scratch);
  // The service name is deliberately not pinned: the store answers *something*
  // here, and the number that has to agree with the gateway is `contract`.
  expect(typeof body.service).toBe('string');

  // A repo-anchored project: the board is what is under test, not placement.
  const project = await storeCall('POST', '/projects', {
    name: 'board-live',
    repo: 'jan5o7o/board-live',
    notes: 'the W5 integration test',
  });
  expect(project.status).toBe(201);
  ids.project = (project.body as { id: string }).id;

  const make = async (title: string, state: string): Promise<string> => {
    const res = await storeCall('POST', '/tasks', {
      projectId: ids.project,
      title,
      brief: 'touch nothing outside the checkout',
      acceptance: 'bun run test',
      state,
    });
    expect(res.status).toBe(201);
    return (res.body as Card).id;
  };

  ids.claim = await make('wire the checkout', 'doing');
  ids.blocked = await make('ask about the token', 'doing');
  ids.working = await make('still editing', 'doing');
  ids.backlog = await make('write the tests', 'backlog');
  ids.orphan = await make('a run from another instance', 'doing');

  // The run each card points at, written the way `startTask` writes it.
  const settled = { state: 'running', kind: 'pi', created_at: T0, error: null } as const;
  const terminal = (patch: Partial<RunTerminal> = {}): RunTerminal => ({
    live: true,
    status: 'done',
    turn: 3,
    statusMs: T0 + 300_000,
    reason: null,
    exitCode: null,
    ...patch,
  });

  FACTS.set('sess-claim', {
    session: { ...settled },
    terminal: terminal(),
    transcript: writeTranscript('claim', 'Replaced the legacy call and committed on the branch.\n\nHANDOFF: review'),
  });
  FACTS.set('sess-blocked', {
    session: { ...settled },
    terminal: terminal({ statusMs: T0 + 400_000 }),
    transcript: writeTranscript(
      'blocked',
      'The brief says to end with HANDOFF: review, but the token is missing.\n\nHANDOFF: blocked',
    ),
  });
  FACTS.set('sess-working', {
    session: { ...settled },
    // Mid-turn: the claim below is real, and must not be acted on yet.
    terminal: terminal({ status: 'working', turn: 5, statusMs: null }),
    transcript: writeTranscript('working', 'half way there\n\nHANDOFF: review'),
  });

  for (const [id, sessionId, machineId] of [
    [ids.claim, 'sess-claim', 'local'],
    [ids.blocked, 'sess-blocked', 'local'],
    [ids.working, 'sess-working', 'local'],
    [ids.orphan, 'sess-absent', 'local'],
  ] as const) {
    await patchAsGateway(id, { sessionId, machineId, cwd: '/home/you/projects/demo' });
  }
  // Those four PATCHes are setup, not the move under test.
  patches.length = 0;

  const before = await readBoard(ids.project);
  claimUpdatedAt = before.find((card) => card.id === ids.claim)!.updatedAt;
  blockedUpdatedAt = before.find((card) => card.id === ids.blocked)!.updatedAt;
}, SETUP_TIMEOUT);

afterAll(async () => {
  // Kill first, then remove: a live store holding a WAL file would leave the
  // directory non-empty on Android's already-awkward filesystem.
  if (store) {
    store.kill('SIGTERM');
    const done = await Promise.race([store.exited, Bun.sleep(2_000).then(() => 'timeout' as const)]);
    if (done === 'timeout') store.kill('SIGKILL');
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}, SETUP_TIMEOUT);

// ── the assertions ────────────────────────────────────────────────────────

describe('a project with cards, read through the store', () => {
  test('the store serves the project and its board', async () => {
    const projects = await storeCall('GET', '/projects');
    expect(projects.status).toBe(200);
    const mine = (projects.body as Array<{ id: string; repo: string | null; anchor: string }>).find(
      (project) => project.id === ids.project,
    );
    expect(mine).toMatchObject({ id: ids.project, repo: 'jan5o7o/board-live', anchor: 'repo' });

    // The project-scoped read boardFor does, exactly as the board UI asks it.
    const res = await storeCall('GET', `/tasks?project=${ids.project}`);
    expect(res.status).toBe(200);
    const cardIds = [ids.claim, ids.blocked, ids.working, ids.backlog, ids.orphan].sort();
    expect((res.body as Card[]).map((card) => card.id).sort()).toEqual(cardIds);

    // The unfiltered read (the sidebar's "needs me" queue) sees them too.
    const all = await readBoard();
    expect(all.length).toBeGreaterThanOrEqual(5);
  });

  test('every card carries a run derived from its own facts', async () => {
    const cards = await readBoard(ids.project);
    const byId = new Map(cards.map((card) => [card.id, card]));

    // Settled: hc said `done`, the session says when it started.
    expect(byId.get(ids.claim)!.run).toMatchObject({
      state: 'finished',
      startedAt: T0,
      settledAt: T0 + 300_000,
      turn: 3,
    });
    // No session at all: not a run, and not a run that ended either.
    expect(byId.get(ids.backlog)!.run.state).toBe('none');
    // A `doing` card whose session this process has no row for: the honest
    // limit — the terminal may well be running, and this board cannot say so.
    expect(byId.get(ids.orphan)!.run).toMatchObject({ state: 'ended', detail: 'the session row is gone' });
    // Mid-turn, with a claim already in the transcript: still working.
    expect(byId.get(ids.working)!.run).toMatchObject({ state: 'working', turn: 5 });

    // The rail's question, from the same function it uses.
    expect(needsPerson(byId.get(ids.claim)!, byId.get(ids.claim)!.run)).toBe(true);
    expect(needsPerson(byId.get(ids.working)!, byId.get(ids.working)!.run)).toBe(false);
  });

  test('the claim is read from the file, and a quoted one is not a claim', async () => {
    const cards = await readBoard(ids.project);
    const byId = new Map(cards.map((card) => [card.id, card]));

    expect(byId.get(ids.claim)!.run.handoff).toBe('review');
    expect(byId.get(ids.blocked)!.run.handoff).toBe('blocked');
    // The real near-miss: an agent says `HANDOFF: review` and then keeps
    // talking. `handoffOf` reads the last five *non-empty* lines of the last
    // assistant message, so a claim buried more than four lines above the end
    // is not a claim — the card keeps its pill and waits for a person's one tap
    // instead. (Four short sign-off lines after the claim still count, which is
    // the forgiving direction: the sentinel is matched, not the shape around it.)
    const late = writeTranscript(
      'late-claim',
      [
        'Handoff looks close:',
        'HANDOFF: review',
        'Not yet — the token check still fails:',
        '1. the env is unset',
        '2. nothing to authenticate with',
        '3. the CI secret is missing',
        '4. the docs say where it lives',
      ].join('\n'),
    );
    const read = await readTranscript(LOCAL, late, 20);
    expect(read.ok).toBe(true);
    expect(handoffOf(read.ok ? read.items : [])).toBe(null);
  });
});

describe('the one automatic move', () => {
  test('a settled run that claims review moves the card, exactly once', async () => {
    // First read: the card is in doing, the run settled, the claim is review.
    const first = await readBoard(ids.project);
    const claim = first.find((card) => card.id === ids.claim)!;
    expect(handoffMoves(claim, claim.run)).toBe(true);

    await applyHandoffs(first);
    expect(claim.state).toBe('review');
    expect(patches).toHaveLength(1);
    expect(patches[0]!.id).toBe(ids.claim);
    // The whole body: a move, not an edit. Anything more would bump fields a
    // person owns on the strength of an agent's sentence.
    expect(patches[0]!.body).toEqual({ state: 'review' });

    // It landed. A store that dropped the write would make every later
    // assertion below pass while nothing happened.
    const stored = await storeCall('GET', `/tasks?project=${ids.project}`);
    const after = (stored.body as Card[]).find((card) => card.id === ids.claim)!;
    expect(after.state).toBe('review');
    expect(after.updatedAt).toBeGreaterThan(claimUpdatedAt);

    // Two more reads, spaced so a second PATCH could not hide in the same
    // millisecond as the first: the card is still in review, the *claim is
    // still in the transcript*, and nothing moves. That is the property —
    // the state the rule reads is what the write changed, so the rule cannot
    // fire twice, and the board cannot oscillate.
    let previous = after.updatedAt;
    for (let pass = 0; pass < 2; pass += 1) {
      await Bun.sleep(25);
      const again = await readBoard(ids.project);
      const card = again.find((row) => row.id === ids.claim)!;
      expect(card.state).toBe('review');
      expect(card.run.state).toBe('finished');
      expect(card.run.handoff).toBe('review');
      expect(handoffMoves(card, card.run)).toBe(false);
      await applyHandoffs(again);
      expect(card.state).toBe('review');
      expect(patches).toHaveLength(1); // still the one PATCH from the first read
      const fresh = (await storeCall('GET', `/tasks?project=${ids.project}`)).body as Card[];
      const row = fresh.find((entry) => entry.id === ids.claim)!;
      expect(row.updatedAt).toBe(previous);
      previous = row.updatedAt;
    }

    // And a settled card in review is no longer waiting on a person.
    const final = (await readBoard(ids.project)).find((row) => row.id === ids.claim)!;
    expect(needsPerson(final, final.run)).toBe(false);
  });

  test('a blocked claim, and a run that has not settled, move nothing', async () => {
    const cards = await readBoard(ids.project);
    const blocked = cards.find((card) => card.id === ids.blocked)!;
    const working = cards.find((card) => card.id === ids.working)!;

    expect(blocked.run.handoff).toBe('blocked');
    expect(handoffMoves(blocked, blocked.run)).toBe(false);
    expect(working.run.state).toBe('working');
    expect(handoffMoves(working, working.run)).toBe(false);

    await applyHandoffs(cards);
    expect(patches).toHaveLength(1); // still only the review claim's move

    const stored = (await storeCall('GET', `/tasks?project=${ids.project}`)).body as Card[];
    const blockedRow = stored.find((card) => card.id === ids.blocked)!;
    expect(blockedRow.state).toBe('doing');
    expect(blockedRow.updatedAt).toBe(blockedUpdatedAt);
    expect(stored.find((card) => card.id === ids.working)!.state).toBe('doing');

    // A blocked run is waiting for an answer, and the board says so rather
    // than by moving the card: it is still a person's to open.
    expect(needsPerson(blocked, blocked.run)).toBe(true);
  });
});

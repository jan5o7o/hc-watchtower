/**
 * The gateway, booted for real, answering the three routes a shell load cannot
 * survive without: `/api/health`, `/api/machines/live`, `/api/projects`.
 *
 * Every other test in this repo imports a piece or dials a service the way the
 * gateway dials it. None of them starts the thing an operator actually installs.
 * That gap is where a boot-time change hides: a crash before the listener binds,
 * a route that 500s on an empty cache, a store base URL read once at boot instead
 * of per request. This is the cheapest test that fails when the process cannot
 * come up.
 *
 * ── what is REAL ───────────────────────────────────────────────────────────
 *   · the gateway itself — `bun server/main.ts`, exactly what `install.sh`
 *     writes into the unit file — on 127.0.0.1, on a port the kernel picked.
 *   · a store process — `bun src/main.ts` in `packages/store` — on its own
 *     kernel-picked port with its own SQLite file. The gateway never reads that
 *     database: it asks over HTTP, which is what `/api/projects` is proxying.
 *   · the HTTP surface: nothing is imported from `server/main.ts`, because it
 *     binds at module scope and has no exports. The assertions are fetches.
 *
 * ── what is STUBBED, and why ───────────────────────────────────────────────
 *   · `hc`. `tests/preload.ts` points `WATCHTOWER_DATA` at a scratch directory,
 *     but nothing guards `HC_BIN`, whose default is `$HOME/.local/bin/hc` — on
 *     the operator's own machine that file exists and is the live herdr-core.
 *     A stub found on `PATH` would not be used, and the test would drive a real
 *     core with a real fleet behind it. So `HC_BIN` is set to the stub by path,
 *     and the stub answers only the three calls these routes make
 *     (`server status --json`, `machine ls --json`, `ls --json`). The `hc`
 *     version it reports is `0.0.0-smoke`, asserted below: that string cannot
 *     come from anywhere but the stub, so "the stubbed core was the one used"
 *     is a test, not a comment.
 *   · `pi`. `/api/health` probes it, and the answer is *data* on the route
 *     (`pi.ok: false` still answers 200), so the host's own `pi` may answer.
 *
 * What would make this test lie: a gateway that answers `[]` to any unknown
 * request would satisfy "three 200s" and prove nothing. So `/api/projects` is
 * checked against a project seeded straight into the store — the array has to
 * contain it, which only a real pass-through can produce.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dir, '..');
const STORE_DIR = join(APP_DIR, '..', '..', 'packages', 'store');

/** Repo convention: scratch space under `$HOME`, never `/tmp` (not writable on the phone). */
const CACHE = process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache');

/** The version only the stub can report — see the header. */
const STUB_VERSION = '0.0.0-smoke';

/**
 * A port nothing is listening on, as of now.
 *
 * The obvious alternative — a literal like 42970 — either fails with
 * `EADDRINUSE` on a busy machine or, worse, is already someone's gateway and the
 * test passes by talking to it. The four ports this repo uses (5270 gateway,
 * 5271 vite, 5281 store, 5350 site) are all excluded by construction: the kernel
 * hands out an ephemeral one and we stop listening before handing it over.
 */
function freePort(): number {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

interface Child {
  proc: ReturnType<typeof Bun.spawn>;
  /** Everything it wrote, for a failure message that says why it is not up. */
  output: () => string;
}

/**
 * Spawn a process and wait until its `/health` answers.
 *
 * Both streams are drained and never awaited: a child that fills its pipe blocks
 * forever, and the lines are only wanted when something fails. A child that
 * exits first fails immediately with its own stderr, instead of the boot timeout
 * blaming the machine.
 */
async function boot(
  name: string,
  argv: string[],
  cwd: string,
  env: Record<string, string | undefined>,
  url: string,
): Promise<Child> {
  const proc = Bun.spawn(argv, {
    cwd,
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });

  let output = '';
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) output += new TextDecoder().decode(chunk);
  };
  void drain(proc.stdout as ReadableStream<Uint8Array>);
  void drain(proc.stderr as ReadableStream<Uint8Array>);

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`the ${name} exited (${proc.exitCode}) before it served ${url}:\n${output}`);
    }
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1_000) });
      if (res.ok) return { proc, output: () => output };
    } catch {
      /* not listening yet */
    }
    await Bun.sleep(50);
  }
  proc.kill('SIGKILL');
  throw new Error(`the ${name} never answered ${url}/health in 30 s:\n${output}`);
}

/** A shell `hc` that knows the three calls these routes make, and nothing else. */
const STUB_HC = `#!/bin/sh
# A stand-in for herdr-core. Nothing here touches a terminal, a machine or a
# socket; the only thing it has to be is *not* the real hc on this host.
case "$1 $2" in
  "server status")
    printf '%s\\n' '{"version":"${STUB_VERSION}","pid":1,"live":0,"finished":0}'
    exit 0
    ;;
  "machine ls")
    printf '%s\\n' '{"machines":[]}'
    exit 0
    ;;
  "ls --json")
    printf '%s\\n' '{"terminals":[],"machines":[],"hidden_finished":0}'
    exit 0
    ;;
esac
# Everything else is a failure the gateway is expected to turn into data, not an
# exception — events --json lands here, and the fleet stream backs off.
echo "{\\"error\\":{\\"kind\\":\\"unsupported\\",\\"message\\":\\"stub hc: $*\\"}}" >&2
exit 1
`;

describe('the gateway, booted', () => {
  let scratch = '';
  let gateway: Child | null = null;
  let store: Child | null = null;
  let base = '';
  let storeUrl = '';
  let spawnedStorePort = 0;
  let seeded: string | null = null;

  beforeAll(async () => {
    scratch = mkdtempSync(join(CACHE, 'watchtower-smoke-'));
    const bin = join(scratch, 'bin');
    mkdirSync(bin, { recursive: true });

    const stub = join(bin, 'hc');
    writeFileSync(stub, STUB_HC, { mode: 0o755 });
    chmodSync(stub, 0o755);

    // The store first: `/api/projects` reads through it, and a gateway booted
    // against a dead store would answer 502 for a reason this test is not about.
    const storePort = freePort();
    spawnedStorePort = storePort;
    storeUrl = `http://127.0.0.1:${storePort}`;
    store = await boot(
      'store',
      [process.execPath, 'src/main.ts'],
      STORE_DIR,
      {
        ...process.env,
        WATCHTOWER_STORE_HOST: '127.0.0.1',
        WATCHTOWER_STORE_PORT: String(storePort),
        WATCHTOWER_STORE_DB: join(scratch, 'store.sqlite'),
        WATCHTOWER_STORE_TOKEN: '',
      },
      storeUrl,
    );

    // One project, written the way the store's own API is written. `/api/projects`
    // has to forward it; a route that invented its own answer would not.
    const created = await fetch(`${storeUrl}/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ name: 'smoke', repo: 'example/smoke', notes: 'the boot test' }),
      signal: AbortSignal.timeout(5_000),
    });
    expect(created.status).toBe(201);
    seeded = ((await created.json()) as { id: string }).id;

    const gwPort = freePort();
    base = `http://127.0.0.1:${gwPort}`;

    // A token in the parent environment would gate every `/api` call and turn
    // these 200s into 401s for a reason that has nothing to do with boot.
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.BASIC_AUTH_USER;
    delete env.BASIC_AUTH_PASS;
    delete env.WATCHTOWER_STORE_TOKEN;

    gateway = await boot(
      'gateway',
      [process.execPath, 'server/main.ts'],
      APP_DIR,
      {
        ...env,
        HOST: '127.0.0.1',
        PORT: String(gwPort),
        WATCHTOWER_DATA: join(scratch, 'data'),
        WATCHTOWER_STORE: 'standalone',
        WATCHTOWER_STORE_URL: storeUrl,
        HC_BIN: stub,
        // The board's minute tick is machinery this test does not need, and it
        // would keep the process busy after the assertions are done.
        BOARD_TICK_MS: '0',
      },
      base,
    );
  });

  afterAll(async () => {
    for (const child of [gateway, store]) {
      if (!child) continue;
      if (child.proc.exitCode === null) child.proc.kill('SIGKILL');
      await child.proc.exited.catch(() => -1);
    }
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  test('/api/health says which service this is, and reads the hc it was given', async () => {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5_000) });
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      ok: boolean;
      service: string;
      hc: { ok: boolean; version?: string };
    };
    expect(body.ok).toBe(true);
    expect(body.service).toBe('hc-watchtower');

    // Which board, and which build. `version` cannot tell two instances of the same
    // release apart, so these two fields are what an operator actually reads.
    expect(body.store.mode).toBe('standalone');
    expect(body.store.port).toBe(spawnedStorePort);
    // A checkout has no `.release-id`, so there is no build to name.
    expect(body.build).toBeNull();
    // The cache path is a deployment detail: it rides only on a direct request.
    expect(body.db.path).toBeString();

    // The guard the header promises: this string exists only in the stub, so a
    // green run here cannot be a run against the operator's real core.
    expect(body.hc.ok).toBe(true);
    expect(body.hc.version).toBe(STUB_VERSION);
  });

  test('a request that came through a proxy learns no paths', async () => {
    const res = await fetch(`${base}/api/health`, {
      headers: { 'x-forwarded-for': '203.0.113.9' },
      signal: AbortSignal.timeout(5_000),
    });
    const body = (await res.json()) as { db: { path: string | null } };
    expect(body.db.path).toBeNull();
  });

  test('/api/machines/live answers with a list, not an error, on an empty fleet', async () => {
    const res = await fetch(`${base}/api/machines/live`, { signal: AbortSignal.timeout(10_000) });
    expect(res.status).toBe(200);

    const body = (await res.json()) as { machines: unknown[] };
    expect(Array.isArray(body.machines)).toBe(true);
  });

  test('/api/projects forwards the store it was pointed at', async () => {
    const res = await fetch(`${base}/api/projects`, { signal: AbortSignal.timeout(10_000) });
    expect(res.status).toBe(200);

    const body = (await res.json()) as { id: string }[];
    expect(Array.isArray(body)).toBe(true);
    // The project written straight into the store in `beforeAll`. An empty array
    // here would mean the gateway answered for itself.
    expect(body.map((project) => project.id)).toContain(seeded as string);
  });
});

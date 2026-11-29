// The gateway with the board inside it: one process, no store on a port.
//
// `gatewaySmoke` covers the two-process shape (a real store on a loopback port and
// a gateway dialling it). This covers the shape the repo now ships by default: the
// gateway loads the store's handler and calls it, so the board costs no port and no
// second process. The assertions are the same three routes, deliberately — the
// point is that a route cannot tell which shape it is in.
//
// `hc` is stubbed by path (`HC_BIN`), never by `PATH`: the default is
// `$HOME/.local/bin/hc`, which on any machine with a working install is the live
// herdr-core.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dir, '..');
const CACHE = process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache');

const STUB_HC = `#!/bin/sh
case "$1 $2" in
  "server status") printf '%s\\n' '{"version":"0.0.0-embedded","pid":1,"live":0,"finished":0}'; exit 0 ;;
  "machine ls") printf '%s\\n' '{"machines":[]}'; exit 0 ;;
  "ls --json") printf '{"terminals":[],"machines":[],"hidden_finished":0}\\n'; exit 0 ;;
esac
exit 1
`;

function freePort(): number {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

describe('the board inside the gateway', () => {
  let scratch = '';
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  let base = '';
  let output = '';

  beforeAll(async () => {
    scratch = mkdtempSync(join(CACHE, 'watchtower-embedded-'));
    const stub = join(scratch, 'hc');
    writeFileSync(stub, STUB_HC, { mode: 0o755 });
    chmodSync(stub, 0o755);

    const port = freePort();
    base = `http://127.0.0.1:${port}`;
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.BASIC_AUTH_USER;
    delete env.BASIC_AUTH_PASS;
    // The one line that decides the shape under test. Everything else is the
    // same environment the two-process smoke test uses.
    env.WATCHTOWER_STORE = 'embedded';
    delete env.WATCHTOWER_STORE_URL;
    // `preload.ts` points WATCHTOWER_STORE_DB at the suite's shared cache, and an
    // inherited path wins over `$WATCHTOWER_DATA/store.sqlite`: the child would open
    // another test's database and migrate it under them. Cleared here so this test
    // owns the file it asserts on.
    delete env.WATCHTOWER_STORE_DB;

    proc = Bun.spawn(['bun', 'server/main.ts'], {
      cwd: APP_DIR,
      env: {
        ...env,
        HC_BIN: stub,
        HOST: '127.0.0.1',
        PORT: String(port),
        WATCHTOWER_DATA: join(scratch, 'data'),
        BOARD_TICK_MS: '0',
      } as Record<string, string>,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const drain = async (stream: ReadableStream<Uint8Array>) => {
      for await (const chunk of stream) output += new TextDecoder().decode(chunk);
    };
    void drain(proc.stdout as ReadableStream<Uint8Array>);
    void drain(proc.stderr as ReadableStream<Uint8Array>);

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) throw new Error(`the gateway exited (${proc.exitCode}):\n${output}`);
      try {
        const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1_000) });
        if (res.ok) return;
      } catch {
        /* not listening yet */
      }
      await Bun.sleep(50);
    }
    throw new Error(`the gateway never answered in 30 s:\n${output}`);
  });

  afterAll(async () => {
    if (proc && proc.exitCode === null) proc.kill('SIGKILL');
    await proc?.exited.catch(() => -1);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });



  test('health says the board is embedded, with no port to name', async () => {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5_000) });
    const body = (await res.json()) as { store: { mode: string; port: number | null } };
    expect(body.store).toEqual({ mode: 'embedded', port: null });
  });

  test('nothing is listening on the store port', async () => {
    // The shape's whole claim. If 5281 answered, the gateway would be a client of
    // a second process and this test would be `gatewaySmoke` in disguise.
    const answered = await fetch('http://127.0.0.1:5281/health', { signal: AbortSignal.timeout(400) })
      .then((res) => res.ok)
      .catch(() => false);
    expect(answered).toBe(false);
  });

  test('the three routes answer 200 with no store process behind them', async () => {
    for (const path of ['/api/health', '/api/machines/live', '/api/projects']) {
      const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(10_000) });
      expect({ path, status: res.status }).toEqual({ path, status: 200 });
    }
  });

  test('a write lands, and comes back through the same handler', async () => {
    const created = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ name: 'embedded', repo: 'example/embedded' }),
      signal: AbortSignal.timeout(10_000),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const list = await fetch(`${base}/api/projects`, { signal: AbortSignal.timeout(10_000) });
    const projects = (await list.json()) as { id: string }[];
    expect(projects.map((p) => p.id)).toContain(id);

    // One directory per instance, and the board is in it. Asserted *after* a write,
    // because SQLite in WAL mode materialises the file on the first one: checked
    // before it, the directory held only the gateway's cache and the test was a
    // race against the filesystem — green locally, red on CI.
    const files = readdirSync(join(scratch, 'data'));
    expect(files).toContain('store.sqlite');
    expect(files).toContain('watchtower.sqlite');
  });
});

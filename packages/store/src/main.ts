// The only place in this repo that touches the process: env, the listener, the
// data directory. Everything below it is a pure function, which is what makes
// `bun test` run without a port (docs/http-api.md — "Shape of the code").
//
// Loopback only. The watchtower gateway on the same host proxies to this port; the browser
// never reaches it, which is why there is no auth here (DESIGN.md open question
// 5: that is a tailnet boundary, not a security model).

import { createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Registry } from "./registry";
import { createApi } from "./server";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 5281;
export const DEFAULT_DB = "./data/watchtower.sqlite";

/**
 * How often the archive sweep runs. A minute is about the resolution a person
 * has for "it should have gone by now" and costs one indexed UPDATE per tick;
 * the sweep itself is idempotent, so a missed tick is not a missed card.
 */
export const TASK_ARCHIVE_SWEEP_MS = 60_000;

export function startServer() {
  const hostname = readHost();
  const port = readPort();
  const dbPath = readDbPath();
  const token = readToken();

  // The store has no user model: on loopback it is trusted because nothing but
  // this host can reach it. Anywhere else it needs a shared secret, because the
  // thing behind this port is every project, every card, and each card's
  // `sessionId` — a lever on a live agent.
  if (!isLoopbackHost(hostname) && !token) {
    console.error(
      `@watchtower/store: refusing to bind ${hostname} without a token — this port has no authentication ` +
        'and holds the whole board.\n' +
        '  set WATCHTOWER_STORE_TOKEN (and the same value on the gateway), or bind 127.0.0.1.',
    );
    process.exit(1);
  }

  ensureDataDir(dbPath);

  // One writer for the life of the process (DESIGN.md D4). Opening the file is
  // also the check that the host can serve: a registry that cannot migrate is
  // a startup failure, not a 500 on the first request.
  const registry = new Registry({ path: dbPath });

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({ hostname, port, fetch: createApi(registry, { token }) });
  } catch (error) {
    // Do not leave a half-open database behind when the port is taken.
    registry.close();
    throw error;
  }

  // Logged once, on the way up: the URL is what an operator pastes into a
  // proxy config, and the db path is what they check when data looks wrong.
  console.log(
    `@watchtower/store listening on ${server.url.href} (db ${dbPath})` +
      (token ? ' — token required' : ' — loopback only, no token'),
  );

  // The one clock in this process: a card that has been `done` for a day leaves
  // the board by itself. It lives here, not in a gateway, because the store is
  // the single writer and a gateway restart (or a closed browser) must not be
  // what decides whether the sweep runs. One boot sweep covers whatever happened
  // while the service was down — the cutoff is a timestamp, not a tick count, so
  // a late sweep archives exactly the cards an on-time one would have.
  const sweep = () => {
    try {
      const archived = registry.archiveStaleTasks();
      if (archived > 0) {
        console.log(`archived ${archived} done card${archived === 1 ? "" : "s"} older than a day`);
      }
    } catch (error) {
      // A failed sweep is a log line, never a crashed service: the board keeps
      // serving and the next tick tries again.
      const message = error instanceof Error ? error.message : String(error);
      console.error(`task archive sweep failed: ${message}`);
    }
  };
  sweep();
  const timer = setInterval(sweep, TASK_ARCHIVE_SWEEP_MS);
  // Do not let the timer be the reason this process stays alive.
  (timer as unknown as { unref?: () => void }).unref?.();

  return { server, registry };
}

export function main(): void {
  try {
    startServer();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`@watchtower/store failed to start: ${message}`);
    // Set the code instead of exiting: no listener means the event loop drains
    // on its own, and a caller that imported main() still sees a return.
    process.exitCode = 1;
  }
}

/** Is this host one only this machine can reach? Mirrors the gateway's rule. */
export function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return value === "127.0.0.1" || value === "::1" || value === "localhost" || value === "0:0:0:0:0:0:0:1";
}

/** The shared secret, when this store is not on the gateway's host. */
function readToken(): string | null {
  return process.env.WATCHTOWER_STORE_TOKEN?.trim() || null;
}

/**
 * Constant-time comparison for the bearer token.
 *
 * Hash both sides first: `timingSafeEqual` throws on different lengths, and a
 * length comparison that leaks is the one thing this function exists to avoid.
 */
export function tokenMatches(presented: string | null, expected: string | null): boolean {
  if (!expected) return true;          // no token configured: loopback model
  if (presented === null) return false;
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function readHost(): string {
  const raw = process.env.WATCHTOWER_STORE_HOST?.trim();
  return raw ? raw : DEFAULT_HOST;
}

function readPort(): number {
  const raw = process.env.WATCHTOWER_STORE_PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`WATCHTOWER_STORE_PORT must be an integer from 0 to 65535, got "${raw}"`);
  }
  return port;
}

function readDbPath(): string {
  const raw = process.env.WATCHTOWER_STORE_DB?.trim();
  if (raw) return raw;
  // The variable was named WATCHTOWER_LENS_DB before the module was renamed. Reading
  // it here is what keeps an existing install on its own database instead of starting
  // with an empty board; it warns so the env file can be fixed once.
  const old = process.env.WATCHTOWER_LENS_DB?.trim();
  if (old) {
    console.warn('  db      WATCHTOWER_LENS_DB is the old name for WATCHTOWER_STORE_DB — rename it in the env file');
    return old;
  }
  return DEFAULT_DB;
}

/**
 * SQLite creates the file, not the directory (D1: truth survives a device
 * dying, so it lives in a file we own on one host). `:memory:` and file: URIs
 * have nothing to create.
 */
function ensureDataDir(dbPath: string): void {
  if (dbPath === ":memory:" || dbPath.startsWith("file:")) return;
  mkdirSync(dirname(resolve(dbPath)), { recursive: true });
}

// Guarded so tests can import main.ts for its helpers without binding a port.
if (import.meta.main) main();

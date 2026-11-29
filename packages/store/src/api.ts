// The store, in the caller's own process.
//
// `startServer` binds a port and keeps a table of environment variables to do it;
// this exports the same store without a listener, so a gateway can hold the board
// in its own process: `createStore({ dbPath })` returns the `fetch` handler the
// store serves and nothing else. The handler is the same object the standalone
// server passes to `Bun.serve` (`createApi`), so the two shapes cannot drift: there
// is one implementation of every route.
//
// What deliberately stays out of here is the bind policy. `startServer` refuses a
// non-loopback host without a token because a port is reachable; a function call
// is not, so there is no host to guard and no token to demand. The gateway keeps
// its own rule about who may reach *its* port.
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Registry } from "./registry";
import { createApi } from "./server";

export interface StoreOptions {
  /** Path to the SQLite file. `:memory:` for tests. */
  dbPath: string;
  /** The store's shared secret, when a gateway still talks to one over a port. */
  token?: string | null;
}

export interface Store {
  /** Answer one store request, exactly as the standalone server would. */
  handler: (req: Request) => Promise<Response>;
  /** Release the database handle. Idempotent. */
  close: () => void;
  dbPath: string;
}

/** SQLite creates the file, not the directory (D1: the truth lives in a file we own). */
function ensureDataDir(dbPath: string): void {
  if (dbPath === ":memory:" || dbPath.startsWith("file:")) return;
  mkdirSync(dirname(resolve(dbPath)), { recursive: true });
}

export function createStore(options: StoreOptions): Store {
  ensureDataDir(options.dbPath);
  // One writer for the life of the process (DESIGN.md D4). Opening the file is also
  // the check that this host can serve: a registry that cannot migrate is a startup
  // failure, not a 500 on the first request.
  const registry = new Registry({ path: options.dbPath });
  return {
    handler: createApi(registry, { token: options.token ?? null }),
    close: () => registry.close(),
    dbPath: options.dbPath,
  };
}

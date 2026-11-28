/**
 * Point every test run at its own cache, before anything opens the real one.
 *
 * `WATCHTOWER_DATA` defaults to `~/.local/share/watchtower`, which on the host
 * that runs a live instance is **that instance's** directory. So
 * `bun run test:files` — which
 * imports `server/files.ts` → `server/db.ts` — used to open the live cache and
 * run its migrations on it. That really happened: a test run dropped the
 * multiplexer-era tables and columns from prod's database, and the older prod
 * build then answered 500 (`no such column: protocol`) until they were put back.
 *
 * Loaded by every test script (`bun --preload` / `bun test --preload`), so the
 * environment is set before the first import is evaluated. `$HOME/.cache` and
 * not `/tmp`: `/tmp` is not writable on the phone.
 */
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const scratch = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'watchtower-tests');
mkdirSync(scratch, { recursive: true, mode: 0o700 });

process.env.WATCHTOWER_DATA = scratch;

// The board database is the *lens's*, and its default is a real one
// (`apps/watchtower-lens/data/watchtower.sqlite` on the host that runs it, or
// whatever `WATCHTOWER_LENS_DB` names). Anything under `server/board.ts` that a
// test exercises can reach it, so it is pointed inside the scratch dir as well.
// A test that wrote the real board database is the same class of accident as the
// dropped prod tables above, just quieter.
process.env.WATCHTOWER_LENS_DB = join(scratch, 'watchtower.sqlite');

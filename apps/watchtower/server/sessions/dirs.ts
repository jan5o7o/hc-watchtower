// Directory listing for the new-session form.
//
// The form asks for a working directory on a possibly-remote machine, so this
// answers "what folders are under this partial path" for a typeahead.
//
// Two rules matter more than the listing itself:
//   1. **The typed path never reaches a shell.** The remote side is a python
//      one-liner with the path arriving as an argv entry, and `~` is expanded by
//      python rather than by a shell — a path is data, never a command.
//   2. **A missing or unreadable directory is an empty suggestion list**, not an
//      error: mid-typing, most partial paths do not exist yet.
import { readdir } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { homedir } from 'node:os';
import { isLocalMachine, type MachineRow } from '../db';

/** `~/…` for anything under home, the absolute path otherwise. */
export function shorten(path: string, home: string): string {
  if (!home) return path;
  if (path === home) return '~';
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

export interface DirSuggestion {
  /** Full path, with `~` preserved so it stays portable across machines. */
  path: string;
  name: string;
}

const LIMIT = 40;

/** Splits `~/pro` into the directory to list and the prefix to filter by. */
function splitPath(input: string): { dir: string; prefix: string } {
  const value = input.trim().length === 0 ? '~' : input.trim();
  if (value.endsWith('/')) return { dir: value.replace(/\/+$/, '') || '/', prefix: '' };
  const dir = dirname(value);
  const prefix = basename(value);
  // `dirname('~')` is '.', which would list the gateway's cwd by accident.
  if (value === '~' || value === '~/') return { dir: '~', prefix: '' };
  return { dir: dir === '.' ? '~' : dir, prefix };
}

function homeFor(machine: MachineRow): string {
  return isLocalMachine(machine) ? homedir() : '/home';
}

export async function listDirectories(machine: MachineRow, input: string): Promise<DirSuggestion[]> {
  const { dir, prefix } = splitPath(input);

  if (isLocalMachine(machine)) {
    const expanded = dir.startsWith('~')
      ? join(homedir(), dir.slice(1).replace(/^\/+/, ''))
      : dir;
    try {
      const entries = await readdir(expanded, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name.startsWith(prefix))
        .slice(0, LIMIT)
        .map((entry) => ({
          name: entry.name,
          path: `${dir === '/' ? '' : dir}/${entry.name}`.replace(/\/{2,}/g, '/'),
        }));
    } catch {
      return [];
    }
  }

  if (!machine.target) return [];
  // Single-quoted so the remote shell cannot interpret anything in the path; the
  // script itself is double-quoted, so it must not contain a double quote.
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  const script = [
    'import os, sys, json',
    'base = os.path.expanduser(sys.argv[1])',
    'prefix = sys.argv[2]',
    'out = []',
    'try:',
    '    for name in sorted(os.listdir(base)):',
    '        full = os.path.join(base, name)',
    '        if os.path.isdir(full) and not name.startswith(".") and name.startswith(prefix):',
    '            out.append(name)',
    'except Exception:',
    '    pass',
    'print(json.dumps(out[:40]))',
  ].join('\n');

  try {
    const proc = Bun.spawn(
      ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', machine.target, `python3 -c ${quote(script)} ${quote(dir)} ${quote(prefix)}`],
      { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
    );
    const text = await new Response(proc.stdout).text();
    if ((await proc.exited) !== 0) return [];
    const names = JSON.parse(text.trim() || '[]') as string[];
    return names.map((name) => ({
      name,
      path: `${dir === '/' ? '' : dir}/${name}`.replace(/\/{2,}/g, '/'),
    }));
  } catch {
    return [];
  }
}

/** Only used to keep the home-path helper honest in tests and status output. */
export interface DirCheck {
  ok: boolean;
  /** Absolute path on that machine — what actually gets submitted. */
  resolved?: string;
  /**
   * The same path with the machine's home replaced by `~`, for display.
   *
   * Termux is why this exists: home there is `/data/data/com.termux/files/home`,
   * so a resolved path is 40+ characters of Android plumbing. On a Linux box or a
   * Mac the absolute path is already readable; on the phone it is not.
   */
  display?: string;
  /** The home directory this was shortened against. */
  home?: string;
  exists?: boolean;
  isDir?: boolean;
  created?: boolean;
  error?: string;
}

/**
 * Resolves a working directory on the machine that will run the session, and
 * optionally creates it.
 *
 * The point is the **absolute path**: the form accepts `~` and half-typed paths,
 * and passing those straight to `workspace create` leaves the resolution rules up
 * to someone else. Resolving here means what the user saw is what the session
 * gets, and it fails loudly when the folder is missing rather than starting pi in
 * some other directory.
 *
 * `create` is the checkbox: with it off, a missing folder is an error; with it on,
 * the folder is made first.
 */
export async function resolveDirectory(
  machine: MachineRow,
  input: string,
  create: boolean,
): Promise<DirCheck> {
  const want = input.trim() === '' ? '~' : input.trim();
  const flag = create ? '1' : '0';

  if (isLocalMachine(machine)) {
    const { resolve } = await import('node:path');
    const { stat, mkdir } = await import('node:fs/promises');
    const home = homedir();
    const expanded = want.startsWith('~') ? join(home, want.slice(1).replace(/^\/+/, '')) : want;
    const resolved = resolve(expanded);
    const display = shorten(resolved, home);
    try {
      const info = await stat(resolved);
      return { ok: true, resolved, display, home, exists: true, isDir: info.isDirectory() };
    } catch {
      if (!create) return { ok: true, resolved, display, home, exists: false, isDir: false };
      try {
        await mkdir(resolved, { recursive: true });
        return { ok: true, resolved, display, home, exists: true, isDir: true, created: true };
      } catch (err) {
        return { ok: false, resolved, display, home, error: err instanceof Error ? err.message : String(err) };
      }
    }
  }

  if (!machine.target) return { ok: false, error: 'machine has no ssh target' };
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  const script = [
    'import os, sys, json',
    'home = os.path.expanduser("~")',
    'p = os.path.abspath(os.path.expanduser(sys.argv[1]))',
    'display = "~" + p[len(home):] if p == home or p.startswith(home + os.sep) else p',
    'create = sys.argv[2] == "1"',
    'out = {"ok": True, "resolved": p, "display": display, "home": home, "exists": os.path.exists(p), "isDir": os.path.isdir(p), "created": False}',
    'if out["exists"] and not out["isDir"]:',
    '    out.update({"ok": False, "error": "that path exists but is a file, not a folder"})',
    'elif not out["exists"] and create:',
    '    try:',
    '        os.makedirs(p, exist_ok=True)',
    '        out.update({"exists": True, "isDir": True, "created": True})',
    '    except Exception as exc:',
    '        out.update({"ok": False, "error": str(exc)})',
    'print(json.dumps(out))',
  ].join('\n');

  try {
    const proc = Bun.spawn(
      ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', machine.target, `python3 -c ${quote(script)} ${quote(want)} ${quote(flag)}`],
      { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
    );
    const text = await new Response(proc.stdout).text();
    if ((await proc.exited) !== 0) return { ok: false, error: 'could not reach that machine' };
    return JSON.parse(text.trim()) as DirCheck;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

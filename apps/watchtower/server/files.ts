// Read-only file browsing for one session's workspace.
//
// Three things are load-bearing here:
//
//   1. **The workspace root is the security boundary.** The gateway sits behind
//      one shared password, so a file API must not become an arbitrary reader for
//      whatever machine a session runs on. The requested path *and* the root are
//      resolved with realpath and anything that does not land at or under the
//      root is refused before a byte is read. Resolving — not prefix-matching the
//      typed string — is what stops a symlink inside the tree from escaping it.
//   2. **A path never reaches a shell.** Local machines use `node:fs`; remotes are
//      a `python3 -c` one-liner with every path arriving as an argv entry. This is
//      the same shape as `server/sessions/dirs.ts`.
//   3. **Listing never reads file contents.** A tree row needs a name, a size and
//      a kind, all of which a stat provides; reading every file while listing
//      would be one expensive round trip per entry on a forwarded machine.
//
// `kind` is extension-derived and only ever picks an icon in the tree. Whether a
// file is *safe to render* is decided on read, from its actual bytes.
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import { listMachines, type MachineRow, isLocalMachine } from './db';
import { getTerminal } from './fleet/hc';
import { listSessions } from './sessions/lifecycle';

/** Icon/viewer class for a tree row. `dir` is the only one that is not a file. */
export type FileKind =
  | 'dir'
  | 'markdown'
  | 'image'
  | 'code'
  | 'json'
  | 'text'
  | 'binary-candidate'
  | 'other';

export interface FileEntry {
  name: string;
  /** Absolute path on the machine that runs the session. */
  path: string;
  isDir: boolean;
  /** Bytes; 0 for a directory. */
  size: number;
  /** epoch ms */
  mtime: number;
  kind: FileKind;
}

export interface TreeResult {
  root?: string;
  path?: string;
  entries?: FileEntry[];
  error?: string;
}

/** What a read produced. `too-large` still carries `bytes`. */
export type ReadKind = 'text' | 'markdown' | 'image' | 'binary' | 'too-large';

export interface ReadResult {
  kind?: ReadKind;
  text?: string;
  dataUrl?: string;
  /** Short highlighter hint, e.g. `ts`, `py`, `json`. */
  language?: string;
  bytes?: number;
  error?: string;
}

/** Text is capped here; above it the viewer says so instead of transferring it. */
export const TEXT_CAP = 256 * 1024;
/** Images are capped here; base64 over ssh is not free, so large ones are refused. */
export const IMAGE_CAP = 4 * 1024 * 1024;

const EXT_KIND: Record<string, FileKind> = {
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  svg: 'image', bmp: 'image', ico: 'image', avif: 'image', tif: 'image', tiff: 'image',
  json: 'json', jsonc: 'json', json5: 'json',
  ts: 'code', tsx: 'code', mts: 'code', cts: 'code',
  js: 'code', jsx: 'code', mjs: 'code', cjs: 'code',
  py: 'code', rb: 'code', go: 'code', rs: 'code', java: 'code',
  c: 'code', h: 'code', cpp: 'code', cc: 'code', cxx: 'code', hpp: 'code',
  cs: 'code', php: 'code', swift: 'code', kt: 'code', kts: 'code',
  sh: 'code', bash: 'code', zsh: 'code', fish: 'code',
  yml: 'code', yaml: 'code', toml: 'code', ini: 'code', conf: 'code',
  sql: 'code', css: 'code', scss: 'code', less: 'code',
  html: 'code', htm: 'code', xml: 'code', vue: 'code', svelte: 'code',
  lua: 'code', pl: 'code', r: 'code', dart: 'code', ex: 'code', exs: 'code',
  clj: 'code', hs: 'code', scala: 'code', make: 'code', mk: 'code',
  // Known non-text formats: only the icon uses this, but it is a useful hint.
  pdf: 'binary-candidate', zip: 'binary-candidate', gz: 'binary-candidate',
  tgz: 'binary-candidate', bz2: 'binary-candidate', xz: 'binary-candidate',
  tar: 'binary-candidate', rar: 'binary-candidate', '7z': 'binary-candidate',
  exe: 'binary-candidate', dll: 'binary-candidate', so: 'binary-candidate',
  o: 'binary-candidate', a: 'binary-candidate', class: 'binary-candidate',
  jar: 'binary-candidate', pyc: 'binary-candidate', wasm: 'binary-candidate',
  mp3: 'binary-candidate', mp4: 'binary-candidate', mov: 'binary-candidate',
  webm: 'binary-candidate', wav: 'binary-candidate', ogg: 'binary-candidate',
  ttf: 'binary-candidate', otf: 'binary-candidate', woff: 'binary-candidate',
  woff2: 'binary-candidate', sqlite: 'binary-candidate', db: 'binary-candidate',
};

const LANGUAGE: Record<string, string> = {
  ts: 'ts', mts: 'ts', cts: 'ts', tsx: 'tsx',
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'jsx',
  py: 'py', rb: 'rb', go: 'go', rs: 'rs', java: 'java',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
  cs: 'cs', php: 'php', swift: 'swift', kt: 'kt', kts: 'kt',
  sh: 'sh', bash: 'sh', zsh: 'sh', fish: 'sh',
  json: 'json', jsonc: 'json', json5: 'json',
  yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'ini', conf: 'ini',
  sql: 'sql', css: 'css', scss: 'css', less: 'css',
  html: 'html', htm: 'html', xml: 'xml', svg: 'xml', vue: 'html', svelte: 'html',
  md: 'md', markdown: 'md', mdx: 'md',
  lua: 'lua', diff: 'diff', patch: 'diff',
  dockerfile: 'dockerfile', make: 'make', mk: 'make',
};

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp',
  ico: 'image/x-icon', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff',
};

/** `Dockerfile` has no extension, so the name is checked before the extension. */
function extensionOf(name: string): string {
  if (name.toLowerCase() === 'dockerfile') return 'dockerfile';
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function kindFor(name: string, isDir: boolean): FileKind {
  if (isDir) return 'dir';
  const ext = extensionOf(name);
  // Extensionless files are overwhelmingly text (LICENSE, Makefile, README).
  if (!ext) return 'text';
  return EXT_KIND[ext] ?? 'other';
}

export function languageFor(name: string): string | undefined {
  return LANGUAGE[extensionOf(name)];
}

/**
 * NUL byte or text that is not valid UTF-8 means binary.
 *
 * A 4 KB (or 256 KB) cut can land mid-character, so up to three trailing bytes
 * are dropped before the validity check — otherwise an ordinary UTF-8 file whose
 * last byte boundary fell badly would be reported as binary.
 */
export function looksBinary(sample: Uint8Array): boolean {
  if (sample.includes(0)) return true;
  for (let drop = 0; drop <= 3 && drop <= sample.length; drop += 1) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample.subarray(0, sample.length - drop));
      return false;
    } catch {
      /* a truncated trailing character: try a shorter slice */
    }
  }
  return true;
}

// ── the workspace root ────────────────────────────────────────────────

export type RootResult =
  | { ok: true; machine: MachineRow; root: string; paneId: string }
  | { ok: false; error: string };

/**
 * Resolves a session to the working directory of its pane.
 *
 * The pane's `cwd` — read from a herdr snapshot, not guessed from the session
 * path — is the root every request is confined to. Cached briefly because
 * expanding a tree fires several requests in a row, and the cwd cannot change
 * while the pane lives.
 */
const ROOT_TTL_MS = 15_000;
const rootCache = new Map<string, { at: number; value: RootResult }>();

export async function sessionRoot(sessionId: string): Promise<RootResult> {
  const hit = rootCache.get(sessionId);
  if (hit && Date.now() - hit.at < ROOT_TTL_MS) return hit.value;

  const value = await readSessionRoot(sessionId);
  if (value.ok) rootCache.set(sessionId, { at: Date.now(), value });
  return value;
}

async function readSessionRoot(sessionId: string): Promise<RootResult> {
  const session = listSessions().find((s) => s.id === sessionId);
  if (!session) return { ok: false, error: 'unknown session' };
  const machine = listMachines().find((m) => m.id === session.machine_id);
  if (!machine) return { ok: false, error: 'unknown machine' };
  if (!session.pane_id) {
    return { ok: false, error: 'this session has no pane, so it has no working directory to browse' };
  }

  const read = session.pane_id ? await getTerminal(session.pane_id) : null;
  if (!read || !read.ok) {
    return { ok: false, error: read ? read.error : 'the session has no terminal' };
  }
  const root = read.data.cwd ?? null;
  if (!root) return { ok: false, error: 'the terminal reports no working directory' };
  return { ok: true, machine, root, paneId: session.pane_id };
}

// ── path resolution ───────────────────────────────────────────────────

interface Resolved {
  root: string;
  path: string;
}

/** `~` and `~/…` mean the running side's home, matching the remote `expanduser`. */
function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path;
}

/**
 * `realpath` that does not throw on a missing tail: it resolves the deepest
 * existing ancestor and appends the rest literally, the way Python's
 * `os.path.realpath` does. The boundary check has to run against an absent path
 * too, or "outside the workspace" collapses into "no such file" — the same
 * request would then read differently depending on whether the target happened
 * to exist.
 */
async function realpathLoose(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    const parent = dirname(target);
    if (parent === target) return target; // the filesystem root itself
    return join(await realpathLoose(parent), basename(target));
  }
}

/**
 * Resolves `requested` (relative to the root, or absolute) and refuses anything
 * that does not land at or under the root. `what` only shapes the error message.
 * Exported for `server/files.test.ts`; not part of the module's public API.
 */
export async function resolveLocalAsync(
  root: string,
  requested: string,
  what: string,
): Promise<Resolved | { error: string }> {
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    return { error: `the workspace root ${root} is not readable` };
  }
  const asked = expandHome(requested);
  const candidate = isAbsolute(asked) && asked ? asked : join(realRoot, asked || '.');
  // Resolve first, judge the boundary second, and only then report a miss — see
  // `realpathLoose` for why the order matters.
  const real = await realpathLoose(candidate);
  if (real !== realRoot && !real.startsWith(`${realRoot}${sep}`)) {
    return { error: `that path is outside the session workspace (${realRoot})` };
  }
  try {
    await stat(real);
  } catch {
    return { error: `no such ${what}` };
  }
  return { root: realRoot, path: real };
}

// ── listing ───────────────────────────────────────────────────────────

export interface TreeInput {
  sessionId: string;
  /** Empty means the root. */
  path?: string;
  hidden?: boolean;
}

export async function listTree(input: TreeInput): Promise<TreeResult> {
  const resolved = await sessionRoot(input.sessionId);
  if (!resolved.ok) return { error: resolved.error };

  const requested = (input.path ?? '').trim();
  const hidden = input.hidden === true;

  const listed =
    isLocalMachine(resolved.machine)
      ? await listLocal(resolved.root, requested, hidden)
      : await listRemote(resolved.machine, resolved.root, requested, hidden);
  if ('error' in listed) return { root: resolved.root, error: listed.error };
  return { root: resolved.root, path: listed.path, entries: listed.entries };
}

interface Listed {
  path: string;
  entries: FileEntry[];
}

async function listLocal(root: string, requested: string, hidden: boolean): Promise<Listed | { error: string }> {
  const target = await resolveLocalAsync(root, requested, 'directory');
  if ('error' in target) return target;

  let dirents;
  try {
    dirents = await readdir(target.path, { withFileTypes: true });
  } catch (err) {
    return { error: `cannot list ${target.path}: ${err instanceof Error ? err.message : String(err)}` };
  }

  const entries = await Promise.all(
    dirents
      .filter((entry) => hidden || !entry.name.startsWith('.'))
      .map(async (entry): Promise<FileEntry | null> => {
        const full = join(target.path, entry.name);
        try {
          const info = await stat(full);
          const isDir = info.isDirectory();
          return {
            name: entry.name,
            path: full,
            isDir,
            size: isDir ? 0 : info.size,
            mtime: Math.round(info.mtimeMs),
            kind: kindFor(entry.name, isDir),
          };
        } catch {
          // A broken symlink or a file removed mid-list: skip it rather than
          // failing the whole directory.
          return null;
        }
      }),
  );

  return { path: target.path, entries: sortEntries(entries.filter((e): e is FileEntry => e !== null)) };
}

async function listRemote(
  machine: MachineRow,
  root: string,
  requested: string,
  hidden: boolean,
): Promise<Listed | { error: string }> {
  if (!machine.target) return { error: 'machine has no ssh target' };
  const script = [
    'import os, sys, json',
    'root = os.path.realpath(os.path.expanduser(sys.argv[1]))',
    'req = os.path.expanduser(sys.argv[2])',
    'target = os.path.realpath(req if os.path.isabs(req) else os.path.join(root, req))',
    'out = {"root": root}',
    'if target != root and not target.startswith(root + os.sep):',
    '    out["error"] = "that path is outside the session workspace"',
    'elif not os.path.isdir(target):',
    '    out["error"] = "no such directory"',
    'else:',
    '    hidden = sys.argv[3] == "1"',
    '    entries = []',
    '    try:',
    '        for name in os.listdir(target):',
    '            if not hidden and name.startswith("."):',
    '                continue',
    '            full = os.path.join(target, name)',
    '            try:',
    '                st = os.stat(full)',
    '            except Exception:',
    '                continue',
    '            isdir = os.path.isdir(full)',
    '            entries.append({"name": name, "path": full, "isDir": isdir, "size": 0 if isdir else st.st_size, "mtime": int(st.st_mtime * 1000)})',
    '    except Exception as exc:',
    '        out["error"] = str(exc)',
    '    out["path"] = target',
    '    out["entries"] = entries',
    'print(json.dumps(out))',
  ].join('\n');

  const payload = await runRemote(machine, script, [root, requested, hidden ? '1' : '0']);
  if ('error' in payload) return payload;
  const parsed = payload.value as {
    path?: string;
    entries?: { name: string; path: string; isDir: boolean; size: number; mtime: number }[];
    error?: string;
  };
  if (parsed.error) return { error: parsed.error };
  const entries = (parsed.entries ?? []).map((entry): FileEntry => ({
    ...entry,
    kind: kindFor(entry.name, entry.isDir),
  }));
  return { path: parsed.path ?? root, entries: sortEntries(entries) };
}

/** Directories first, then case-insensitively by name. */
function sortEntries(entries: FileEntry[]): FileEntry[] {
  return entries.sort(
    (a, b) =>
      Number(b.isDir) - Number(a.isDir) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
}

// ── reading ───────────────────────────────────────────────────────────

export interface ReadInput {
  sessionId: string;
  path: string;
}

export async function readFileForSession(input: ReadInput): Promise<ReadResult> {
  const resolved = await sessionRoot(input.sessionId);
  if (!resolved.ok) return { error: resolved.error };
  const requested = input.path.trim();
  if (!requested) return { error: 'path is required' };

  return isLocalMachine(resolved.machine)
    ? readLocal(resolved.root, requested)
    : readRemote(resolved.machine, resolved.root, requested);
}

async function readLocal(root: string, requested: string): Promise<ReadResult> {
  const target = await resolveLocalAsync(root, requested, 'file');
  if ('error' in target) return target;

  let info;
  try {
    info = await stat(target.path);
  } catch {
    return { error: 'no such file' };
  }
  if (info.isDirectory()) return { error: 'that path is a directory' };

  const ext = extensionOf(target.path);
  if (IMAGE_MIME[ext]) {
    if (info.size > IMAGE_CAP) return { kind: 'too-large', bytes: info.size };
    const bytes = await readFile(target.path);
    return { kind: 'image', dataUrl: `data:${IMAGE_MIME[ext]};base64,${bytes.toString('base64')}`, bytes: info.size };
  }

  // Read at most the text cap: the same bytes decide binary vs text and, when the
  // file fits, become the response — no second read.
  const bytes = await readBounded(target.path, TEXT_CAP);
  if (looksBinary(bytes)) return { kind: 'binary', bytes: info.size };
  if (info.size > TEXT_CAP) return { kind: 'too-large', bytes: info.size };
  return {
    kind: ext === 'md' || ext === 'markdown' || ext === 'mdx' ? 'markdown' : 'text',
    text: bytes.toString('utf8'),
    language: languageFor(target.path),
    bytes: info.size,
  };
}

async function readRemote(machine: MachineRow, root: string, requested: string): Promise<ReadResult> {
  if (!machine.target) return { error: 'machine has no ssh target' };
  const ext = extensionOf(requested);
  const isImage = Boolean(IMAGE_MIME[ext]);
  const cap = isImage ? IMAGE_CAP : TEXT_CAP;

  const script = [
    'import os, sys, json, base64',
    'root = os.path.realpath(os.path.expanduser(sys.argv[1]))',
    'req = os.path.expanduser(sys.argv[2])',
    'target = os.path.realpath(req if os.path.isabs(req) else os.path.join(root, req))',
    'out = {}',
    'cap = int(sys.argv[3])',
    'mode = sys.argv[4]',
    'if target != root and not target.startswith(root + os.sep):',
    '    out["error"] = "that path is outside the session workspace"',
    'elif not os.path.exists(target):',
    '    out["error"] = "no such file"',
    'elif os.path.isdir(target):',
    '    out["error"] = "that path is a directory"',
    'else:',
    '    size = os.path.getsize(target)',
    '    out["bytes"] = size',
    '    if mode == "image" and size > cap:',
    '        pass',
    '    else:',
    '        with open(target, "rb") as fh:',
    '            data = fh.read(cap)',
    '        out["data"] = base64.b64encode(data).decode("ascii")',
    'print(json.dumps(out))',
  ].join('\n');

  const payload = await runRemote(machine, script, [root, requested, String(cap), isImage ? 'image' : 'text']);
  if ('error' in payload) return payload;
  const parsed = payload.value as { bytes?: number; data?: string; error?: string };
  if (parsed.error) return { error: parsed.error };
  const size = parsed.bytes ?? 0;

  if (isImage) {
    if (!parsed.data) return { kind: 'too-large', bytes: size };
    return { kind: 'image', dataUrl: `data:${IMAGE_MIME[ext]};base64,${parsed.data}`, bytes: size };
  }

  const bytes = Buffer.from(parsed.data ?? '', 'base64');
  if (looksBinary(bytes)) return { kind: 'binary', bytes: size };
  if (size > TEXT_CAP) return { kind: 'too-large', bytes: size };
  return {
    kind: ext === 'md' || ext === 'markdown' || ext === 'mdx' ? 'markdown' : 'text',
    text: bytes.toString('utf8'),
    language: languageFor(requested),
    bytes: size,
  };
}

/** At most `cap` bytes from the head of a local file. */
async function readBounded(path: string, cap: number): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(cap);
    const { bytesRead } = await handle.read(buffer, 0, cap, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

// ── remote plumbing ───────────────────────────────────────────────────

/**
 * The one way a path leaves this process for a remote machine: as an argv entry
 * on a python one-liner. The script is single-quoted so the remote shell sees it
 * as one word, and the `'` escaping keeps a quote in a path from ending that word.
 */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

async function runRemote(
  machine: MachineRow,
  script: string,
  args: string[],
): Promise<{ value: unknown } | { error: string }> {
  if (!machine.target) return { error: 'machine has no ssh target' };
  try {
    const proc = Bun.spawn(
      [
        'ssh',
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=10',
        machine.target,
        `python3 -c ${shellQuote(script)} ${args.map(shellQuote).join(' ')}`,
      ],
      { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    );
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (code !== 0) return { error: err.trim() || `ssh exited ${code}` };
    const text = out.trim();
    if (!text) return { error: 'the machine returned nothing' };
    return { value: JSON.parse(text) as unknown };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

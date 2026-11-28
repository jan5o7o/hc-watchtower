// Which transcript on a machine belongs to *this* session.
//
// pi names its transcript after the session id this gateway gave it, so the file
// is identified rather than guessed — that is what lets a chat fill on a machine
// the gateway only reaches over ssh.
//
// It used to be a guess, and the guess was wrong in a way that was invisible:
// "the newest JSONL whose first 4 KB mentions this cwd". Two sessions in one
// folder is the *normal* case (a project's default space, a card's run beside a
// person's own pi), so the newest file was routinely somebody else's, and once
// bound, `session_path` was never re-checked. Measured on prod (2026-11-14):
//
//   session 0f7a2c4e (card demo0card001, created 03:28:27Z)
//     bound at 04:36 to .../2026-11-14T04-33-28-657Z_….jsonl
//   session 990f9178 ("Tweak", created 04:33:28Z)
//     had no path — its own file was the one above, and it was taken.
//
// So the file is identified, not guessed:
//
//   1. **By id.** Every pi session started by this gateway is given the app
//      session's own uuid (`pi --session-id <session.id>`), so pi writes
//      `~/.pi/agent/sessions/<cwd slug>/<timestamp>_<session.id>.jsonl` and the
//      file's own header carries `"id": "<session.id>"`. That is exact, and it
//      is what makes a transcript impossible to mix up.
//   2. **By creation time**, for rows that predate the id (and for any pi that
//      ignored the flag): the header's `timestamp` is when that pi started, so
//      the candidate closest to the row's `created_at` — within a couple of
//      minutes, in the same cwd — is its own. The file pi *names* with a
//      timestamp is the same fact, but the header is the one that cannot lie
//      about a file somebody copied or touched.
//
// "Newest" is not in the rule at all, because newest is a fact about when a
// person last typed, not about which file is whose.
//
// This module is pure: the shell script is a string, and the pick is a function
// of its output (`server/sessions/discovery.test.ts` pins both sides).

/**
 * Prints `id\t<path>` for a file named with our session id, or one `cand\t<path>\t<header line>`
 * per recent file otherwise.
 *
 * `sh -c <this> sh <cwd> <session id>`. The old script took `cwd` and a `since`
 * second; it takes `cwd` and the id now, because the id is the answer and the
 * cwd is only what the fallback compares headers against.
 */
export const DISCOVER_SCRIPT = [
  'root="$HOME/.pi/agent/sessions"',
  '[ -d "$root" ] || exit 0',
  // Exact: pi named the file after the id it was given. A glob with no match
  // stays literal, so the `-f` test is what says "nothing".
  'if [ -n "$2" ]; then',
  '  for f in "$root"/*/*_"$2".jsonl; do',
  '    [ -f "$f" ] || continue',
  '    printf "id\\t%s\\n" "$f"',
  '    exit 0',
  '  done',
  'fi',
  // Fallback: the recent files with their header lines, for the pick below.
  // `ls -t` is only how many files are worth printing — every session pi writes
  // is appended to as it runs, so ours is near the top after a create.
  'for f in $(ls -t "$root"/*/*.jsonl 2>/dev/null | head -n 60); do',
  '  h=$(head -n 1 "$f" 2>/dev/null) || continue',
  '  printf "cand\\t%s\\t%s\\n" "$f" "$h"',
  'done',
  'exit 0',
].join('\n');

/** One candidate as the script printed it, with its header line understood. */
export interface DiscoveredFile {
  path: string;
  /** `id` from pi's header — the pi session id; null when the line is not one. */
  id: string | null;
  /** The header's own cwd; null when it does not record one. */
  cwd: string | null;
  /** `Date.parse(header.timestamp)`; null when it is missing or unparseable. */
  at: number | null;
  /** True when the script matched the file name against our session id. */
  exact: boolean;
}

/**
 * Reads the script's output.
 *
 * A line that is not `id\t…` or `cand\t…\t…`, or whose header is not a pi
 * session header, is dropped rather than trusted: the `ls` glob covers every
 * `.jsonl` under the sessions root, including exported or hand-made files.
 */
export function parseDiscovery(text: string): DiscoveredFile[] {
  const out: DiscoveredFile[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const first = line.indexOf('\t');
    if (first < 0) continue;
    const kind = line.slice(0, first);
    const rest = line.slice(first + 1);
    if (kind === 'id') {
      const path = rest.trim();
      if (path.startsWith('/')) out.push({ path, id: null, cwd: null, at: null, exact: true });
      continue;
    }
    if (kind !== 'cand') continue;
    const second = rest.indexOf('\t');
    const path = (second < 0 ? rest : rest.slice(0, second)).trim();
    if (!path.startsWith('/')) continue;
    const header = second < 0 ? '' : rest.slice(second + 1);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(header) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (parsed?.type !== 'session') continue;
    const id = typeof parsed.id === 'string' ? parsed.id : null;
    const cwd = typeof parsed.cwd === 'string' ? parsed.cwd : null;
    const at = typeof parsed.timestamp === 'string' ? Date.parse(parsed.timestamp) : NaN;
    out.push({ path, id, cwd, at: Number.isFinite(at) ? at : null, exact: false });
  }
  return out;
}

/**
 * How far a header's start time may sit from the row's `created_at` and still be
 * believed.
 *
 * pi writes the header when it starts, which is after `hc run` returns, so the
 * gap on one machine is under a second and across ssh a few. Two minutes is
 * slack for a slow cold start, and small enough that the neighbouring session in
 * the same folder cannot be confused for this one.
 */
export const DISCOVERY_WINDOW_MS = 120_000;

/** What the row says about itself, which is what the pick is a function of. */
export interface DiscoveryWant {
  /** The app session's uuid — pi's session id for every run started since. */
  id: string;
  /** The live terminal's cwd, as hc reports it. */
  cwd: string;
  /** The row's `created_at`. */
  createdAt: number;
}

export interface DiscoveryPick {
  path: string;
  /** `id` when the file names our session, `created` when the clock decided. */
  why: 'id' | 'created';
}

/**
 * The one file this session owns, or null.
 *
 * Exact first (file name or header id), then the closest header timestamp to the
 * row's creation in the same folder. Equal distances (two sessions created in
 * one second) are left unclaimed: the chat says "not written yet" and tries
 * again, which is honest, where a coin flip is a transcript attached to the
 * wrong person.
 */
export function pickTranscript(files: DiscoveredFile[], want: DiscoveryWant): DiscoveryPick | null {
  for (const file of files) {
    if (file.exact || file.id === want.id) return { path: file.path, why: 'id' };
  }

  let best: { path: string; delta: number } | null = null;
  let ambiguous = false;
  for (const file of files) {
    if (file.cwd !== want.cwd || file.at === null) continue;
    const delta = Math.abs(file.at - want.createdAt);
    if (delta > DISCOVERY_WINDOW_MS) continue;
    if (best === null || delta < best.delta) {
      best = { path: file.path, delta };
      ambiguous = false;
    } else if (delta === best.delta) {
      ambiguous = true;
    }
  }
  if (!best || ambiguous) return null;
  return { path: best.path, why: 'created' };
}

// Which transcript file on a machine belongs to which session.
//
// These pin the rule, not the shell: the script's output format and the pick are
// two halves of one contract, and the bug this replaces was a rule ("the newest
// file in this folder") that was never wrong in a way a typecheck could see. On
// prod, 2026-11-14, it attached the `Tweak` session's chat to the card run
// `demo0card001` and then left `Tweak` with the file of a third session.
import { describe, expect, it } from 'bun:test';

import {
  DISCOVERY_WINDOW_MS,
  DISCOVER_SCRIPT,
  parseDiscovery,
  pickTranscript,
  type DiscoveredFile,
} from './discovery';

const ROOT = '/home/you/.pi/agent/sessions/--home-earl-apps-hc-watchtower-dev--';
const CWD = '/home/you/apps/hc-watchtower-dev';

/** One pi header line, exactly as pi writes it. */
function header(id: string, cwd: string, at: string): string {
  return JSON.stringify({ type: 'session', version: 3, id, timestamp: at, cwd });
}

function candidate(path: string, id: string, cwd: string, at: string): string {
  return `cand\t${path}\t${header(id, cwd, at)}`;
}

describe('the discovery script', () => {
  it('asks for the id by file name first, and prints headers only otherwise', () => {
    // The exact path is what the create guarantees: `pi --session-id <uuid>`
    // names the file `<timestamp>_<uuid>.jsonl`.
    expect(DISCOVER_SCRIPT).toContain('*/*_"$2".jsonl');
    expect(DISCOVER_SCRIPT).toContain('printf "id\\t%s\\n"');
    expect(DISCOVER_SCRIPT).toContain('printf "cand\\t%s\\t%s\\n"');
    // The old rule is gone, not merely reordered: "newest" is how a chat got
    // somebody else's transcript.
    expect(DISCOVER_SCRIPT).not.toContain('head -c 4000');
    expect(DISCOVER_SCRIPT).not.toContain('grep -Eq');
  });
});

describe('parseDiscovery', () => {
  it('reads an exact match from the id branch', () => {
    const files = parseDiscovery(`id\t${ROOT}/2026-11-14T06-10-05-357Z_abc.jsonl\n`);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ exact: true, path: `${ROOT}/2026-11-14T06-10-05-357Z_abc.jsonl` });
  });

  it('understands a candidate header', () => {
    const files = parseDiscovery(candidate(`${ROOT}/a.jsonl`, 'x1', CWD, '2026-11-14T04:33:28.657Z'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      path: `${ROOT}/a.jsonl`,
      id: 'x1',
      cwd: CWD,
      at: Date.parse('2026-11-14T04:33:28.657Z'),
      exact: false,
    });
  });

  it('drops anything that is not a pi session header', () => {
    const files = parseDiscovery(
      [
        '',
        'noise',
        'cand\t/only-a-path',
        `cand\t${ROOT}/exported.jsonl\t{"type":"export","cwd":"${CWD}"}`,
        `cand\t${ROOT}/broken.jsonl\t{"type":`,
        `cand\t${ROOT}/no-time.jsonl\t${JSON.stringify({ type: 'session', id: 'k', cwd: CWD })}`,
        `cand\t${ROOT}/relative.jsonl\t${header('x', CWD, '2026-11-14T00:00:00Z')}`.replace(`${ROOT}/relative.jsonl`, 'relative.jsonl'),
      ].join('\n'),
    );
    expect(files.map((f) => f.path)).toEqual([`${ROOT}/no-time.jsonl`]);
    expect(files[0].at).toBeNull();
  });
});

describe('pickTranscript', () => {
  const want = { id: '0f7a2c4e-9d31-4b58-8e6a-7c1d5f9b2a48', cwd: CWD, createdAt: Date.parse('2026-11-14T03:28:27.310Z') };

  it('takes the file named with the session id, whatever else is newer', () => {
    const files: DiscoveredFile[] = [
      // The two later sessions in the same folder — the ones the old rule
      // picked. The id branch outranks every timestamp.
      { path: `${ROOT}/tweak.jsonl`, id: 'tweak-id', cwd: CWD, at: Date.parse('2026-11-14T04:33:28.657Z'), exact: false },
      { path: `${ROOT}/later.jsonl`, id: 'later-id', cwd: CWD, at: Date.parse('2026-11-14T06:10:05.357Z'), exact: false },
      { path: `${ROOT}/${want.id}.jsonl`, id: want.id, cwd: CWD, at: Date.parse('2026-11-14T03:28:27.823Z'), exact: true },
    ];
    expect(pickTranscript(files, want)).toEqual({ path: `${ROOT}/${want.id}.jsonl`, why: 'id' });
  });

  it('prefers the header id even when the file name was not matched', () => {
    const files: DiscoveredFile[] = [
      { path: `${ROOT}/newer.jsonl`, id: 'other', cwd: CWD, at: Date.parse('2026-11-14T04:33:28.657Z'), exact: false },
      { path: `${ROOT}/renamed.jsonl`, id: want.id, cwd: CWD, at: Date.parse('2026-11-14T03:28:27.823Z'), exact: false },
    ];
    expect(pickTranscript(files, want)).toEqual({ path: `${ROOT}/renamed.jsonl`, why: 'id' });
  });

  it('falls back to the start time closest to the row, not the newest file', () => {
    // Row created 03:28:27; its own file starts 03:28:27.8, and two others in
    // the same folder start an hour and three hours later (the real case).
    const files: DiscoveredFile[] = [
      { path: `${ROOT}/own.jsonl`, id: 'own', cwd: CWD, at: Date.parse('2026-11-14T03:28:27.823Z'), exact: false },
      { path: `${ROOT}/tweak.jsonl`, id: 'tweak', cwd: CWD, at: Date.parse('2026-11-14T04:33:28.657Z'), exact: false },
      { path: `${ROOT}/later.jsonl`, id: 'later', cwd: CWD, at: Date.parse('2026-11-14T06:10:05.357Z'), exact: false },
    ];
    expect(pickTranscript(files, want)).toEqual({ path: `${ROOT}/own.jsonl`, why: 'created' });
  });

  it('ignores a file from another folder, however close in time', () => {
    const files: DiscoveredFile[] = [
      { path: '/sessions/--tmp--/x.jsonl', id: 'x', cwd: '/tmp', at: want.createdAt + 200, exact: false },
    ];
    expect(pickTranscript(files, want)).toBeNull();
  });

  it('will not guess between two files that are equally close', () => {
    const files: DiscoveredFile[] = [
      { path: `${ROOT}/a.jsonl`, id: 'a', cwd: CWD, at: want.createdAt + 400, exact: false },
      { path: `${ROOT}/b.jsonl`, id: 'b', cwd: CWD, at: want.createdAt - 400, exact: false },
    ];
    expect(pickTranscript(files, want)).toBeNull();
  });

  it('refuses a file that started long before the row', () => {
    const files: DiscoveredFile[] = [
      { path: `${ROOT}/old.jsonl`, id: 'old', cwd: CWD, at: want.createdAt - DISCOVERY_WINDOW_MS - 1, exact: false },
    ];
    expect(pickTranscript(files, want)).toBeNull();
  });

  it('accepts the edge of the window and nothing past it', () => {
    const inside: DiscoveredFile[] = [
      { path: `${ROOT}/in.jsonl`, id: 'in', cwd: CWD, at: want.createdAt + DISCOVERY_WINDOW_MS, exact: false },
    ];
    const outside: DiscoveredFile[] = [
      { path: `${ROOT}/out.jsonl`, id: 'out', cwd: CWD, at: want.createdAt + DISCOVERY_WINDOW_MS + 1, exact: false },
    ];
    expect(pickTranscript(inside, want)?.path).toBe(`${ROOT}/in.jsonl`);
    expect(pickTranscript(outside, want)).toBeNull();
  });

  it('answers nothing when there is nothing', () => {
    expect(pickTranscript([], want)).toBeNull();
  });
});

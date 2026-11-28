// The instance tag: one env value, parsed once. Pinned because the badge it draws
// is the only thing that says which of three gateways a person is typing into —
// and because a value someone will eventually write by hand (`socket/refactor`,
// `Worktree : feat-x`) has to come out as a word a badge can draw.
import { describe, expect, test } from 'bun:test';
import { parseInstance } from './instance';

describe('parseInstance', () => {
  test('unset, empty and whitespace are the fleet’s own — no badge at all', () => {
    expect(parseInstance(undefined)).toBeNull();
    expect(parseInstance(null)).toBeNull();
    expect(parseInstance('')).toBeNull();
    expect(parseInstance('   ')).toBeNull();
  });

  test('a bare word is a kind with no detail', () => {
    expect(parseInstance('stage')).toEqual({ kind: 'stage', detail: null, label: 'stage' });
  });

  test('kind:detail is split at the first colon, and the detail keeps its own colons', () => {
    expect(parseInstance('worktree:session/eval-20261114')).toEqual({
      kind: 'worktree',
      detail: 'session/eval-20261114',
      label: 'worktree:session/eval-20261114',
    });
    expect(parseInstance('worktree:session/a:b')?.detail).toBe('session/a:b');
  });

  test('the kind is normalised into a word a badge can draw', () => {
    expect(parseInstance('Worktree : feat-x')).toEqual({
      kind: 'worktree',
      detail: 'feat-x',
      label: 'Worktree : feat-x',
    });
    expect(parseInstance('my build')?.kind).toBe('my-build');
    expect(parseInstance('__x__')?.kind).toBe('x');
  });

  test('no word, no tag — a pill with nothing to say is worse than no pill', () => {
    expect(parseInstance(':feat-x')).toBeNull();
    expect(parseInstance(':::')).toBeNull();
  });

  test('the detail is one line: runs of whitespace collapse, the ends are trimmed', () => {
    expect(parseInstance('worktree:  session/a   b  ')?.detail).toBe('session/a b');
  });

  test('both halves are capped — this is drawn in a header, not in a page', () => {
    const tag = parseInstance(`worktree:${'x'.repeat(400)}`);
    expect(tag?.detail?.length).toBe(96);
    expect(parseInstance('a'.repeat(400))?.kind.length).toBe(24);
    // The label is the configured value verbatim, for the tooltip and for anyone
    // reading /api/health directly: truncation belongs to the drawing, not the fact.
    expect(parseInstance('worktree:  a  b ')?.label).toBe('worktree:  a  b');
  });
});

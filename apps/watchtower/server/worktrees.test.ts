// The rules a worktree is created and removed by, without a machine.
//
// What can silently go wrong: a branch name that reaches git as something else
// (a path, a flag), a directory name that nests (`card/foo` → `card/foo/`), a
// porcelain parser that reads the main checkout as a branch head, and a "dirty"
// check that reports nothing while `git worktree remove` deletes an afternoon.
// Everything here is pure, so it is pinned rather than hoped for; the git calls
// themselves are proved against a real machine by the smoke run.
import { describe, expect, test } from 'bun:test';
import {
  dirtyFiles,
  normalisePreviewUrl,
  parseWorktreeList,
  projectSlug,
  validateBranch,
  worktreeSlug,
} from './worktrees';

describe('validateBranch', () => {
  test('accepts the shapes a person actually types', () => {
    for (const branch of ['card/build-the-shell', 'fix-login', 'release/0.2.1', 'a_b/c.d']) {
      expect(validateBranch(branch)).toBeNull();
    }
  });

  test('refuses what git refuses, in a sentence rather than a fatal', () => {
    expect(validateBranch('   ')).toBeTruthy();
    expect(validateBranch('-oops')).toContain('start');
    expect(validateBranch('/leading')).toContain('start');
    expect(validateBranch('trailing/')).toContain('end');
    expect(validateBranch('trailing.')).toContain('end');
    expect(validateBranch('a..b')).toContain('..');
    expect(validateBranch('a//b')).toContain('//');
    expect(validateBranch('has space')).toContain('letters, digits');
    expect(validateBranch('emoji/🎉')).toContain('letters, digits');
    expect(validateBranch('x'.repeat(101))).toContain('longer');
  });
});

describe('worktreeSlug', () => {
  test('flattens a branch into one path segment', () => {
    expect(worktreeSlug('card/build-the-shell')).toBe('card-build-the-shell');
    expect(worktreeSlug('release/0.2.1')).toBe('release-0.2.1');
    expect(worktreeSlug('a//b')).toBe('a-b');
  });

  test('never returns an empty segment, and never a leading dot', () => {
    expect(worktreeSlug('   ')).toBe('worktree');
    expect(worktreeSlug('///')).toBe('worktree');
    expect(worktreeSlug('.hidden')).toBe('hidden');
  });

  test('is capped, and does not end in a separator', () => {
    const long = worktreeSlug('feature/' + 'x'.repeat(120));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith('-')).toBe(false);
    expect(long.endsWith('.')).toBe(false);
  });
});

describe('projectSlug', () => {
  test('uses the project name, and the id when the name says nothing', () => {
    expect(projectSlug('The Watchtower', '7')).toBe('the-watchtower');
    expect(projectSlug('🎉🎉', '7')).toBe('project-7');
  });
});

describe('parseWorktreeList', () => {
  const porcelain = [
    'worktree /home/you/apps/hc-watchtower-dev',
    'HEAD 0600aeb0000000000000000000000000000000000',
    'branch refs/heads/main',
    '',
    'worktree /home/you/worktrees/watchtower/card-build',
    'HEAD f4f54b5000000000000000000000000000000000',
    'branch refs/heads/card/build',
    '',
    'worktree /home/you/worktrees/watchtower/detached',
    'HEAD abcdef0000000000000000000000000000000000',
    'detached',
    '',
    'worktree /srv/bare.git',
    'bare',
    '',
  ].join('\n');

  test('reads every checkout, its branch, and its head', () => {
    const rows = parseWorktreeList(porcelain);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({
      path: '/home/you/apps/hc-watchtower-dev',
      branch: 'main',
      head: '0600aeb0000000000000000000000000000000000',
      bare: false,
    });
    // A branch with a slash keeps its slash here: this is git's name, not ours.
    expect(rows[1]!.branch).toBe('card/build');
  });

  test('a detached head has no branch, and a bare repo is not a worktree', () => {
    const rows = parseWorktreeList(porcelain);
    expect(rows[2]!.branch).toBeNull();
    expect(rows[3]!.bare).toBe(true);
  });

  test('an empty answer is an empty list, not a throw', () => {
    expect(parseWorktreeList('')).toEqual([]);
    expect(parseWorktreeList('\n\n')).toEqual([]);
  });
});

describe('dirtyFiles', () => {
  test('names the files, so a refusal is a decision rather than a mystery', () => {
    const status = [' M src/App.tsx', '?? notes.md', 'A  new/file.ts', ''].join('\n');
    expect(dirtyFiles(status)).toEqual(['src/App.tsx', 'notes.md', 'new/file.ts']);
  });

  test('is empty for a clean tree, and capped at eight names', () => {
    expect(dirtyFiles('')).toEqual([]);
    const many = Array.from({ length: 20 }, (_, index) => ` M file-${index}.ts`).join('\n');
    expect(dirtyFiles(many)).toHaveLength(8);
  });
});


describe('normalisePreviewUrl', () => {
  test('a bare host means https, because that is what a person meant', () => {
    expect(normalisePreviewUrl('watchtower.example.com:8444')).toEqual({
      ok: true,
      url: 'https://watchtower.example.com:8444',
    });
    expect(normalisePreviewUrl('http://127.0.0.1:8077/projects')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8077/projects',
    });
  });

  test('a trailing slash is not part of the address', () => {
    const parsed = normalisePreviewUrl('https://example.test/');
    expect(parsed.ok && parsed.url).toBe('https://example.test');
  });

  test('an empty field clears the preview instead of being an error', () => {
    expect(normalisePreviewUrl('   ')).toEqual({ ok: true, url: null });
  });

  test('only http and https can be previewed', () => {
    expect(normalisePreviewUrl('javascript:alert(1)').ok).toBe(false);
    expect(normalisePreviewUrl('file:///etc/passwd').ok).toBe(false);
    expect(normalisePreviewUrl('ssh://host/x').ok).toBe(false);
  });

  test('junk and essays are refused with a sentence', () => {
    expect(normalisePreviewUrl('not a url').ok).toBe(false);
    const long = normalisePreviewUrl('https://example.test/' + 'x'.repeat(600));
    expect(long.ok).toBe(false);
    if (!long.ok) expect(long.detail).toContain('500');
  });
});

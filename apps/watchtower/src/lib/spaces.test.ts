import { describe, expect, it } from 'bun:test';
import {
  cleanSpacePath,
  defaultSpace,
  relatedSpaces,
  spacePathClash,
  spacePathForbidden,
  spacePathSeeds,
  type SpaceLike,
} from './spaces';

const space = (id: string, extra: Partial<SpaceLike> = {}): SpaceLike & { id: string } => ({
  id,
  machineId: 'vps',
  path: `/p/${id}`,
  createdAt: 0,
  ...extra,
});

describe('defaultSpace', () => {
  it('takes the space the store marked, wherever it sits in the list', () => {
    const spaces = [space('old', { createdAt: 300 }), space('marked', { isDefault: true }), space('new', { createdAt: 900 })];
    expect(defaultSpace(spaces)?.id).toBe('marked');
  });

  it('falls back to the newest when nothing is marked (an older store)', () => {
    // The marker is additive on the contract: a read that predates it must read
    // as "not marked", and the newest space is what was always preferred.
    const spaces = [space('a', { createdAt: 10 }), space('b', { createdAt: 30 }), space('c', { createdAt: 20 })];
    expect(defaultSpace(spaces)?.id).toBe('b');
    // An explicit `false` is not "marked", and neither is a missing field.
    expect(defaultSpace([space('x', { isDefault: false })])?.id).toBe('x');
  });

  it('is null when the project has no space at all', () => {
    // Not an error: a project with a repo and nowhere placed yet is a real state,
    // and the page says so instead of guessing a folder.
    expect(defaultSpace([])).toBeNull();
  });
});

describe('relatedSpaces', () => {
  it('is everything but the default, in the store order', () => {
    const spaces = [space('a', { isDefault: true }), space('b'), space('c')];
    expect(relatedSpaces(spaces).map((entry) => entry.id)).toEqual(['b', 'c']);
  });

  it('leaves the marked one out even when it is not first', () => {
    // A related row is a real checkout — it can be shelled into and made the
    // default — so this grouping must never hide one.
    const spaces = [space('a'), space('b', { isDefault: true }), space('c')];
    expect(relatedSpaces(spaces).map((entry) => entry.id)).toEqual(['a', 'c']);
  });

  it('is empty for a single space and for none', () => {
    expect(relatedSpaces([space('only', { isDefault: true })])).toEqual([]);
    expect(relatedSpaces([])).toEqual([]);
  });
});

describe('cleanSpacePath', () => {
  it('drops the slash a picked folder carries, and nothing else', () => {
    // Picking a folder browses *into* it, so the field ends in `/`; the address
    // of a space does not.
    expect(cleanSpacePath('  ~/projects/foo/ ')).toBe('~/projects/foo');
    expect(cleanSpacePath('~/projects/foo///')).toBe('~/projects/foo');
    expect(cleanSpacePath('/home/you/projects/foo')).toBe('/home/you/projects/foo');
    expect(cleanSpacePath('/')).toBe('/');
    expect(cleanSpacePath('')).toBe('');
  });
});

describe('spacePathClash', () => {
  const spaces = [space('a', { path: '~/projects/foo' })];

  it('calls the same folder the same', () => {
    expect(spacePathClash('~/projects/foo/', spaces)).toBe('same');
    expect(spacePathClash('~/projects/bar', spaces)).toBeNull();
  });

  it('calls a parent and a child a clash the store would refuse', () => {
    expect(spacePathClash('~/projects', spaces)).toBe('contains');
    expect(spacePathClash('~/projects/foo/sub', spaces)).toBe('inside');
  });

  it('does not compare a `~` path with an absolute one', () => {
    // The store expands `~` against its own HOME; without that HOME the honest
    // answer is "cannot tell", which under-reports and never invents a conflict.
    expect(spacePathClash('/home/you/projects/foo', spaces)).toBeNull();
    expect(spacePathClash('~/projects/foo', [space('b', { path: '/home/you/projects/foo' })])).toBeNull();
  });
});

describe('spacePathForbidden', () => {
  it('refuses build output and temp directories, as the store does', () => {
    // `node_modules` is a real directory under every checkout, so a listing of
    // `~/projects` is full of them — offering one is offering a refusal.
    expect(spacePathForbidden('~/projects/rice-games/node_modules')).toBeTruthy();
    expect(spacePathForbidden('/home/you/projects/x/dist')).toBeTruthy();
    expect(spacePathForbidden('/tmp/checkout')).toBeTruthy();
    expect(spacePathForbidden('~/run/build')).toBeTruthy();
  });

  it('leaves an ordinary checkout alone', () => {
    expect(spacePathForbidden('~/projects/rice-games')).toBeNull();
    expect(spacePathForbidden('/home/deploy/hcq')).toBeNull();
    // A folder *named* node_modules-ish is not a build-output segment.
    expect(spacePathForbidden('~/projects/node_modules-report')).toBeNull();
  });

  it('wants an absolute path or a home-relative one', () => {
    expect(spacePathForbidden('projects/x')).toBeTruthy();
  });
});

describe('spacePathSeeds', () => {
  const seeds = (extra: Partial<Parameters<typeof spacePathSeeds>[0]> = {}) =>
    spacePathSeeds({ slug: 'the-app', spaces: [], machineId: 'vps', ...extra });
  const label = (id: string) => ({ mac: 'mini', 'machine-b': 'machine-b' })[id] ?? id;

  it("offers the project's default checkout path first", () => {
    expect(seeds()).toEqual([{ path: '~/projects/the-app', reason: 'the default path for a new checkout' }]);
  });

  it('offers a portable path and says which machine it is on', () => {
    const rows = seeds({ spaces: [space('ios', { machineId: 'mac', path: '/Users/earl/projects/the-app-ios' })], labelFor: label });
    expect(rows).toEqual([
      { path: '~/projects/the-app', reason: 'the default path for a new checkout' },
      { path: '~/projects/the-app-ios', reason: 'the same folder as on mini' },
    ]);
  });

  it('does not offer a `~` path again — the store holds that address already', () => {
    // The address is the path, not the pair: `validateSpacePath` compares against
    // every space it has, so the same `~/…` string on a second machine is refused.
    const rows = seeds({ spaces: [space('ios', { machineId: 'mac', path: '~/projects/the-app-ios' })], labelFor: label });
    expect(rows.map((row) => row.path)).toEqual(['~/projects/the-app']);
  });

  it('ports an absolute checkout under `~/`, and collapses it into the default', () => {
    // `~/projects/<tail>` is the one spelling a fleet's machines share; the two
    // spellings of one folder must not become two rows.
    const rows = seeds({ spaces: [space('pop', { machineId: 'machine-b', path: '/home/deploy/projects/the-app' })], labelFor: label });
    expect(rows.map((row) => row.path)).toEqual(['~/projects/the-app']);
  });

  it('says nothing about a path whose tail it cannot read', () => {
    // `/srv/checkouts/app` under `~/` would be a guess about a home directory.
    const rows = seeds({ spaces: [space('x', { machineId: 'mac', path: '/srv/checkouts/app' })], labelFor: label });
    expect(rows.map((row) => row.path)).toEqual(['~/projects/the-app']);
  });

  it('leaves out the machine being added to — it already has the project', () => {
    const rows = seeds({ spaces: [space('here', { machineId: 'vps', path: '/home/you/projects/elsewhere' })] });
    expect(rows.map((row) => row.path)).toEqual(['~/projects/the-app']);
  });

  it('never offers a folder that is already a space', () => {
    // The store refuses it, so offering it would be offering a form that cannot
    // be submitted.
    const rows = seeds({ spaces: [space('taken', { machineId: 'mac', path: '~/projects/the-app' })] });
    expect(rows).toEqual([]);
  });

  it('honours a projects root other than `~/projects`', () => {
    const rows = seeds({
      root: '~/code',
      spaces: [space('pop', { machineId: 'machine-b', path: '/home/deploy/code/the-app' })],
      labelFor: label,
    });
    expect(rows.map((row) => row.path)).toEqual(['~/code/the-app']);
  });
});

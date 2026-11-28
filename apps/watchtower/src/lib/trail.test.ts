import { describe, expect, it } from 'bun:test';
import { siteTrail, type TrailCrumb } from './trail';

const names = {
  projectName: (id: string) => (id === '7' ? 'neo-dev' : null),
  sessionName: (id: string) => (id === 'abc' ? 'gateway: health facts' : null),
};

const labels = (items: TrailCrumb[]) => items.map((item) => item.label);
const links = (items: TrailCrumb[]) => items.map((item) => item.to ?? null);

describe('siteTrail', () => {
  it('names the index as the one crumb a section has', () => {
    expect(siteTrail('/projects', names)).toEqual([{ label: 'Projects', to: '/projects' }]);
    expect(siteTrail('/sessions', names)).toEqual([{ label: 'Sessions', to: '/sessions' }]);
    expect(siteTrail('/machines', names)).toEqual([{ label: 'Machines' }]);
    expect(siteTrail('/gateway', names)).toEqual([{ label: 'Gateway' }]);
  });

  it('walks into a project and each of its tabs', () => {
    expect(labels(siteTrail('/projects/7', names))).toEqual(['Projects', 'neo-dev']);
    expect(labels(siteTrail('/projects/7/sessions', names))).toEqual(['Projects', 'neo-dev', 'Sessions']);
    expect(labels(siteTrail('/projects/7/board', names))).toEqual(['Projects', 'neo-dev', 'Board']);
    expect(labels(siteTrail('/projects/7/custodian', names))).toEqual(['Projects', 'neo-dev', 'Custodian logs']);
    expect(labels(siteTrail('/projects/7/details', names))).toEqual(['Projects', 'neo-dev', 'Details']);
    expect(labels(siteTrail('/projects/7/workspaces', names))).toEqual(['Projects', 'neo-dev', 'Workspaces']);
  });

  it('puts the session last and the project session list above it', () => {
    const trail = siteTrail('/projects/7/sessions/abc', names);
    expect(labels(trail)).toEqual(['Projects', 'neo-dev', 'Sessions', 'gateway: health facts']);
    // Every crumb but the last is a way back up, and each goes exactly one level.
    expect(links(trail).slice(0, -1)).toEqual([
      '/projects',
      '/projects/$projectId',
      '/projects/$projectId/sessions',
    ]);
    expect(links(trail).at(-1)).toBeNull();
  });

  it('climbs a direct session to the global index, not to a project', () => {
    const trail = siteTrail('/sessions/abc', names);
    expect(labels(trail)).toEqual(['Sessions', 'gateway: health facts']);
    expect(links(trail)[0]).toBe('/sessions');
  });

  it('ignores trailing slashes, which the router accepts', () => {
    expect(labels(siteTrail('/projects/7/board/', names))).toEqual(['Projects', 'neo-dev', 'Board']);
    expect(labels(siteTrail('/projects/', names))).toEqual(['Projects']);
  });

  it('decodes an encoded id before asking for its name', () => {
    const asked: string[] = [];
    siteTrail('/projects/a%20b', {
      projectName: (id) => {
        asked.push(id);
        return 'spaced';
      },
    });
    expect(asked).toEqual(['a b']);
  });

  it('says "project"/"session" rather than an id the reader cannot use', () => {
    // A cold load: the project list is still in flight, so no name is known.
    expect(labels(siteTrail('/projects/7/board', {}))).toEqual(['Projects', 'project', 'Board']);
    expect(labels(siteTrail('/sessions/zzz', {}))).toEqual(['Sessions', 'session']);
  });

  it('falls back to the projects index for a section it does not know', () => {
    expect(labels(siteTrail('/nope/deeper', names))).toEqual(['Projects']);
  });

  it('treats the /fleet alias as machines', () => {
    expect(labels(siteTrail('/fleet', names))).toEqual(['Machines']);
  });
});

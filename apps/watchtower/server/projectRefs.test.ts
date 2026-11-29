// The store used to derive a project's id from its name (`p_etch`); it assigns an
// auto-increment id now, because the name is a label a person edits. This cache
// wrote the old ids down in two places — a session's project and a custodian
// question — so the store's `legacyId` is the bridge that moves them once.
//
// Runs against the scratch cache from `tests/preload.ts`, like every db-backed
// suite. What is worth pinning: the move is per project (a remap must not touch
// another project's rows), it carries the whole set of a project's rows, and the
// name snapshot follows a rename without inventing one.
import { beforeEach, describe, expect, test } from 'bun:test';
import { db, remapProjectId, renameProjectSnapshot } from './db';

function addSession(id: string, projectId: string | null, projectName: string | null): void {
  db.run(
    `INSERT INTO session (id, machine_id, state, project_id, project_name, created_at, last_seen)
     VALUES (?, 'local', 'running', ?, ?, ?, ?)`,
    [id, projectId, projectName, Date.now(), Date.now()],
  );
}

function addCustodianQuestion(projectId: string, question: string): void {
  db.run(
    `INSERT INTO custodian_log (project_id, preset, question, answer, error, model, machine, ms, asked_at)
     VALUES (?, 'state', ?, 'fine', NULL, 'commandcode/x', 'local', 10, ?)`,
    [projectId, question, Date.now()],
  );
}

describe('project references after the store renumbered its projects', () => {
  beforeEach(() => {
    // By the ids this suite owns, not by project: a row that has already been
    // moved (or has no project at all) must be cleared too, or the second run of
    // the suite collides with the first.
    db.run("DELETE FROM session WHERE id IN ('s1','s2','s3','s4','a1','a2')");
    db.run("DELETE FROM custodian_log WHERE project_id LIKE 'legacy-%' OR project_id LIKE '7'");
  });

  test('moves a project\'s sessions and questions onto the assigned id, and nothing else', () => {
    addSession('s1', 'legacy-one', 'one');
    addSession('s2', 'legacy-one', 'one');
    addSession('s3', 'legacy-other', 'other');
    addSession('s4', null, null);
    addCustodianQuestion('legacy-one', 'where does this stand?');

    expect(remapProjectId('legacy-one', '7')).toBe(3);

    const moved = db
      .query<{ project_id: string }, []>("SELECT project_id FROM session WHERE id = 's1'")
      .get();
    expect(moved?.project_id).toBe('7');
    // A different project's row is not the same id and is left where it was.
    const other = db
      .query<{ project_id: string }, []>("SELECT project_id FROM session WHERE id = 's3'")
      .get();
    expect(other?.project_id).toBe('legacy-other');
    // A direct session (no project) is not a project reference at all.
    const direct = db
      .query<{ project_id: string | null }, []>("SELECT project_id FROM session WHERE id = 's4'")
      .get();
    expect(direct?.project_id).toBeNull();
    expect(
      db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM custodian_log WHERE project_id = '7'").get()?.c,
    ).toBe(1);
  });

  test('is a no-op when the ids already agree, so a re-read cannot double-move', () => {
    addSession('s1', 'legacy-same', 'same');
    expect(remapProjectId('legacy-same', 'legacy-same')).toBe(0);
    expect(remapProjectId('', '7')).toBe(0);
    const row = db
      .query<{ project_id: string }, []>("SELECT project_id FROM session WHERE id = 's1'")
      .get();
    expect(row?.project_id).toBe('legacy-same');
  });

  test('a rename rewrites the session label snapshot, and only that project\'s rows', () => {
    addSession('a1', '7', 'old name');
    addSession('a2', '8', 'someone else');
    expect(renameProjectSnapshot('7', 'new name')).toBe(1);

    const rows = db
      .query<{ id: string; project_name: string }, []>("SELECT id, project_name FROM session WHERE id IN ('a1','a2') ORDER BY id")
      .all();
    expect(rows).toEqual([
      { id: 'a1', project_name: 'new name' },
      { id: 'a2', project_name: 'someone else' },
    ]);
  });
});

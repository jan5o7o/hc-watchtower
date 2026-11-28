// The custodian log: one row per question, newest first, and bounded.
//
// Runs against the scratch cache from `tests/preload.ts`, like every db-backed
// suite. What is worth pinning here is the *pruning* and the per-project split as
// much as the ordering: a history that only grows is a slow leak in a process
// that runs for months, and a prune that forgot `project_id` would delete another
// project's record while looking green on a single-project test.
import { beforeEach, describe, expect, test } from 'bun:test';
import { CUSTODIAN_LOG_KEEP, db, deleteCustodianLog, listCustodianLogs, recordCustodianLog } from './db';

const ask = (overrides: Partial<Parameters<typeof recordCustodianLog>[0]> = {}) =>
  recordCustodianLog({
    projectId: 'proj',
    preset: 'state',
    question: 'Where does this project stand?',
    answer: 'Fine.',
    error: null,
    model: 'commandcode/deepseek-v4-flash',
    machine: 'machine-b-hc',
    ms: 4_200,
    ...overrides,
  });

/**
 * A burst of writes in one transaction.
 *
 * Each `recordCustodianLog` commits (and so fsyncs); filling the table one row at
 * a time took seconds here, which says nothing about the code. Production records
 * one question per person's tap, so this is test-only shaping.
 */
function askMany(projectId: string, count: number, from = 1_000): void {
  db.run('BEGIN');
  try {
    for (let index = 0; index < count; index += 1) {
      ask({ projectId, question: `q${index}`, askedAt: from + index });
    }
    db.run('COMMIT');
  } catch (err) {
    db.run('ROLLBACK');
    throw err;
  }
}

describe('custodian log', () => {
  beforeEach(() => {
    db.run('DELETE FROM custodian_log');
  });

  test('reads newest first, whatever order the writes arrived in', () => {
    ask({ question: 'oldest', askedAt: 1_000 });
    ask({ question: 'newest', askedAt: 3_000 });
    ask({ question: 'middle', askedAt: 2_000 });

    expect(listCustodianLogs('proj').map((row) => row.question)).toEqual(['newest', 'middle', 'oldest']);
  });

  test('a failed run is kept, with the error and no answer', () => {
    const id = ask({ preset: 'free', question: 'anything?', answer: null, error: 'custodian failed: timeout', model: null });

    const [row] = listCustodianLogs('proj');
    expect(row?.id).toBe(id);
    expect(row?.answer).toBeNull();
    expect(row?.error).toBe('custodian failed: timeout');
    expect(row?.preset).toBe('free');
  });

  test('a project only reads its own answers', () => {
    ask({ projectId: 'one', question: 'for one', askedAt: 1_000 });
    ask({ projectId: 'two', question: 'for two', askedAt: 2_000 });

    expect(listCustodianLogs('one').map((row) => row.question)).toEqual(['for one']);
    expect(listCustodianLogs('two').map((row) => row.question)).toEqual(['for two']);
  });

  test('keeps the newest answers of a project and drops the rest', () => {
    askMany('proj', CUSTODIAN_LOG_KEEP + 5);

    const kept = listCustodianLogs('proj', CUSTODIAN_LOG_KEEP);
    expect(kept.length).toBe(CUSTODIAN_LOG_KEEP);
    // The oldest five are the ones gone; the newest write survives.
    expect(kept[0]?.question).toBe(`q${CUSTODIAN_LOG_KEEP + 4}`);
    expect(kept.at(-1)?.question).toBe('q5');
  });

  test('the prune is per project, so a busy project cannot erase a quiet one', () => {
    ask({ projectId: 'quiet', question: 'keep me', askedAt: 500 });
    askMany('busy', CUSTODIAN_LOG_KEEP + 3);

    expect(listCustodianLogs('quiet').map((row) => row.question)).toEqual(['keep me']);
    expect(listCustodianLogs('busy', CUSTODIAN_LOG_KEEP).length).toBe(CUSTODIAN_LOG_KEEP);
  });

  test('a limit is clamped, never zero rows by accident', () => {
    ask({ askedAt: 1_000 });
    ask({ askedAt: 2_000 });

    expect(listCustodianLogs('proj', 1).length).toBe(1);
    expect(listCustodianLogs('proj', 0).length).toBe(1);
    expect(listCustodianLogs('proj', 10_000).length).toBe(2);
  });

  test('one row can be removed, and only that one', () => {
    const oldest = ask({ question: 'oldest', askedAt: 1_000 });
    const newest = ask({ question: 'newest', askedAt: 2_000 });

    expect(deleteCustodianLog('proj', oldest)).toBe(true);
    expect(listCustodianLogs('proj').map((row) => row.question)).toEqual(['newest']);
    // The id is gone: asking again is not a second success to believe.
    expect(deleteCustodianLog('proj', oldest)).toBe(false);
    expect(deleteCustodianLog('proj', newest)).toBe(true);
    expect(listCustodianLogs('proj')).toEqual([]);
  });

  test('a removal is scoped by project, so a stale tab cannot delete another project\'s row', () => {
    // Every project id a page can address is in the URL, and a page left open on
    // one project could otherwise be used to drop another project's answer.
    const mine = ask({ projectId: 'one', question: 'for one', askedAt: 1_000 });

    expect(deleteCustodianLog('two', mine)).toBe(false);
    expect(listCustodianLogs('one').map((row) => row.question)).toEqual(['for one']);
    expect(deleteCustodianLog('one', mine)).toBe(true);
  });
});

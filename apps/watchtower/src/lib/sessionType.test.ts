// The type of a session row: agent, shell, or a card's run.
//
// The interesting case is the third: it is not a `kind` on the session row but
// a pointer from a card, so the rule has an order (task over kind) that must
// not depend on which read landed first.
import { describe, expect, test } from 'bun:test';
import { SESSION_TYPE_LABEL, sessionType } from './sessionType';

describe('sessionType', () => {
  test('a row with no kind is a pi session', () => {
    expect(sessionType({ id: 's1' })).toBe('pi');
    expect(sessionType({ id: 's1', kind: null })).toBe('pi');
  });

  test('the stored terminal kind is a shell', () => {
    expect(sessionType({ id: 's1', kind: 'terminal' })).toBe('terminal');
  });

  test('a kind this build does not know is still an agent, not a crash', () => {
    expect(sessionType({ id: 's1', kind: 'future-kind' })).toBe('pi');
  });

  test("a card's session id makes it a task", () => {
    expect(sessionType({ id: 's1', kind: 'pi' }, new Set(['s1']))).toBe('task');
    expect(sessionType({ id: 's1' }, new Set(['s1']))).toBe('task');
  });

  test('a task wins over the stored kind', () => {
    expect(sessionType({ id: 's1', kind: 'terminal' }, new Set(['s1']))).toBe('task');
  });

  test('another session in the set does not make this row a task', () => {
    expect(sessionType({ id: 's2', kind: 'terminal' }, new Set(['s1']))).toBe('terminal');
  });

  test('no cards read yet leaves every row its stored kind', () => {
    expect(sessionType({ id: 's1' }, null)).toBe('pi');
    expect(sessionType({ id: 's2', kind: 'terminal' }, new Set())).toBe('terminal');
  });

  test('every type has a label, because the icon is the only text in the row', () => {
    expect(Object.keys(SESSION_TYPE_LABEL).sort()).toEqual(['pi', 'task', 'terminal']);
    for (const label of Object.values(SESSION_TYPE_LABEL)) expect(label.length).toBeGreaterThan(0);
  });
});

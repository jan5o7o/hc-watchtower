// What a session row *is*, given what hc says about its terminal.
//
// The rule lives in `lifecycle.ts` because reconciliation is the only writer, but
// the decision itself is pure — so the branches that matter (a run that never
// started, a run that ended, a shell that exited) are pinned here without hc, a
// port or a cache.
//
// The one this exists for: a pi session on a Mac died 32 ms after it began with
// exit 127 (`/usr/bin/env: node: No such file or directory`), the row stayed
// `running` because reconcile reads `hc ls` without `--all` and a finished
// terminal is simply absent from that read — and the only thing a person saw was
// a terminal panel saying "attach failed".
import { describe, expect, test } from 'bun:test';

import { NO_SESSION_PATH_WARNING, settledRow, type TerminalFacts } from './lifecycle';

const live = (patch: Partial<TerminalFacts> = {}): TerminalFacts => ({
  state: 'live',
  exit_code: null,
  signal: null,
  turn: 0,
  ...patch,
});

const finished = (patch: Partial<TerminalFacts> = {}): TerminalFacts => ({
  state: 'finished',
  exit_code: 0,
  signal: null,
  turn: 0,
  ...patch,
});

describe('settledRow — a live terminal', () => {
  test('a fresh agent session is running, and has no transcript yet', () => {
    expect(settledRow({ kind: 'pi', session_path: null }, live())).toEqual({
      state: 'running',
      error: null,
    });
  });

  test('a live agent that ran without a transcript path says why', () => {
    expect(settledRow({ kind: 'pi', session_path: null }, live({ turn: 2 }))).toEqual({
      state: 'running',
      error: NO_SESSION_PATH_WARNING,
    });
  });

  test('a live agent with a path, and a shell at any turn, are quiet', () => {
    expect(settledRow({ kind: 'pi', session_path: '/x/s.jsonl' }, live({ turn: 2 })).error).toBeNull();
    expect(settledRow({ kind: 'terminal', session_path: null }, live({ turn: 5 }))).toEqual({
      state: 'running',
      error: null,
    });
  });
});

describe('settledRow — a finished terminal', () => {
  test('an agent that could not start is failed, with the exit code', () => {
    expect(settledRow({ kind: 'pi', session_path: null }, finished({ exit_code: 127 }))).toEqual({
      state: 'failed',
      error: 'the agent process exited with code 127 before its first turn (it could not start)',
    });
  });

  test('an agent that ran and then failed says so, without the "never started" clause', () => {
    expect(settledRow({ kind: 'pi', session_path: '/x/s.jsonl' }, finished({ exit_code: 2, turn: 4 }))).toEqual({
      state: 'failed',
      error: 'the agent process exited with code 2',
    });
  });

  test('a kill is a failure, and names the signal', () => {
    expect(settledRow({ kind: 'pi', session_path: '/x/s.jsonl' }, finished({ exit_code: null, signal: 9, turn: 3 }))).toEqual({
      state: 'failed',
      error: 'the agent process was killed by signal 9',
    });
  });

  test('an agent that exited by itself is a record, not a failure', () => {
    expect(settledRow({ kind: 'pi', session_path: '/x/s.jsonl' }, finished({ turn: 3 }))).toEqual({
      state: 'closed',
      error: null,
    });
  });

  test('a shell that exits is a shell that exits — even non-zero', () => {
    expect(settledRow({ kind: 'terminal', session_path: null }, finished({ exit_code: 1 }))).toEqual({
      state: 'closed',
      error: null,
    });
    expect(settledRow({ kind: 'terminal', session_path: null }, finished({ exit_code: null, signal: 15 }))).toEqual({
      state: 'closed',
      error: null,
    });
  });

  test('a row written before `kind` existed is treated as an agent', () => {
    expect(settledRow({ session_path: null }, finished({ exit_code: 127 })).state).toBe('failed');
  });
});

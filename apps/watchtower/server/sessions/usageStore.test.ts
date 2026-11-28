// A run's cost, kept where the next read can find it.
//
// The point of this file is not the arithmetic (`usage.test.ts` pins that): it is
// *when* a transcript is read again. A board polls every few seconds and every
// finished card asks what its run cost, so a wrong cache is either a wrong bill
// or a remote file read per poll. The rule is hc's turn counter — a turn's totals
// are final — plus the fact that a closed run never changes at all.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { db } from '../db';
import { recordSessionUsage, sessionRowForApi, sessionUsage } from './lifecycle';

let dir: string;
let path: string;

function transcript(input: number, output: number, cost: number): string {
  return [
    JSON.stringify({ type: 'session', cwd: dir }),
    JSON.stringify({ type: 'model_change', provider: 'commandcode', modelId: 'deepseek/v4' }),
    JSON.stringify({
      type: 'message',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'ok' }],
        usage: { input, output, reasoning: 0, totalTokens: input + output, cost: { total: cost } },
      },
    }),
  ].join('\n');
}

let counter = 0;

function session(state = 'running', kind = 'pi'): string {
  // Unique per run, not just per file: the cache under test is a real database
  // that outlives one `bun test` invocation, and a reused id would collide.
  const id = `usage-test-${crypto.randomUUID()}-${++counter}`;
  db.run(
    `INSERT INTO session (id, machine_id, kind, state, created_at, last_seen, session_path)
     VALUES (?, 'local', ?, ?, ?, ?, ?)`,
    [id, kind, state, Date.now(), Date.now(), path],
  );
  return id;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'watchtower-usage-'));
  path = join(dir, 'session.jsonl');
  writeFileSync(path, transcript(1_000, 100, 0.001));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('sessionUsage', () => {
  it('reads the transcript once per turn', async () => {
    const id = session();
    const first = await sessionUsage(id, { turn: 2 });
    expect(first?.totalTokens).toBe(1_100);
    expect(first?.costUsd).toBeCloseTo(0.001, 6);

    // The same turn: a board poll must not read the file again. The file is
    // changed underneath, so a re-read would show up as a different total.
    writeFileSync(path, transcript(9_000, 900, 0.009));
    const again = await sessionUsage(id, { turn: 2 });
    expect(again?.totalTokens).toBe(1_100);

    // A new turn is a new question — and the new answer.
    const next = await sessionUsage(id, { turn: 3 });
    expect(next?.totalTokens).toBe(9_900);
  });

  it('never re-reads a closed run: its file is final', async () => {
    const id = session();
    await sessionUsage(id, { turn: 2 });
    db.run("UPDATE session SET state = 'closed' WHERE id = ?", [id]);
    writeFileSync(path, transcript(50_000, 5_000, 0.5));
    // Even with a turn that does not match and `state` closed, the record stands.
    const afterClose = await sessionUsage(id, { turn: 9 });
    expect(afterClose?.totalTokens).toBe(1_100);
    // A forced refresh is the one way to ask again — `closeSession` does exactly
    // that, so the last turn's totals are the recorded ones.
    const refreshed = await sessionUsage(id, { turn: 9, refresh: true });
    expect(refreshed?.totalTokens).toBe(55_000);
  });

  it('answers null for a shell, by construction', async () => {
    const id = session('running', 'terminal');
    expect(await sessionUsage(id)).toBeNull();
  });

  it('keeps the last record when the file has gone', async () => {
    const id = session();
    await sessionUsage(id, { turn: 2 });
    rmSync(path);
    const after = await sessionUsage(id, { turn: 5 });
    // Yesterday's answer is worth more than none, and the row says when it was read.
    expect(after?.totalTokens).toBe(1_100);
  });

  it('answers null when nothing was ever recorded and nothing can be read', async () => {
    const id = session();
    rmSync(path);
    expect(await sessionUsage(id, { turn: 1 })).toBeNull();
  });
});

describe('sessionRowForApi', () => {
  it('serves the parsed record and hides the storage columns', () => {
    const id = session();
    recordSessionUsage(
      id,
      {
        model: 'commandcode/deepseek/v4',
        models: ['commandcode/deepseek/v4'],
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 15,
        costUsd: 0.0001,
        estimated: true,
        messages: 1,
        readAt: Date.now(),
      },
      4,
    );
    const row = db.query<Record<string, unknown>, [string]>('SELECT * FROM session WHERE id = ?').get(id)!;
    const view = sessionRowForApi(row as never) as unknown as Record<string, unknown>;
    expect((view.usage as { totalTokens: number }).totalTokens).toBe(15);
    expect(view.usage_json).toBeUndefined();
    expect(view.usage_at).toBeUndefined();
    expect(view.usage_turn).toBeUndefined();
    expect(view.id).toBe(id);
  });

  it('serves null for a row with no record, never a zeroed one', () => {
    const id = session();
    const row = db.query<Record<string, unknown>, [string]>('SELECT * FROM session WHERE id = ?').get(id)!;
    const view = sessionRowForApi(row as never) as unknown as Record<string, unknown>;
    expect(view.usage).toBeNull();
  });
});

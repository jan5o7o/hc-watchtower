import { describe, expect, it } from 'bun:test';
import { toSessionSummary } from './useSessionsSummary';

describe('toSessionSummary', () => {
  it('keeps the fields the ranking reads', () => {
    const row = toSessionSummary({
      id: 's1',
      project_id: 'proj',
      machine_id: 'local',
      state: 'running',
      last_seen: 42,
      created_at: 7,
      // Extra fields the full record carries are not needed here.
      session_path: '/x.jsonl',
    });
    expect(row).toEqual({
      id: 's1',
      project_id: 'proj',
      machine_id: 'local',
      agent_name: null,
      title: null,
      kind: null,
      state: 'running',
      last_seen: 42,
      created_at: 7,
      // No cost was recorded for this run — which is not the same as a free one.
      usage: null,
    });
  });

  it('treats a direct session as belonging to no project', () => {
    expect(toSessionSummary({ id: 's2', project_id: null })?.project_id).toBeNull();
  });

  it('carries the run\'s recorded cost when the gateway sends one', () => {
    const usage = {
      model: 'commandcode/deepseek/v4',
      models: ['commandcode/deepseek/v4'],
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 120,
      costUsd: 0.0002,
      estimated: true,
      messages: 1,
      readAt: 5,
    };
    expect(toSessionSummary({ id: 's4', usage })?.usage?.totalTokens).toBe(120);
    // A shape that cannot be drawn as a cost reads as no record, never as zero.
    expect(toSessionSummary({ id: 's5', usage: { totalTokens: 5 } })?.usage).toBeNull();
  });

  it('degrades rather than throws on an older gateway', () => {
    const row = toSessionSummary({ id: 's3' });
    expect(row).toMatchObject({ state: 'unknown', last_seen: null, created_at: null });
  });

  it('drops a row with no id, because there is nothing to key it by', () => {
    expect(toSessionSummary({ project_id: 'proj' })).toBeNull();
    expect(toSessionSummary(null)).toBeNull();
    expect(toSessionSummary([])).toBeNull();
  });
});

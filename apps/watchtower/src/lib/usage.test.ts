// The words a cost line uses.
//
// What is pinned here is the part that reads as a fact: a tiny cost must never
// round to `$0` (that says "free"), and a token count must be comparable at a
// glance (`12.3k`) without pretending to be exact. Everything else is shape.
import { describe, expect, it } from 'bun:test';
import {
  costLabel,
  tokenCount,
  usageBreakdown,
  usageCostLabel,
  usageDetail,
  usageModelLabel,
  usageOf,
  usageSummary,
  type RunUsage,
} from './usage';

function usage(overrides: Partial<RunUsage> = {}): RunUsage {
  return {
    model: 'deepseek/deepseek-v4.1-flash',
    models: ['deepseek/deepseek-v4.1-flash'],
    inputTokens: 6572,
    outputTokens: 769,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 730,
    totalTokens: 7341,
    costUsd: 0.0014472,
    estimated: true,
    messages: 2,
    readAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe('tokenCount', () => {
  it('keeps small counts exact and shortens large ones', () => {
    expect(tokenCount(0)).toBe('0');
    expect(tokenCount(950)).toBe('950');
    expect(tokenCount(1_000)).toBe('1k');
    expect(tokenCount(7_341)).toBe('7.3k');
    expect(tokenCount(12_345)).toBe('12.3k');
    expect(tokenCount(68_000)).toBe('68k');
    expect(tokenCount(123_456)).toBe('123k');
    expect(tokenCount(1_234_567)).toBe('1.2M');
  });

  it('never reports a negative or silly count', () => {
    expect(tokenCount(-5)).toBe('0');
    expect(tokenCount(Number.NaN)).toBe('0');
  });
});

describe('costLabel', () => {
  it('never rounds a real cost down to free', () => {
    expect(costLabel(0)).toBe('$0');
    // A single cheap turn: four decimals, not `$0.00`.
    expect(costLabel(0.0014472)).toBe('$0.0014');
    expect(costLabel(0.00049)).toBe('$0.0005');
    // Below a tenth of a cent, say it is a bound rather than invent zeros.
    expect(costLabel(0.000012)).toBe('<$0.0001');
  });

  it('grows the unit with the amount', () => {
    expect(costLabel(0.0123)).toBe('$0.012');
    expect(costLabel(0.42)).toBe('$0.420');
    expect(costLabel(12.3456)).toBe('$12.35');
  });
});

describe('usageCostLabel', () => {
  it('marks an estimate and leaves a reported cost plain', () => {
    expect(usageCostLabel(usage())).toBe('~$0.0014');
    expect(usageCostLabel(usage({ estimated: false }))).toBe('$0.0014');
  });

  it('does not stack the marker on a bound', () => {
    expect(usageCostLabel(usage({ costUsd: 0.00001 }))).toBe('<$0.0001');
  });

  it('answers null when there is no record', () => {
    expect(usageCostLabel(null)).toBeNull();
  });
});

describe('usageSummary and usageBreakdown', () => {
  it('says tokens and money in one line', () => {
    expect(usageSummary(usage())).toBe('7.3k tok · ~$0.0014');
    expect(usageSummary(null)).toBeNull();
  });

  it('splits the total into what a bill is compared against', () => {
    expect(usageBreakdown(usage())).toBe('in 6.6k · out 769 · reasoning 730');
    // Zeros are noise, so only the parts that happened are named.
    expect(usageBreakdown(usage({ reasoningTokens: 0 }))).toBe('in 6.6k · out 769');
    expect(
      usageBreakdown(usage({ cacheReadTokens: 1000, cacheWriteTokens: 20, reasoningTokens: 0 })),
    ).toBe('in 6.6k · out 769 · cache read 1k · cache write 20');
  });
});

describe('usageModelLabel', () => {
  it('names the tail of the id, and counts a run that switched', () => {
    expect(usageModelLabel(usage())).toBe('deepseek-v4.1-flash');
    expect(usageModelLabel(usage({ models: ['a/one', 'b/two'] }))).toBe('2 models');
    expect(usageModelLabel(usage({ model: null, models: [] }))).toBeNull();
  });
});

describe('usageDetail', () => {
  it('carries everything a hover can say', () => {
    const detail = usageDetail(usage()) ?? '';
    expect(detail).toContain('deepseek/deepseek-v4.1-flash');
    expect(detail).toContain('7341 tokens');
    expect(detail).toContain('estimated from the price list');
    expect(detail).toContain('2 messages');
    expect(detail).toContain('measured');
  });

  it('names a run with no recorded model instead of leaving a gap', () => {
    expect(usageDetail(usage({ model: null, models: [] }))).toContain('no model was recorded');
  });
});

describe('usageOf', () => {
  it('reads a recorded record', () => {
    const parsed = usageOf(JSON.parse(JSON.stringify(usage())));
    expect(parsed?.totalTokens).toBe(7341);
    expect(parsed?.costUsd).toBeCloseTo(0.0014472, 6);
    expect(parsed?.estimated).toBe(true);
  });

  it('refuses anything that cannot be drawn as a cost', () => {
    expect(usageOf(null)).toBeNull();
    expect(usageOf(undefined)).toBeNull();
    expect(usageOf('usage')).toBeNull();
    expect(usageOf([])).toBeNull();
    // A half record: the two facts every surface draws are required.
    expect(usageOf({ totalTokens: 10 })).toBeNull();
    expect(usageOf({ costUsd: 0.1 })).toBeNull();
  });

  it('fills a missing model from the model list', () => {
    const parsed = usageOf({ totalTokens: 10, costUsd: 0, models: ['openrouter/free'] });
    expect(parsed?.model).toBe('openrouter/free');
    expect(parsed?.estimated).toBe(true);
  });

  it('treats a missing estimated flag as an estimate, never as a reported price', () => {
    expect(usageOf({ totalTokens: 10, costUsd: 0.2 })?.estimated).toBe(true);
    expect(usageOf({ totalTokens: 10, costUsd: 0.2, estimated: false })?.estimated).toBe(false);
  });
});

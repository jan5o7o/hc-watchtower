// What a run cost, read from pi's own transcript.
//
// The numbers here are the feature: a wrong sum is a wrong bill, and a `null`
// where there should be a number is a card that says nothing. The corpus below
// is the shape pi actually writes (measured on pi 1.x: `usage` rides on each
// completed assistant message, `model_change` sits at the top of the file), and
// `parseStoredUsage` is pinned on the rule that "no record" must survive a round
// trip through JSON without becoming zero.
import { describe, expect, it } from 'bun:test';
import { normaliseUsage, parseStoredUsage, usageFromTranscript } from './usage';

const SESSION = JSON.stringify({
  type: 'session',
  version: 3,
  id: 'abc',
  timestamp: '2026-11-08T03:07:59.694Z',
  cwd: '/home/x/app',
});

const MODEL = JSON.stringify({
  type: 'model_change',
  id: 'm1',
  parentId: null,
  timestamp: '2026-11-08T03:08:03.406Z',
  provider: 'commandcode',
  modelId: 'deepseek/deepseek-v4.1-flash',
});

function assistant(usage: Record<string, unknown>, content = 'hello'): string {
  return JSON.stringify({
    type: 'message',
    id: `a${Math.random().toString(36).slice(2, 8)}`,
    parentId: null,
    timestamp: '2026-11-08T03:08:04.000Z',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: content }],
      usage,
    },
  });
}

const USAGE_A = {
  input: 6572,
  output: 769,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 730,
  totalTokens: 7341,
  cost: {
    input: 0.0009858,
    output: 0.0004614,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0.0014472,
    totalFromProvider: false,
  },
};

const USAGE_B = {
  input: 9000,
  output: 1000,
  cacheRead: 4000,
  cacheWrite: 500,
  reasoning: 100,
  totalTokens: 10000,
  cost: { total: 0.0005, totalFromProvider: true },
};

describe('usageFromTranscript', () => {
  it('sums every completed turn', () => {
    const usage = usageFromTranscript([SESSION, MODEL, assistant(USAGE_A), assistant(USAGE_B)].join('\n'));
    expect(usage).not.toBeNull();
    expect(usage!.inputTokens).toBe(15_572);
    expect(usage!.outputTokens).toBe(1_769);
    expect(usage!.cacheReadTokens).toBe(4_000);
    expect(usage!.cacheWriteTokens).toBe(500);
    expect(usage!.reasoningTokens).toBe(830);
    expect(usage!.totalTokens).toBe(17_341);
    expect(usage!.costUsd).toBeCloseTo(0.0019472, 7);
    expect(usage!.messages).toBe(2);
    expect(usage!.model).toBe('commandcode/deepseek/deepseek-v4.1-flash');
    expect(usage!.models).toEqual(['commandcode/deepseek/deepseek-v4.1-flash']);
  });

  it('calls the sum an estimate if any turn was priced from a list', () => {
    // One provider-reported and one computed cost: the *sum* is still not a
    // provider figure, so the label has to say estimated.
    const mixed = usageFromTranscript([MODEL, assistant(USAGE_A), assistant(USAGE_B)].join('\n'));
    expect(mixed!.estimated).toBe(true);
    // Every turn reported by the provider is not an estimate.
    const reported = usageFromTranscript([MODEL, assistant(USAGE_B)].join('\n'));
    expect(reported!.estimated).toBe(false);
  });

  it('keeps every model a run switched through, and names the last', () => {
    const switched = [
      MODEL,
      assistant(USAGE_A),
      JSON.stringify({
        type: 'model_change',
        provider: 'openrouter',
        modelId: 'nvidia/nemotron',
      }),
      assistant(USAGE_A),
    ].join('\n');
    const usage = usageFromTranscript(switched);
    expect(usage!.models).toEqual(['commandcode/deepseek/deepseek-v4.1-flash', 'openrouter/nvidia/nemotron']);
    expect(usage!.model).toBe('openrouter/nvidia/nemotron');
  });

  it('answers null when no turn recorded usage', () => {
    expect(usageFromTranscript(SESSION)).toBeNull();
    expect(
      usageFromTranscript(
        JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }),
      ),
    ).toBeNull();
  });

  it('survives a half-written last line and a malformed message', () => {
    const usage = usageFromTranscript(
      [SESSION, MODEL, assistant(USAGE_A), '{"type":"message","message":', ''].join('\n'),
    );
    expect(usage!.messages).toBe(1);
    expect(usage!.totalTokens).toBe(7_341);
  });

  it('computes a total when pi did not report one', () => {
    const usage = usageFromTranscript(
      [MODEL, assistant({ input: 100, output: 50, cost: { total: 0.001 } })].join('\n'),
    );
    expect(usage!.totalTokens).toBe(150);
  });

  it('ignores a user message that happens to carry usage', () => {
    const bogus = JSON.stringify({
      type: 'message',
      message: { role: 'user', content: 'x', usage: USAGE_A },
    });
    expect(usageFromTranscript([MODEL, bogus].join('\n'))).toBeNull();
  });
});

describe('parseStoredUsage', () => {
  it('reads a record this build wrote', () => {
    const written = usageFromTranscript([MODEL, assistant(USAGE_A)].join('\n'))!;
    const read = parseStoredUsage(JSON.stringify(written));
    expect(read?.totalTokens).toBe(7_341);
    expect(read?.costUsd).toBeCloseTo(0.0014472, 7);
  });

  it('keeps "no record" as null, never as zero', () => {
    expect(parseStoredUsage(null)).toBeNull();
    expect(parseStoredUsage('')).toBeNull();
    expect(parseStoredUsage('not json')).toBeNull();
    expect(parseStoredUsage('{"totalTokens":10}')).toBeNull();
  });
});

describe('normaliseUsage', () => {
  it('turns missing numeric fields into zeros rather than NaN', () => {
    const value = normaliseUsage({ totalTokens: 12, costUsd: 0.5 });
    expect(value!.inputTokens).toBe(0);
    expect(value!.messages).toBe(0);
    expect(value!.models).toEqual([]);
    expect(value!.model).toBeNull();
  });
});

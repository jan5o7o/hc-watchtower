// What pi actually said, out of `--mode json`.
//
// The case this exists for is the machine-b custodian outage: pi could not resolve
// the provider's host, answered `stopReason: "error"` with empty content, retried
// three times and exited 0. Without the error line the gateway could only say
// "custodian returned nothing" — true, and useless. These cases pin the reader's
// three answers (text, error, unparsed) and the retry order.
import { describe, expect, test } from 'bun:test';
import { readPiReply } from './custodian';

const line = (event: unknown) => JSON.stringify(event);

const assistant = (overrides: Record<string, unknown> = {}) => ({
  type: 'message_end',
  message: {
    role: 'assistant',
    content: [{ type: 'text', text: 'the board has three cards' }],
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    stopReason: 'stop',
    ...overrides,
  },
});

const failed = (errorMessage: string) =>
  assistant({ content: [], stopReason: 'error', errorMessage });

describe('readPiReply', () => {
  test('takes the last assistant message, and its provider/model', () => {
    const reply = readPiReply(
      [
        line({ type: 'session', id: 'x' }),
        line(assistant({ content: [{ type: 'text', text: 'first' }] })),
        line(assistant({ content: [{ type: 'text', text: 'second' }] })),
      ].join('\n'),
    );
    expect(reply.text).toBe('second');
    expect(reply.provider).toBe('commandcode');
    expect(reply.model).toBe('deepseek/deepseek-v4.1-flash');
    expect(reply.error).toBeNull();
    expect(reply.parsed).toBe(true);
  });

  test('carries the failure a reply *is*, instead of an empty answer', () => {
    const reply = readPiReply(
      [line(failed('Connection error.: getaddrinfo ENOTFOUND api.commandcode.ai')), line(failed('same'))].join('\n'),
    );
    expect(reply.text).toBe('');
    expect(reply.error).toBe('same');
  });

  test('a retry that succeeds clears the earlier error', () => {
    const reply = readPiReply([line(failed('ENOTFOUND')), line(assistant())].join('\n'));
    expect(reply.text).toBe('the board has three cards');
    expect(reply.error).toBeNull();
  });

  test('a reply after a successful turn is not a failure just because it said stop', () => {
    const reply = readPiReply([line(assistant()), line(assistant({ stopReason: 'stop' }))].join('\n'));
    expect(reply.error).toBeNull();
  });

  test('stdout that is not JSON at all is the answer, as an older pi wrote it', () => {
    const reply = readPiReply('plain text answer\n');
    expect(reply.parsed).toBe(false);
    expect(reply.text).toBe('');
    expect(reply.error).toBeNull();
  });

  test('a user message is not mistaken for an answer', () => {
    const reply = readPiReply(
      line({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: 'the question' }] } }),
    );
    expect(reply.text).toBe('');
  });
});

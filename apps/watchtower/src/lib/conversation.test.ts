import { expect, it } from 'bun:test';
import { orderConversation, type PendingMessage } from './conversation';

const pending = (id: string, sentAt: number): PendingMessage => ({ id, text: id, sentAt });

const shape = (rows: ReturnType<typeof orderConversation>) =>
  rows.map((row) =>
    row.kind === 'item' ? `i${row.index}` : row.kind === 'pending' ? `p:${row.message.id}` : `t:${row.key}`,
  );

it('keeps transcript order and appends a pending message when no turn is running', () => {
  expect(shape(orderConversation({ itemIds: ['a', 'b'], pending: [pending('x', 10)] }))).toEqual(['i0', 'i1', 'p:x']);
});

it('puts turns that existed before the send above the messages, and the reply below', () => {
  expect(
    shape(
      orderConversation({
        itemIds: ['u1'],
        above: [{ key: 'pinned', startedAt: 100 }],
        pending: [pending('new', 200)],
        below: [{ key: 'live', startedAt: 300 }],
      }),
    ),
  ).toEqual(['i0', 't:pinned', 'p:new', 't:live']);
});

it('keeps the reply below the message even when its turn is already known', () => {
  // The reported flicker in list form: the phase line never crosses the message.
  expect(
    shape(
      orderConversation({
        itemIds: [],
        above: [],
        pending: [pending('new', 200)],
        below: [{ key: 'live', startedAt: 210 }],
      }),
    ),
  ).toEqual(['p:new', 't:live']);
});

it('orders several pending messages as they were typed', () => {
  expect(
    shape(
      orderConversation({
        itemIds: [],
        pending: [pending('second', 300), pending('first', 100)],
        below: [{ key: 'live', startedAt: Number.POSITIVE_INFINITY }],
      }),
    ),
  ).toEqual(['p:first', 'p:second', 't:live']);
});

it('does not reorder or drop transcript items', () => {
  const rows = orderConversation({ itemIds: ['u1', 'a1', 'u2'], pending: [] });
  expect(shape(rows)).toEqual(['i0', 'i1', 'i2']);
  expect(rows.every((row) => row.kind === 'item')).toBe(true);
});

// Frame codec tests — no core, no child process.
//
//   bun test server/terminal/live.test.ts
//
// The property under test is that a frame can be cut anywhere, because stdout
// hands us whatever the pipe had ready: half a header, half a payload, or six
// frames at once. A decoder that only works on aligned reads does not crash —
// it silently drops bytes and the terminal looks frozen.
import { describe, expect, test } from 'bun:test';
import {
  FRAME,
  FrameError,
  HEADER_BYTES,
  MAX_PAYLOAD,
  STREAM_HISTORY,
  attachParams,
  decodeFrames,
  encodeCredit,
  encodeData,
  encodeFocus,
  encodeFrame,
  encodeResize,
} from './live';

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);
const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const str = (u: Uint8Array): string => new TextDecoder().decode(u);

function frameHeader(channel: number, kind: number, length: number): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES);
  const view = new DataView(out.buffer);
  view.setUint32(0, channel, true);
  view.setUint8(4, kind);
  view.setUint32(5, length, true);
  return out;
}

describe('encodeFrame', () => {
  test('header is channel u32 LE, kind u8, len u32 LE', () => {
    const encoded = encodeFrame(0x01020304, FRAME.RESIZE, bytes(0xaa, 0xbb));
    expect(Array.from(encoded)).toEqual([
      0x04, 0x03, 0x02, 0x01, // channel
      FRAME.RESIZE, // kind
      0x02, 0x00, 0x00, 0x00, // length
      0xaa, 0xbb, // payload
    ]);
  });

  test('empty payload is header-only and round-trips', () => {
    const encoded = encodeFrame(7, FRAME.CLOSE);
    expect(encoded.length).toBe(HEADER_BYTES);
    const { frames, rest } = decodeFrames(encoded);
    expect(rest.length).toBe(0);
    expect(frames.length).toBe(1);
    expect(frames[0]).toMatchObject({ channel: 7, kind: FRAME.CLOSE });
    expect(frames[0].payload.length).toBe(0);
  });

  test('payload over the maximum is refused', () => {
    expect(() => encodeFrame(0, FRAME.DATA, new Uint8Array(MAX_PAYLOAD + 1))).toThrow(FrameError);
  });
});

describe('decodeFrames', () => {
  test('one chunk holding several frames yields all of them in order', () => {
    const chunk = new Uint8Array([
      ...encodeData(3, text('hello')),
      ...encodeCredit(3, 5),
      ...encodeFocus(3, true),
    ]);
    const { frames, rest } = decodeFrames(chunk);
    expect(rest.length).toBe(0);
    expect(frames.map((f) => [f.channel, f.kind])).toEqual([
      [3, FRAME.DATA],
      [3, FRAME.CREDIT],
      [3, FRAME.FOCUS],
    ]);
    expect(str(frames[0].payload)).toBe('hello');
    expect(Array.from(frames[1].payload)).toEqual([5, 0, 0, 0]);
    expect(Array.from(frames[2].payload)).toEqual([1]);
  });

  test('a frame split across two chunks decodes once the second half arrives', () => {
    const whole = encodeData(4, text('live-bridge-ok'));
    const first = whole.subarray(0, 6);
    const second = whole.subarray(6);

    const a = decodeFrames(first);
    expect(a.frames.length).toBe(0);
    expect(a.rest.length).toBe(6);

    const b = decodeFrames(new Uint8Array([...a.rest, ...second]));
    expect(b.frames.length).toBe(1);
    expect(b.rest.length).toBe(0);
    expect(b.frames[0].channel).toBe(4);
    expect(str(b.frames[0].payload)).toBe('live-bridge-ok');
  });

  test('a frame cut in the middle of the header is held whole', () => {
    const whole = encodeResize(9, 120, 40);
    // Byte 4 is the kind, byte 5 the start of the length: the worst cut.
    for (const cut of [1, 4, 5, 8]) {
      const a = decodeFrames(whole.subarray(0, cut));
      expect(a.frames.length).toBe(0);
      expect(a.rest.length).toBe(cut);
      const b = decodeFrames(new Uint8Array([...a.rest, ...whole.subarray(cut)]));
      expect(b.frames.length).toBe(1);
      expect(b.frames[0].kind).toBe(FRAME.RESIZE);
      expect(Array.from(b.frames[0].payload)).toEqual([120, 0, 40, 0]);
    }
  });

  test('a zero-length payload in the middle of a run does not stall the parser', () => {
    const chunk = new Uint8Array([
      ...encodeFrame(1, FRAME.DATA),
      ...encodeData(1, text('after')),
    ]);
    const { frames, rest } = decodeFrames(chunk);
    expect(rest.length).toBe(0);
    expect(frames.length).toBe(2);
    expect(frames[0].payload.length).toBe(0);
    expect(str(frames[1].payload)).toBe('after');
  });

  test('a trailing partial frame leaves exactly the unconsumed bytes', () => {
    const complete = encodeData(2, text('abc'));
    const partial = encodeData(2, text('defgh')).subarray(0, HEADER_BYTES + 2);
    const { frames, rest } = decodeFrames(new Uint8Array([...complete, ...partial]));
    expect(frames.length).toBe(1);
    expect(str(frames[0].payload)).toBe('abc');
    expect(rest.length).toBe(HEADER_BYTES + 2);
  });

  test('a header claiming more than the maximum is an error, not a wait', () => {
    const header = new Uint8Array(frameHeader(0, FRAME.DATA, MAX_PAYLOAD + 1));
    expect(() => decodeFrames(header)).toThrow(FrameError);
  });

  test('byte-by-byte delivery still reassembles the frame', () => {
    const whole = encodeData(5, text('chunky'));
    let buffer = new Uint8Array(0);
    const payloads: string[] = [];
    for (const byte of whole) {
      buffer = new Uint8Array([...buffer, byte]);
      const { frames, rest } = decodeFrames(buffer);
      buffer = new Uint8Array(rest);
      for (const f of frames) payloads.push(str(f.payload));
    }
    expect(payloads).toEqual(['chunky']);
    expect(buffer.length).toBe(0);
  });

  test('payload slices are copies, not views into the read buffer', () => {
    const chunk = encodeData(2, text('reuse'));
    const { frames } = decodeFrames(chunk);
    chunk.fill(0);
    expect(str(frames[0].payload)).toBe('reuse');
  });
});

describe('attachParams', () => {
  test('the size travels: the core requires cols and rows', () => {
    expect(attachParams({ terminal: 't7' }, 52, 32)).toMatchObject({ terminal: 't7', cols: 52, rows: 32 });
  });

  test('history is asked for by default, because 0 is an unscrollable panel', () => {
    // `terminal.attach` sends no scrollback unless it is asked for, and a
    // panel with nothing above the screen is the bug this default fixes.
    expect(attachParams({ terminal: 't7' }, 80, 24).history).toBe(STREAM_HISTORY);
    expect(STREAM_HISTORY).toBeGreaterThan(0);
  });

  test('an explicit history is passed through, zero included', () => {
    expect(attachParams({ terminal: 't7', history: 200 }, 80, 24).history).toBe(200);
    // A caller that wants only the screen means it: `|| STREAM_HISTORY` would
    // have turned this into a thousand lines.
    expect(attachParams({ terminal: 't7', history: 0 }, 80, 24).history).toBe(0);
  });
});

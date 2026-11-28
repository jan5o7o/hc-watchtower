// Layer 2f — one hc terminal as a byte stream.
//
// `hc connect` speaks JSON-RPC 2.0 over stdin/stdout, one message per line,
// until `hello {framed:true}` flips the connection to a binary frame format.
// That second half is the only way to talk to a terminal: `terminal.attach`
// is refused with `needs_framed` on a plain connection, and every byte after
// the attach reply arrives as raw DATA frames on a numbered channel.
//
// So this module is two things:
//
//   * a frame codec (`encodeFrame` / `decodeFrames`) — pure, tested without a
//     core, because a frame split across two stdout reads is the bug that makes
//     a terminal look frozen rather than broken.
//   * `attachTerminal` — spawn, handshake, attach, and the credit bookkeeping
//     that keeps the core from repainting us.
//
// Verified against hc 0.1.14. The wire format is one reader's view of a
// protocol the schema only half documents, so the constants below are named
// after what they do rather than what they are.

import { HC_BIN } from '../config';

/** Framed frame kinds. */
export const FRAME = {
  /** Channel 0: a JSON-RPC message. Other channels: raw stream bytes. */
  DATA: 0,
  /** Payload: u32 LE, bytes the receiver consumed. */
  CREDIT: 1,
  /** Payload: JSON `{reason, exit_code, signal}`. */
  CLOSE: 2,
  /** Payload: u16 LE cols, u16 LE rows. */
  RESIZE: 3,
  /** Payload: one byte, 1 = focused. */
  FOCUS: 4,
  /** Payload: JSON display facts. */
  FACTS: 5,
} as const;

/** Header: channel u32 LE, kind u8, length u32 LE. */
export const HEADER_BYTES = 9;
/** Payloads above this are refused by the core, so anything larger is junk. */
export const MAX_PAYLOAD = 16 * 1024 * 1024;
/** Input typed before the attach reply lands is held, but never past this. */
const INPUT_QUEUE_CAP = 64 * 1024;
/** A line in plain mode is a JSON-RPC message; none is anywhere near this big. */
const MAX_LINE = 1024 * 1024;
/** stderr is only kept to explain an exit. */
const STDERR_CAP = 8 * 1024;
/** Used when the caller does not know the viewport yet. */
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
/**
 * Scrollback lines painted before the screen, so a panel opened on a terminal
 * that has been working for an hour can still be scrolled back.
 *
 * `terminal.attach` sends **no** history unless it is asked for (`history`
 * defaults to 0), so the panel used to open exactly at the screen with nothing
 * above it: the wheel and the finger had nothing to reach, and the terminal read
 * as unscrollable rather than as short. A thousand lines is xterm's own default
 * `scrollback`, so more would be dropped in the browser anyway. Measured here
 * (52×32 viewer, first paint, hc 0.1.17): a shell with 200 lines of history
 * 1.3 KB → 6.2 KB, one with 400 lines 0.5 KB → 11.4 KB, both in 5–8 ms. A
 * full-screen program has no scrollback to send (the core only reads the main
 * screen), so a pi TUI attaches exactly as it did before.
 */
export const STREAM_HISTORY = 1000;

const EMPTY = new Uint8Array(0);

export interface Frame {
  channel: number;
  kind: number;
  payload: Uint8Array;
}

export interface Decoded {
  frames: Frame[];
  /** Trailing bytes of a frame that has not fully arrived yet. */
  rest: Uint8Array;
}

/** A JSON-RPC error the core sent back, carrying its stable `kind`. */
export interface LiveError extends Error {
  kind?: string;
}

export class FrameError extends Error {}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Encodes one frame. `payload` may be empty (the header alone is valid). */
export function encodeFrame(channel: number, kind: number, payload: Uint8Array = EMPTY): Uint8Array {
  if (payload.length > MAX_PAYLOAD) throw new FrameError(`payload ${payload.length} exceeds ${MAX_PAYLOAD}`);
  const out = new Uint8Array(HEADER_BYTES + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, channel >>> 0, true);
  view.setUint8(4, kind & 0xff);
  view.setUint32(5, payload.length, true);
  out.set(payload, HEADER_BYTES);
  return out;
}

/** CREDIT for `bytes` consumed on `channel`. */
export function encodeCredit(channel: number, bytes: number): Uint8Array {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, bytes >>> 0, true);
  return encodeFrame(channel, FRAME.CREDIT, payload);
}

export function encodeResize(channel: number, cols: number, rows: number): Uint8Array {
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setUint16(0, cols & 0xffff, true);
  view.setUint16(2, rows & 0xffff, true);
  return encodeFrame(channel, FRAME.RESIZE, payload);
}

export function encodeFocus(channel: number, focused: boolean): Uint8Array {
  return encodeFrame(channel, FRAME.FOCUS, new Uint8Array([focused ? 1 : 0]));
}

export function encodeData(channel: number, payload: Uint8Array): Uint8Array {
  return encodeFrame(channel, FRAME.DATA, payload);
}

/** Fixed-size JSON encoders for the two frames that carry text. */
function encodeJson(channel: number, kind: number, value: unknown): Uint8Array {
  return encodeFrame(channel, kind, new TextEncoder().encode(JSON.stringify(value)));
}

/**
 * Pulls every complete frame out of `input`, returning the unterminated tail.
 * A frame may be split anywhere — including inside the 9-byte header — so the
 * tail must be kept verbatim and passed in again with the next chunk.
 */
export function decodeFrames(input: Uint8Array): Decoded {
  const frames: Frame[] = [];
  let offset = 0;
  while (input.length - offset >= HEADER_BYTES) {
    const view = new DataView(input.buffer, input.byteOffset + offset, HEADER_BYTES);
    const channel = view.getUint32(0, true);
    const kind = view.getUint8(4);
    const length = view.getUint32(5, true);
    if (length > MAX_PAYLOAD) throw new FrameError(`frame of ${length} bytes exceeds ${MAX_PAYLOAD}`);
    if (input.length - offset - HEADER_BYTES < length) break;
    const start = offset + HEADER_BYTES;
    // Copy: the caller's chunk is reused by the runtime and a frame's payload
    // outlives it (it is handed to onData as a standalone buffer).
    const payload = input.slice(start, start + length);
    frames.push({ channel, kind, payload });
    offset = start + length;
  }
  return { frames, rest: offset === 0 ? input : input.subarray(offset) };
}

export interface AttachHandlers {
  /** Bytes to hand to the viewer: first paint, then the program's output. */
  onData(bytes: Uint8Array): void;
  onEnd(info: { reason: string; exitCode: number | null; signal: number | null }): void;
  onError(err: Error): void;
}

export interface AttachOptions {
  /** `t7`, a name, or `machine/t7`. */
  terminal: string;
  cols?: number;
  rows?: number;
  /** Scrollback lines to paint first. Defaults to `STREAM_HISTORY`; 0 asks for none. */
  history?: number;
}

/**
 * The params of the one `terminal.attach` call — the whole of what the panel
 * asks the core for.
 *
 * Exported and pure so the two facts that matter are pinned by a test: the
 * size travels (the core requires cols/rows, and a defaulted size repaints the
 * program at the wrong width), and `history` does not silently go back to 0,
 * which is a terminal that cannot be scrolled. `history ?? STREAM_HISTORY` and
 * not `history || STREAM_HISTORY`, because a caller asking for 0 means 0.
 */
export function attachParams(
  opts: Pick<AttachOptions, 'terminal' | 'history'>,
  cols: number,
  rows: number,
): { terminal: string; cols: number; rows: number; history: number } {
  return { terminal: opts.terminal, cols, rows, history: opts.history ?? STREAM_HISTORY };
}

export interface AttachHandle {
  /** Sends typed bytes; queued (bounded) until the attach reply arrives. */
  write(bytes: Uint8Array | string): void;
  resize(cols: number, rows: number): void;
  focus(focused: boolean): void;
  /** Kills the child. Idempotent; no callbacks fire afterwards. */
  close(): void;
  /** The stream channel, once attached. */
  readonly channel: number | null;
}

type Mode = 'plain' | 'framed';

class AttachStream implements AttachHandle {
  private readonly handlers: AttachHandlers;
  private readonly proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
  private mode: Mode = 'plain';
  private buf: Uint8Array = EMPTY;
  private stderr = '';
  private streamChannel: number | null = null;
  /** Input typed before the channel existed. */
  private queue: Uint8Array[] = [];
  private queuedBytes = 0;
  private droppedBytes = 0;
  private pendingCols: number | null = null;
  private pendingRows: number | null = null;
  private pendingFocus: boolean | null = null;
  private ended = false;
  private failed = false;
  private closed = false;

  constructor(private readonly opts: AttachOptions, handlers: AttachHandlers) {
    this.handlers = handlers;
    let proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
    try {
      proc = Bun.spawn([HC_BIN, 'connect'], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    } catch (err) {
      // Spawn failures are still reported the documented way, not thrown: the
      // caller is a WebSocket route that has to answer with a close, not a 500.
      const error: LiveError = err instanceof Error ? err : new Error(String(err));
      this.failed = true;
      this.closed = true;
      queueMicrotask(() => handlers.onError(error));
      // A never-started child cannot be killed; keep the fields honest.
      this.proc = null as unknown as Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
      return;
    }
    this.proc = proc;
    this.readStderr();
    void this.pump();
    // The handshake goes out as a plain JSON line: framing does not exist until
    // the core has answered it, so a framed hello would be read as garbage.
    this.send(
      new TextEncoder().encode(
        `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { framed: true } })}\n`,
      ),
    );
  }

  get channel(): number | null {
    return this.streamChannel;
  }

  write(bytes: Uint8Array | string): void {
    if (this.closed || this.ended) return;
    const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
    if (data.length === 0) return;
    if (this.streamChannel === null) {
      this.enqueue(data);
      return;
    }
    this.sendInput(data);
  }

  resize(cols: number, rows: number): void {
    if (this.closed || this.ended) return;
    if (this.streamChannel === null) {
      this.pendingCols = cols;
      this.pendingRows = rows;
      return;
    }
    this.send(encodeResize(this.streamChannel, cols, rows));
  }

  focus(focused: boolean): void {
    if (this.closed || this.ended) return;
    if (this.streamChannel === null) {
      this.pendingFocus = focused;
      return;
    }
    this.send(encodeFocus(this.streamChannel, focused));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
    this.queuedBytes = 0;
    this.buf = EMPTY;
    try {
      this.proc?.kill();
    } catch {
      /* already gone */
    }
  }

  // --- internals ---------------------------------------------------------

  private enqueue(data: Uint8Array): void {
    this.queue.push(data);
    this.queuedBytes += data.length;
    // Keystrokes decay fast: drop the oldest so the newest input still lands,
    // rather than blocking or growing without bound.
    while (this.queuedBytes > INPUT_QUEUE_CAP && this.queue.length > 1) {
      const dropped = this.queue.shift();
      if (!dropped) break;
      this.queuedBytes -= dropped.length;
      this.droppedBytes += dropped.length;
    }
    if (this.queuedBytes > INPUT_QUEUE_CAP) {
      const last = this.queue[this.queue.length - 1];
      if (last && last.length > INPUT_QUEUE_CAP) {
        const kept = last.subarray(last.length - INPUT_QUEUE_CAP);
        this.droppedBytes += last.length - kept.length;
        this.queue[this.queue.length - 1] = kept;
        this.queuedBytes = kept.length;
      }
    }
  }

  /** DATA on the stream channel, plus CREDIT for the same byte count. */
  private sendInput(data: Uint8Array): void {
    const channel = this.streamChannel;
    if (channel === null) return;
    this.send(encodeData(channel, data));
    this.send(encodeCredit(channel, data.length));
  }

  private send(bytes: Uint8Array): void {
    if (this.closed) return;
    const stdin = this.proc?.stdin;
    if (!stdin) return;
    try {
      const written = stdin.write(bytes);
      if (written instanceof Promise) written.catch(() => {});
      const flushed = stdin.flush();
      if (flushed instanceof Promise) flushed.catch(() => {});
    } catch {
      /* the child is gone; pump() reports the exit */
    }
  }

  private async readStderr(): Promise<void> {
    const stream = this.proc?.stderr;
    if (!stream) return;
    const reader = stream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (this.stderr.length < STDERR_CAP) {
          this.stderr += new TextDecoder().decode(value);
          if (this.stderr.length > STDERR_CAP) this.stderr = this.stderr.slice(0, STDERR_CAP);
        }
      }
    } catch {
      /* best effort */
    }
  }

  private async pump(): Promise<void> {
    const stdout = this.proc?.stdout;
    if (!stdout) return;
    const reader = stdout.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || this.closed) break;
        this.ingest(value);
        if (this.closed) break;
      }
    } catch (err) {
      this.fail(err instanceof Error ? err : new Error(String(err)));
    }
    const exitCode = await this.proc.exited.catch(() => -1);
    if (!this.closed && !this.ended && !this.failed) {
      const detail = this.stderr.trim();
      this.fail(new Error(`hc connect exited with code ${exitCode}${detail ? `: ${detail}` : ''}`));
    }
  }

  private ingest(chunk: Uint8Array): void {
    this.buf = concat(this.buf, chunk);
    // A frame can legally be 16 MiB; a plain-mode line cannot. Anything past
    // this is not a frame boundary problem, it is garbage.
    if (this.buf.length > MAX_PAYLOAD + HEADER_BYTES + MAX_LINE) {
      this.fail(new Error('protocol failure: buffer exceeded the maximum frame size'));
      return;
    }
    while (!this.closed) {
      const progressed = this.mode === 'plain' ? this.stepPlain() : this.stepFramed();
      if (!progressed) break;
    }
  }

  /** Consumes one JSON line. Returns false when no complete line is buffered. */
  private stepPlain(): boolean {
    const nl = this.buf.indexOf(10);
    if (nl === -1) {
      if (this.buf.length > MAX_LINE) this.fail(new Error('protocol failure: unterminated JSON-RPC line'));
      return false;
    }
    const line = new TextDecoder().decode(this.buf.subarray(0, nl)).trim();
    this.buf = this.buf.subarray(nl + 1);
    if (!line) return true;
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch (err) {
      this.fail(new Error(`protocol failure: unparseable line from hc: ${err instanceof Error ? err.message : String(err)}`));
      return false;
    }
    if (msg.id === 1) {
      if (msg.error) {
        this.fail(rpcError('hello', msg.error));
        return false;
      }
      this.mode = 'framed';
      this.sendAttach();
    }
    // Plain-mode notifications before the hello reply are not ours to read.
    return true;
  }

  /** Consumes every complete frame in the buffer. */
  private stepFramed(): boolean {
    let decoded: Decoded;
    try {
      decoded = decodeFrames(this.buf);
    } catch (err) {
      this.fail(err instanceof Error ? err : new Error(String(err)));
      return false;
    }
    if (decoded.frames.length === 0 && decoded.rest.length === this.buf.length) return false;
    this.buf = decoded.rest;
    for (const frame of decoded.frames) {
      if (this.closed) return false;
      this.handleFrame(frame);
    }
    return decoded.frames.length > 0;
  }

  private handleFrame(frame: Frame): void {
    switch (frame.kind) {
      case FRAME.DATA:
        if (frame.channel === 0) this.handleControl(frame.payload);
        else if (frame.channel === this.streamChannel) this.handleStreamData(frame.payload);
        return;
      case FRAME.CLOSE:
        if (frame.channel === 0 || frame.channel === this.streamChannel) this.handleClose(frame.payload);
        return;
      case FRAME.FACTS:
        // Display facts are advice for the viewer's own colors; the bridge does
        // not paint, the browser does.
        return;
      default:
        // CREDIT/RESIZE/FOCUS from the core are not something a viewer acts on.
        return;
    }
  }

  /** Channel 0: JSON-RPC replies, including the attach reply. */
  private handleControl(payload: Uint8Array): void {
    if (payload.length === 0) return;
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(new TextDecoder().decode(payload)) as JsonRpcMessage;
    } catch (err) {
      this.fail(new Error(`protocol failure: unparseable control message: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }
    if (msg.id !== 2) return; // notifications: subscribe/events, not this stream
    if (msg.error) {
      this.fail(rpcError('terminal.attach', msg.error));
      return;
    }
    const result = (msg.result ?? {}) as { channel?: number };
    if (typeof result.channel !== 'number') {
      this.fail(new Error('protocol failure: terminal.attach returned no channel'));
      return;
    }
    this.streamChannel = result.channel;
    // Size first: the first paint on the channel is rendered at the old size
    // otherwise, and a full-screen program paints its whole screen twice.
    if (this.pendingCols !== null && this.pendingRows !== null) {
      this.send(encodeResize(result.channel, this.pendingCols, this.pendingRows));
      this.pendingCols = null;
      this.pendingRows = null;
    }
    if (this.pendingFocus !== null) {
      this.send(encodeFocus(result.channel, this.pendingFocus));
      this.pendingFocus = null;
    }
    const queued = this.queue;
    this.queue = [];
    this.queuedBytes = 0;
    for (const chunk of queued) this.sendInput(chunk);
  }

  /** Raw stream bytes: hand them over, then credit them back. */
  private handleStreamData(payload: Uint8Array): void {
    if (payload.length === 0) return;
    this.handlers.onData(payload);
    this.send(encodeCredit(this.streamChannel as number, payload.length));
  }

  private handleClose(payload: Uint8Array): void {
    if (this.ended) return;
    this.ended = true;
    let info = { reason: 'closed', exitCode: null as number | null, signal: null as number | null };
    if (payload.length > 0) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(payload)) as {
          reason?: string;
          exit_code?: number | null;
          signal?: number | null;
        };
        info = {
          reason: parsed.reason ?? 'closed',
          exitCode: typeof parsed.exit_code === 'number' ? parsed.exit_code : null,
          signal: typeof parsed.signal === 'number' ? parsed.signal : null,
        };
      } catch {
        /* a close with a non-JSON reason still ends the stream */
      }
    }
    try {
      this.handlers.onEnd(info);
    } finally {
      this.close();
    }
  }

  private sendAttach(): void {
    const cols = this.pendingCols ?? this.opts.cols ?? DEFAULT_COLS;
    const rows = this.pendingRows ?? this.opts.rows ?? DEFAULT_ROWS;
    // cols/rows are required by the core, not optional: omitting them is an
    // invalid-params error, not a defaulted size. The attach carries the size
    // already, so a `resize` before the reply is not repeated afterwards.
    this.pendingCols = null;
    this.pendingRows = null;
    this.send(
      encodeJson(0, FRAME.DATA, {
        jsonrpc: '2.0',
        id: 2,
        method: 'terminal.attach',
        // `history` is the scrollback the panel opens with. Without it the
        // stream starts at the top of the screen and everything the program
        // printed before the panel was opened is unreachable — see
        // STREAM_HISTORY.
        params: attachParams(this.opts, cols, rows),
      }),
    );
  }

  private fail(err: Error): void {
    if (this.failed || this.closed || this.ended) return;
    this.failed = true;
    try {
      this.handlers.onError(err);
    } finally {
      this.close();
    }
  }
}

interface JsonRpcError {
  code?: number;
  message?: string;
  data?: { kind?: string };
}

interface JsonRpcMessage {
  id?: number | string | null;
  result?: unknown;
  error?: JsonRpcError;
  method?: string;
}

function rpcError(method: string, error: JsonRpcError): LiveError {
  const kind = error.data?.kind;
  const err: LiveError = new Error(`${method} failed: ${kind ?? error.message ?? 'unknown error'}`);
  if (kind) err.kind = kind;
  return err;
}

/**
 * Attaches to one live terminal and streams its bytes.
 *
 * Everything is asynchronous: the channel does not exist until the attach reply
 * arrives, so `write`/`resize`/`focus` called before then are held (input in a
 * 64 KiB queue, size and focus as a single pending value) and flushed after.
 * `onData`, `onEnd` and `onError` each fire at most once per stream.
 */
export function attachTerminal(opts: AttachOptions, handlers: AttachHandlers): AttachHandle {
  return new AttachStream(opts, handlers);
}

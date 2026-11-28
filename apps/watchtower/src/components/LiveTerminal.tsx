// The real thing: a session's own terminal, rendered by xterm.js.
//
// The transcript is a *record* of a session — messages, tool calls, no cursor.
// This is the pane itself, so a TUI that needs a keystroke (a pager, a prompt
// that will not take a chat message, anything mid-repaint) can be driven from
// the phone.
//
// Transport is one websocket, raw bytes both ways:
//   server -> client  binary = pty output, text = JSON control frames
//   client -> server  binary = keystrokes,     text = JSON control frames
//
// Nothing here polls and nothing reconnects on its own. A socket that closes
// without an `ended` frame is an error with a Retry button: silently redialling
// would leave a blank screen that looks like a dead pty.
import { useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { Loader2, RotateCw } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';
import { cn } from '../lib/utils';
import { monoStack } from '../lib/fonts';
import { readFontScale } from '../lib/themes';
import {
  NO_MODIFIERS,
  applyModifiers,
  armLabel,
  isChordEcho,
  isTyping,
  keyBytes,
  type ModifierName,
  type Modifiers,
  type SpecialKey,
} from '../lib/keys';
import TerminalKeys from './TerminalKeys';
import { dragScroll, startDrag, wheelDeltaFor } from '../lib/touchScroll';

type Status =
  | { kind: 'connecting' }
  | { kind: 'live'; terminal: string | null; cols: number; rows: number }
  | { kind: 'ended'; reason: string; exitCode: number | null; signal: string | null }
  | { kind: 'error'; message: string };

/** A server text frame. Every field is optional: a control channel that grows
 *  new frame types must not blank the panel. */
interface ControlFrame {
  type?: string;
  terminal?: string;
  cols?: number;
  rows?: number;
  reason?: string;
  exitCode?: number | null;
  signal?: string | null;
  error?: string;
}

let probe: CanvasRenderingContext2D | null | undefined;

function probeContext(): CanvasRenderingContext2D | null {
  if (probe !== undefined) return probe;
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  probe = canvas.getContext('2d', { willReadFrequently: true });
  return probe;
}

function hex(byte: number): string {
  return byte.toString(16).padStart(2, '0');
}

/**
 * A CSS colour the app's tokens can express, as plain `#rrggbb` / `rgba()`.
 *
 * xterm reads theme strings with its own parser and drops anything it does not
 * understand — and every token in this app is `oklch(...)`. Painting one pixel
 * and reading it back is the one conversion that works for any colour the
 * browser itself accepts, and it keeps the alpha that `--color-accent` (the
 * selection wash) is built from. An unparseable value leaves the sentinel in
 * place, which is how the fallback is detected.
 */
function plainColor(value: string, fallback: string): string {
  const css = value.trim();
  if (!css) return fallback;
  const ctx = probeContext();
  if (!ctx) return fallback;
  ctx.fillStyle = '#010203';
  ctx.fillStyle = css;
  if (ctx.fillStyle === '#010203') return fallback;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  if (a >= 255) return `#${hex(r)}${hex(g)}${hex(b)}`;
  return `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
}

/**
 * The terminal's palette, read from this app's own tokens so a scheme change
 * repaints the terminal with everything else instead of leaving a foreign
 * widget in the panel.
 */
function themeFor(host: HTMLElement) {
  const styles = getComputedStyle(host);
  const token = (name: string, fallback: string) => plainColor(styles.getPropertyValue(name), fallback);
  const background = token('--color-card', '#1b1c1f');
  const foreground = token('--color-foreground', '#f4f4f5');
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    // The accent token is a 5-7% wash: right for a hover, invisible for a text
    // selection, so the selection takes the muted ink at a readable alpha.
    selectionBackground: withAlpha(token('--color-muted-foreground', '#8a8a93'), 0.35),
  };
}

/** A resolved colour at a fixed alpha, so it works whatever the scheme wrote. */
function withAlpha(color: string, alpha: number): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    const r = parseInt(color.slice(1, 3), 16);
    const g = parseInt(color.slice(3, 5), 16);
    const b = parseInt(color.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
  return color;
}

/** Same origin, same auth as the rest of the app; ws/wss follows the page. */
function terminalUrl(sessionId: string, cols: number, rows: number): string {
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const query = new URLSearchParams({ session: sessionId, cols: String(cols), rows: String(rows) });
  return `${scheme}://${window.location.host}/ws/terminal?${query.toString()}`;
}

export default function LiveTerminal({
  sessionId,
  className,
  fill = false,
}: {
  sessionId: string;
  className?: string;
  /**
   * Fill the parent's height instead of the fixed 80/96 box. Used when the
   * panel *is* the terminal (a tab), rather than a strip above the chat.
   */
  fill?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'connecting' });
  // Bumped by Retry. The effect's cleanup disposes the old terminal and socket,
  // so a retry starts from a clean screen rather than writing into a dead pty's
  // leftover buffer.
  const [attempt, setAttempt] = useState(0);

  // The key row lives outside the effect that owns the socket, so the three
  // things it needs are refs: the terminal (focus and the arrow-key mode), a
  // send that survives reconnects, and the armed modifiers. `modsRef` is
  // mirrored from state because the socket's `onData` is created once and must
  // not be torn down and rebuilt every time a chip is tapped — that would
  // dispose the terminal mid-chord.
  const termRef = useRef<Terminal | null>(null);
  const sendRef = useRef<((data: string) => void) | null>(null);
  const hadFocusRef = useRef(false);
  // The character a chord consumed on `keydown`, and when, so an IME that
  // inserts it anyway is recognised as an echo rather than typed again.
  const chordEchoRef = useRef<{ char: string; at: number } | null>(null);
  const [mods, setMods] = useState<Modifiers>(NO_MODIFIERS);
  const modsRef = useRef<Modifiers>(NO_MODIFIERS);
  const arm = useCallback((next: Modifiers) => {
    modsRef.current = next;
    setMods(next);
  }, []);

  /**
   * Put focus back in the pane — twice.
   *
   * The immediate call keeps the soft keyboard up across the tap. The frame after
   * it is the one that matters on a phone: a touch tap applies the element's
   * focus *after* our `pointerup` handler has already run, so a chip can take the
   * keyboard away from the terminal a moment after we handed it back. Measured
   * symptom when it does: the chip stays armed and typing does nothing at all,
   * because the keystrokes are going to a button. Mouse input never shows this,
   * which is why it was invisible on the desktop probe.
   */
  const focusPane = useCallback(() => {
    const focus = () => termRef.current?.focus();
    focus();
    requestAnimationFrame(focus);
    // A frame can be missed while the keyboard animates in; one task later costs
    // nothing and covers it.
    setTimeout(focus, 0);
  }, []);

  const toggleModifier = (name: ModifierName) => {
    arm({ ...modsRef.current, [name]: !modsRef.current[name] });
    // A modifier is only useful if the next key can be typed, so this is the one
    // chip that puts the soft keyboard back up (or keeps it up, when the
    // pointerdown guard already held focus).
    focusPane();
  };

  /**
   * A character tapped on the row with a modifier armed.
   *
   * This is the chord without the keyboard: no IME, no `keydown`, no composition —
   * `applyModifiers` on a single character is the whole of it. Same spend-the-
   * modifier rule as everything else, and focus goes back so the keyboard is
   * still there for the next thing.
   */
  const pressChord = (key: string) => {
    const armed = modsRef.current;
    sendRef.current?.(applyModifiers(key, armed));
    arm(NO_MODIFIERS);
    focusPane();
  };

  const pressKey = (key: SpecialKey) => {
    // The armed modifiers go with the chip, in xterm's own spelling: a modified
    // arrow is `CSI 1;5A`, not an escape prefix onto `CSI A`. This is the half of
    // the row that used to leave the modifiers behind — arming ctrl and tapping
    // `↑` sent a plain up and dropped the ctrl on the floor.
    sendRef.current?.(
      keyBytes(key, termRef.current?.modes.applicationCursorKeysMode ?? false, modsRef.current),
    );
    // One tap is one keystroke, whatever it was: a forgotten `ctrl` must not
    // rewrite a letter typed a minute later.
    if (modsRef.current.ctrl || modsRef.current.alt) arm(NO_MODIFIERS);
    // The arrows are how you read a menu with the keyboard out of the way, so
    // only a tap that interrupted text entry gives focus back.
    if (hadFocusRef.current) focusPane();
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    setStatus({ kind: 'connecting' });

    // xterm takes pixels, so the app's text-size setting does not reach it on its
    // own (the UI scales through the root font size). Applied here, and again
    // whenever the setting changes — see the theme observer below.
    const fontSizeNow = () => Math.round(12 * readFontScale());

    const term = new Terminal({
      cursorBlink: true,
      fontSize: fontSizeNow(),
      lineHeight: 1.15,
      // FitAddon sizes the grid from the host box, so the font has to match the
      // app's mono stack rather than a font xterm ships with — and it is read from
      // the picker's setting, not copied, so choosing a face moves the grid too.
      fontFamily: monoStack(),
      scrollback: 2000,
      theme: themeFor(host),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;

    const fitNow = () => {
      try {
        fit.fit();
      } catch {
        // Zero-sized or hidden host: the observer fires again when it is real.
      }
    };
    fitNow();

    // The initial size goes in the URL, so the server starts the pty at the
    // right width instead of resizing it after the first paint.
    const socket = new WebSocket(terminalUrl(sessionId, Math.max(term.cols, 2), Math.max(term.rows, 2)));
    socket.binaryType = 'arraybuffer';

    let ended = false;
    /** An `error` frame already said what went wrong; the close must not overwrite it. */
    let failed = false;
    let sentCols = term.cols;
    let sentRows = term.rows;
    let frameRequest = 0;

    const sendControl = (frame: Record<string, unknown>) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
    };

    socket.onopen = () => {
      sentCols = term.cols;
      sentRows = term.rows;
    };

    socket.onmessage = (event: MessageEvent) => {
      const { data } = event as { data: unknown };
      if (typeof data === 'string') {
        let frame: ControlFrame;
        try {
          frame = JSON.parse(data) as ControlFrame;
        } catch {
          return;
        }
        if (frame.type === 'ready') {
          setStatus({
            kind: 'live',
            terminal: frame.terminal ?? null,
            cols: frame.cols ?? term.cols,
            rows: frame.rows ?? term.rows,
          });
        } else if (frame.type === 'ended') {
          // Program exited: the following close is normal, not an error.
          ended = true;
          setStatus({
            kind: 'ended',
            reason: frame.reason ?? 'ended',
            exitCode: frame.exitCode ?? null,
            signal: frame.signal ?? null,
          });
        } else if (frame.type === 'error') {
          // The attach refused and says why. That sentence is the fact a person
          // needs, so the close that follows must not replace it with its own
          // reason ("attach failed") — which is what it used to do, and what a
          // terminal panel said while pi was dying on a PATH without node in it.
          failed = true;
          setStatus({ kind: 'error', message: frame.error ?? 'the terminal reported an error' });
        }
        return;
      }
      // Raw pty bytes. Handed to xterm as bytes, never as decoded text: the
      // decoder inside xterm holds a partial UTF-8 sequence across frames, so a
      // multi-byte character split by the socket still arrives whole.
      if (data instanceof ArrayBuffer) term.write(new Uint8Array(data));
      else if (data instanceof Blob) void data.arrayBuffer().then((buffer) => term.write(new Uint8Array(buffer)));
    };

    socket.onerror = () => {
      if (!ended && !failed) setStatus({ kind: 'error', message: 'the terminal connection failed' });
    };

    socket.onclose = (event: CloseEvent) => {
      // Close after `ended` is the normal end of a short-lived program, and after
      // an `error` frame the socket's own reason is the same fact said worse.
      if (ended || failed) return;
      setStatus({
        kind: 'error',
        message: event.reason ? `connection closed: ${event.reason}` : `connection closed (code ${event.code})`,
      });
    };

    const input = term.onData((data) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      // The keyboard echoing a chord that `onKeyDownCapture` already sent: the
      // pty has those bytes, and inserting the letter again would type a `c`
      // the person never asked for.
      const echo = chordEchoRef.current;
      if (echo && isChordEcho(data, echo.char, echo.at, performance.now())) {
        chordEchoRef.current = null;
        return;
      }
      chordEchoRef.current = null;
      // Binary out: the server reads raw keystrokes, not JSON. The armed
      // modifiers are applied here rather than in the key row, because the row
      // cannot see what the *soft keyboard* sent — arming `ctrl` and typing `c`
      // arrives as a plain `c` and has to leave as 0x03.
      const armed = modsRef.current;
      socket.send(new TextEncoder().encode(applyModifiers(data, armed)));
      // A report is data but not typing, so it must not swallow a modifier:
      // arming one focuses the pane and the focus answers with `CSI I`, a TUI
      // asking for the cursor position answers with `CSI … R`, and either would
      // otherwise disarm the tap that armed it. `isTyping` is the closed set.
      if (isTyping(data) && (armed.ctrl || armed.alt)) arm(NO_MODIFIERS);
    });
    // Legacy/mouse reports arrive as a binary string; forwarding them is what
    // makes a mouse-reporting TUI usable from the phone.
    const binary = term.onBinary((data) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      const bytes = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i += 1) bytes[i] = data.charCodeAt(i) & 0xff;
      socket.send(bytes);
    });

    // A soft keyboard does not always deliver a letter as a keystroke: an IME
    // composes it, and xterm hands `onData` the *composed* string — several
    // characters at once, or one character a moment late. `applyModifiers`
    // refuses to rewrite anything longer than one character (a paste must never
    // become a run of control bytes), so on a phone `ctrl` armed and then a letter
    // typed could never become ctrl+letter at all. This takes that keystroke
    // before the IME does — only while a modifier is armed, and only for a single
    // character, where what the person meant is unambiguous. Nothing else about
    // typing changes, and the modifier is spent exactly once.
    const onKeyDownCapture = (event: KeyboardEvent) => {
      const armed = modsRef.current;
      if (!armed.ctrl && !armed.alt) return;
      // A dead key or an in-flight composition is not a keystroke yet: let the
      // IME finish and `onData` decide.
      if (event.isComposing || event.key === 'Dead' || event.key === 'Process') return;
      if (!event.key || [...event.key].length !== 1) return;
      event.preventDefault();
      event.stopPropagation();
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(new TextEncoder().encode(applyModifiers(event.key, armed)));
        // An IME may insert the character despite the preventDefault above.
        chordEchoRef.current = { char: event.key, at: performance.now() };
      }
      arm(NO_MODIFIERS);
    };
    host.addEventListener('keydown', onKeyDownCapture, true);

    // Focus is reported so the server can show this viewer as active. `focusin`
    // bubbles (the terminal's input is a helper textarea), `focusout` is skipped
    // when focus only moved within the panel.
    const onFocusIn = () => sendControl({ type: 'focus', focused: true });
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node && host.contains(next)) return;
      sendControl({ type: 'focus', focused: false });
    };
    host.addEventListener('focusin', onFocusIn);
    host.addEventListener('focusout', onFocusOut);

    const observer = new ResizeObserver(() => {
      if (frameRequest) return;
      frameRequest = requestAnimationFrame(() => {
        frameRequest = 0;
        fitNow();
        if (term.cols === sentCols && term.rows === sentRows) return;
        sentCols = term.cols;
        sentRows = term.rows;
        // The pty has to be told, or the program keeps drawing at the old width.
        sendControl({ type: 'resize', cols: term.cols, rows: term.rows });
      });
    });
    observer.observe(host);

    // ── finger scrolling ────────────────────────────────────────────────
    // xterm scrolls its buffer from wheel events and from nothing else: its one
    // touch handler is text selection, and `.xterm-viewport` reports
    // scrollHeight === clientHeight whatever the buffer holds, so the browser
    // has no scrollbar to drag. On the device this app is mostly used from
    // that made the terminal a picture of the last screen — a shell's earlier
    // output was in the buffer, `scrollLines` would show it, and no gesture
    // reached it. So a vertical drag over the pane scrolls the buffer.
    //
    // The arithmetic is `lib/touchScroll.ts` (tested there); this is the DOM
    // side of it: one cell of finger travel is one line, `clientY` falling
    // moves the view forward like every other scroller on the device, and the
    // `preventDefault` is deferred until the drag *is* a scroll so a tap still
    // focuses the pane and raises the keyboard.
    let drag:
      | { identifier: number; state: ReturnType<typeof startDrag> }
      | null = null;

    /** Height of one row in css px: the DOM is the only honest measure of it. */
    const cellHeight = () => {
      const screen = host.querySelector('.xterm-screen');
      const height = screen ? screen.getBoundingClientRect().height : 0;
      return height > 0 && term.rows > 0 ? height / term.rows : 0;
    };

    /**
     * Move the pane by `lines`, positive being later output.
     *
     * Two buffers, two mechanisms, and which one applies is not ours to choose:
     *   - A buffer *with* scrollback is moved by `scrollLines` and by nothing
     *     else — the scrollable is a painted surface that never overflows, so
     *     there is no scrollbar, and a wheel dispatched at it moves nothing.
     *   - A full-screen program — the alternate buffer, which is what an agent
     *     session is — has no scrollback at all. The *program* scrolls, and the
     *     way a program is told is a wheel: xterm turns it into a mouse-wheel
     *     report for a TUI that tracks the mouse and into cursor keys for one
     *     that does not, so the gesture arrives as keystrokes the TUI already
     *     knows. Composing those keys here would be a second copy of xterm's own
     *     policy, decided from modes this panel cannot see.
     *
     * One wheel event per line, because xterm sends at most one cursor key per
     * wheel event: a single fat event for a fast drag would scroll *less* than a
     * slow drag of the same distance.
     */
    const movePane = (lines: number, clientX: number, clientY: number) => {
      if (term.buffer.active.type !== 'alternate') {
        term.scrollLines(lines);
        return;
      }
      const screen = host.querySelector('.xterm-screen');
      const deltaY = wheelDeltaFor(1, cellHeight());
      if (!screen || deltaY === 0) return;
      const signed = lines > 0 ? deltaY : -deltaY;
      for (let i = 0; i < Math.abs(lines); i += 1) {
        screen.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: signed,
            deltaMode: 0,
            clientX,
            clientY,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    };

    const onTouchStart = (event: TouchEvent) => {
      // Two fingers is a pinch, not a drag: left to the browser.
      if (event.touches.length !== 1) {
        drag = null;
        return;
      }
      drag = { identifier: event.touches[0].identifier, state: startDrag(event.touches[0].clientY) };
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!drag) return;
      const touch = [...event.touches].find((t) => t.identifier === drag!.identifier);
      if (!touch) return;
      const step = dragScroll(drag.state, touch.clientY, cellHeight());
      drag.state = step.state;
      if (step.lines === 0) return;
      movePane(step.lines, touch.clientX, touch.clientY);
      // Only once it is a scroll: cancelling every move would take the tap's
      // focus and the long press away from xterm.
      event.preventDefault();
    };

    const onTouchEnd = () => {
      drag = null;
    };

    host.addEventListener('touchstart', onTouchStart, { passive: true });
    host.addEventListener('touchmove', onTouchMove, { passive: false });
    host.addEventListener('touchend', onTouchEnd);
    host.addEventListener('touchcancel', onTouchEnd);

    // A scheme picked from the theme menu rewrites the root's variables while
    // this panel is open; the terminal follows rather than keeping the old skin.
    // A *font* choice lands the same way, but xterm cannot read a CSS variable, so
    // the stack is resolved again and the grid refitted when it changed.
    const themeObserver = new MutationObserver(() => {
      term.options.theme = themeFor(host);
      const nextMono = monoStack();
      const monoChanged = nextMono !== term.options.fontFamily;
      if (monoChanged) term.options.fontFamily = nextMono;
      const nextSize = fontSizeNow();
      const sizeChanged = nextSize !== term.options.fontSize;
      if (sizeChanged) term.options.fontSize = nextSize;
      if (monoChanged || sizeChanged) {
        fitNow();
        // The grid just changed, so the pty has to learn the new size or the
        // program keeps drawing at the old width.
        sendControl({ type: 'resize', cols: term.cols, rows: term.rows });
      }
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });

    // Everything above is the socket. This is the last thing the effect does, so
    // a retry cannot leave the key row writing into the disposed one.
    sendRef.current = (data) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(new TextEncoder().encode(data));
    };

    return () => {
      if (frameRequest) cancelAnimationFrame(frameRequest);
      observer.disconnect();
      themeObserver.disconnect();
      host.removeEventListener('focusin', onFocusIn);
      host.removeEventListener('focusout', onFocusOut);
      host.removeEventListener('keydown', onKeyDownCapture, true);
      host.removeEventListener('touchstart', onTouchStart);
      host.removeEventListener('touchmove', onTouchMove);
      host.removeEventListener('touchend', onTouchEnd);
      host.removeEventListener('touchcancel', onTouchEnd);
      drag = null;
      input.dispose();
      binary.dispose();
      sendControl({ type: 'close' });
      sendRef.current = null;
      termRef.current = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close(1000, 'panel closed');
      } catch {
        // Already closed; nothing to do.
      }
      term.dispose();
      // `dispose` leaves its DOM behind in some xterm builds, and a retry would
      // otherwise stack a second terminal inside this box.
      host.replaceChildren();
    };
  }, [sessionId, attempt]);

  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', fill && 'min-h-0 flex-1', className)}>
      <div className="flex min-w-0 items-center gap-2 font-mono text-[0.625rem] text-muted-foreground">
        {status.kind === 'connecting' ? (
          <>
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
            <span className="shrink-0">connecting…</span>
          </>
        ) : null}

        {status.kind === 'live' ? (
          <>
            <span className="dot dot-up" />
            <span className="shrink-0 text-foreground">live</span>
            <span className="min-w-0 truncate">
              {status.terminal ?? 'terminal'} · {status.cols}×{status.rows}
            </span>
            {/* Armed is invisible state — the next keystroke is rewritten — so it
                is said in words, not left to a chip's colour. */}
            {armLabel(mods) ? (
              <span className="ml-auto shrink-0 text-foreground">{armLabel(mods)} — type a key</span>
            ) : (
              <span className="ml-auto hidden shrink-0 sm:inline">keys go to the pane</span>
            )}
          </>
        ) : null}

        {status.kind === 'ended' ? (
          <>
            <span className="dot dot-unknown" />
            <span className="shrink-0">ended · {status.reason}</span>
            <span className="min-w-0 truncate">
              {status.signal ? `signal ${status.signal}` : `exit ${status.exitCode ?? '—'}`}
            </span>
          </>
        ) : null}

        {status.kind === 'error' ? (
          <>
            <span className="dot dot-down" />
            <span className="min-w-0 flex-1 truncate text-destructive" title={status.message}>
              {status.message}
            </span>
          </>
        ) : null}

        {status.kind === 'error' || status.kind === 'ended' ? (
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="ml-auto inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md px-2 text-[0.6875rem] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <RotateCw className="h-3 w-3" />
            retry
          </button>
        ) : null}
      </div>

      {/* The terminal scrolls internally (xterm owns its scrollback); the panel
          keeps a fixed height so opening it does not reflow the transcript on
          every new line of output. */}
      <div
        ref={hostRef}
        role="group"
        aria-label="live terminal"
        className={cn(
          'w-full overflow-hidden rounded-md border border-border bg-card',
          fill ? 'min-h-0 flex-1' : 'h-80 sm:h-96',
        )}
      />

      {/* Only while there is a pty behind the socket: a key row over an ended
          terminal would be buttons that do nothing. */}
      {status.kind === 'live' ? (
        <TerminalKeys
          mods={mods}
          onToggle={toggleModifier}
          onKey={pressKey}
          onChord={pressChord}
          onInteract={() => {
            hadFocusRef.current = hostRef.current?.contains(document.activeElement) ?? false;
          }}
        />
      ) : null}
    </div>
  );
}

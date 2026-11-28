# Live terminal (`/ws/terminal`)

The Sessions chat has two surfaces for one session:

| Surface | Source | What it is for |
|---|---|---|
| Transcript | pi's JSONL, discovered in pi's own session directory | durable, searchable, structured history |
| Live terminal | hc's `terminal.attach` stream | the real TUI: spinners, prompts, anything the agent paints |

The transcript's file is found by `discoverSessionPath` under
`~/.pi/agent/sessions/`: pi names it after the `--session-id` this gateway gave
the row, and the file's header carries that id. A chat therefore updates per
finished message, and the terminal below is the same turn while it is happening.

The live panel is for dogfooding whether herdr-core is good enough as the chat
transport. It is a *mirror*, not a parser: hc never parses agent output, so the
browser renders the same bytes a terminal would.

## WebSocket contract

```
GET /ws/terminal?session=<sessionId>&cols=<n>&rows=<n>
```

Same auth as the rest of the gateway (basic auth; direct loopback requests are
trusted). The session is resolved **before** the upgrade: an unknown or
non-running session is a plain JSON error (`404 unknown_session`,
`409 session_has_no_terminal`, `409 session_is_<state>`), not a dead socket.

- server → client **binary**: raw terminal bytes (first paint, then output).
  Escape sequences and UTF-8 can split across frames; write bytes, don't decode.
- client → server **binary**: raw input bytes (`term.onData`).
- client → server **text**: `{"type":"resize","cols":n,"rows":n}`,
  `{"type":"focus","focused":true|false}`, `{"type":"close"}`.
- server → client **text**: `{"type":"ready","terminal":"t7","cols":120,"rows":30}`,
  `{"type":"ended","reason":"exited","exitCode":0,"signal":null}`,
  `{"type":"error","error":"..."}`.

An `error` frame is followed by a close (`1011`, reason `attach failed`), and the
**frame's sentence is the one that survives**: the panel keeps it and ignores the
close's own reason, because "attach failed" is the same fact said worse — it is
what a person read while pi on a Mac was dying on a PATH without node in it. The
error text is the attach's (`<method> failed: <kind>` from `rpcError`).

Sizes are clamped to 20–300 cols and 5–120 rows.

## How it is built

`server/terminal/live.ts` speaks herdr-core's framed protocol over
`hc connect`: every frame is `[channel u32 LE][kind u8][len u32 LE][payload]`,
kinds DATA/CREDIT/CLOSE/RESIZE/FOCUS/FACTS. `hello {framed:true}` switches the
connection to framed mode; `terminal.attach` returns a channel whose DATA is the
stream. The viewer sends CREDIT for bytes it has written out (a stream starts
with 256 KiB; a viewer more than 4 MiB behind gets a repaint instead of the
backlog), and CLOSE when it detaches. `server/main.ts` owns one attach per
browser socket and forwards bytes both ways.

Measured: 338 B first paint on a shell, 8,998 B on a pi TUI, 1.49 MB streamed
through `seq 1 200000` without stalling.

## Scrollback, and the gesture that reaches it

The attach asks for `history: 1000` lines (`attachParams` / `STREAM_HISTORY` in
`server/terminal/live.ts`), because the core's own default is **0** — a panel
that opens exactly at the screen. Everything printed before you opened it was
then in hc's scrollback and in nothing else, so no wheel and no finger could
reach it, and a terminal with an hour of output read as a terminal that could
not scroll. Measured on a 52 × 32 viewer: a shell with 200 lines of history
paints 1.3 KB without it and 6.2 KB with, one with 400 lines 0.5 KB → 11.4 KB,
both in 5–8 ms. Only the main screen has history; a full-screen program (pi's
TUI, a pager) has none to send and attaches as it always did.

Reaching it is the browser's business, and xterm speaks only one language for
it: wheel events. `.xterm-viewport` reports `scrollHeight === clientHeight`
whatever the buffer holds, so there is no scrollbar for the browser to drag,
and xterm's single touch handler drives *text selection*. A phone — the device
this dashboard is built for — therefore had no way in at all. `LiveTerminal`
turns a one-finger vertical drag into `term.scrollLines`, one cell of travel per
line, with the sub-cell remainder carried between `touchmove` events
(`src/lib/touchScroll.ts`, tested: rounding each event alone is zero for a slow
drag). `preventDefault` is deferred until the drag *is* a scroll, so a tap still
focuses the pane and raises the keyboard, and two fingers are left to the
browser.

## Sending a prompt

Typing is not the only way in, and the API's `send` needs care because it does
not mean "the agent got it":

1. `terminal.wait` first — hc's manual: a send to a booting agent can be dropped.
2. `terminal.send` writes the text and one Enter.
3. Verify delivery with hc's own signal: status `working`, or the `turn` counter
   rose. If neither happens within ~6 s, press Enter once (never re-send the
   text — that would duplicate it) and check again.
4. Report "sent, but no turn started" rather than "ok" when it still has not.

## hc config: `notes = false`

Set this on every core the gateway drives (`~/.config/herdr-core/config.toml`):

```toml
notes = false
```

`notes` is hc's own switch for "type nothing on my own". With it on (the
default), a message the gateway sends can be delivered inside a note:
`<hc from="server/ppid:1234">hello</hc>`. The wrapper is triggered by
`Core::tagged()` when the sender *looks* like an agent from another machine;
the CLI names a non-terminal caller `server/ppid:<pid>`, and the slash makes
that look like `machine/t7`. pi then treats the text as an inter-agent message,
and the chat UI's optimistic bubble cannot match it, so the reader sees a
duplicate.

Two defences, both live:

1. `notes = false` stops the wrapping at the source (the gateway warns at boot
   when the config does not say it).
2. `parseTranscript` strips an `<hc …>…</hc>` wrapper from a user message, so
   transcripts written before the config change still read as what the person
   typed.

## Keys the soft keyboard does not have

The live panel exists so a phone can drive a real TUI, and a phone keyboard has
no Ctrl, no Esc, no Tab and no arrows. So the panel carries its own key row
under the terminal (`src/components/TerminalKeys.tsx`), and it is not a list of
macros:

- **Two sticky modifiers, `ctrl` and `alt`.** Armed by a tap, consumed by the
  next keystroke — *including* one typed on the soft keyboard, because that is
the only way to get `ctrl+d` or `alt+b`: the row cannot see what the keyboard
sent, so `term.onData` applies the modifier on the way out
  (`applyModifiers` in `src/lib/keys.ts`, pure and tested). `alt` is the
escape prefix a terminal emulator uses. A forgotten modifier is cleared by the
  next key rather than left to rewrite a letter typed a minute later, and the
  panel says `ctrl armed — type a key` beside the live indicator, because
  rewriting the next keystroke is invisible state.
- **Two rows became one, and it scrolls.** The row is a single 36px line: the two
  modifiers are pinned at the left (a modifier you cannot reach is a modifier you
  cannot arm) and the keys scroll sideways behind them, dragged with the same
  finger that taps them. `touch-action: none` and the offset in
  `scrollLeftFor` — not native panning — because the `pointerdown` that must not
  steal focus is also an event a browser may read as "not for scrolling".
  Before: `flex-wrap` with nine chips measured **36px at 420 and 76px at 390**
  (8 of 9 chips on the first line) — and this panel's terminal is `flex-1`, so a
  second line takes ~40px from the pty, the `ResizeObserver` refits, the pty is
  told a smaller size and the TUI redraws. A key row must never resize the
  terminal it types into.
- **Sixteen one-tap keys**: `^C` first (interrupting a runaway turn must not need
  the keyboard open), then `esc`, `tab`, `⇧tab`, the four arrows, `home`, `end`,
  `pgup`, `pgdn`, `del`, and the readline chord-keys a phone has no chord for
  (`^D`, `^L`, `^R`). Arrows, `home` and `end` follow the terminal's own
  cursor-key mode (`term.modes.applicationCursorKeysMode`) — a TUI that turned on
  `DECCKM` reads `\x1bOA` and refuses `\x1b[A`.
- **An armed modifier goes with the chip, in xterm's own spelling.** A chip that a
  modifier applies to is `CSI 1;<mod><final>` (ctrl+↑ is `\x1b[1;5A`) or
  `CSI <n>;<mod> ~` (ctrl+`pgup` is `\x1b[5;5~`), which is why `keyBytes` builds
  them and `applyModifiers` is only the fallback. This was the half that did
  nothing: arming `ctrl` and tapping `↑` sent a plain up and dropped the ctrl on
  the floor.
- **A tap must not take focus.** xterm's input is a hidden textarea, so a button
  that steals focus closes the soft keyboard, which is fatal for a two-tap
  chord. `pointerdown` is cancelled to keep focus where it was; arming a
  modifier then puts focus back deliberately (the next key is typed), while an
  arrow chip only restores it if the terminal already had it.
- **The key fires on `pointerup`, not `click`** — because the two gestures share
  one finger and because cancelling `pointerdown` is allowed to suppress the
  compatibility `click`. Under `DRAG_SLOP_PX` (8) the press is a tap and the chip
  sends; over it the row scrolls and nothing is sent. Arming is the one thing
  that must be reliable, so it does not depend on a click arriving.
- **Only live.** The row renders while the socket reports `live`: buttons over an
  ended pty would do nothing.
- **A report is data, not typing.** Arming a modifier focuses the pane, and a
  program that enabled focus reporting (pi does, mode 1004) answers a focus
change with `CSI I` on the same `term.onData` stream a keystroke uses. Those bytes
  still go to the pty — they are data — but they must not consume the modifier, or
  the tap that armed it disarms it on the spot. The same is true of the other
  answers a program asks for: a cursor-position report (`CSI row;col R`, the
  reply to `CSI 6 n`), device attributes (`CSI ? … c`) and an OSC colour reply
  all arrive on that stream, so the test is `isTerminalReport` — recognised by
  shape (`… R`, `… c`, `ESC ]`) so that `CSI A` (up) is still a keystroke — and
  not just the focus pair. Measured on the deployed build before the first fix:
  the first tap after opening the panel was a no-op.

Measured on the Linux browser at 390/420/840/1280, from a harness generated out
of this component's own class strings and `SPECIAL_KEYS` (so it cannot drift):
**one 36px row at every width**, all 16 chips and both modifiers 36px, mods pinned
at the row's left edge, `scrollWidth 678` against `clientWidth 293` at 420 (so it
scrolls as intended) and 678 against 1153 at 1280 (so it does not), and
`scrollWidth === innerWidth` on the page at every width. The old row measured
36px at 420 and 76px at 390. End to end against a real shell: typing `abc`,
arming `ctrl`, typing `c` left `abc^C` and a fresh prompt, and the `^C` chip did
the same in one tap.

**Verified end to end on stage, with real input** (`Input.dispatchMouseEvent`
over CDP — a trusted `pointerdown`, not a synthesised `dispatchEvent`), against a
bash session on the `local` core: a tap on `ctrl` set `aria-pressed` and printed
`ctrl armed — type a key`; typing `c` then left `^C` on the screen — so the
modifier reached the pty as 0x03 and the chip disarmed itself; a tap on the `^C`
chip left `x^C` in one tap; a drag of 150px across the row moved `scrollLeft`
0 → 150 and **sent nothing** (screen unchanged, nothing armed). Same run at
420/840/1280: row 36px at every width, 18 chips (16 keys + 2 modifiers) all 36px,
content 678px, `clientWidth` 301 at 420 (so it scrolls) and 721/921 at 840/1280
(so it does not), no wrapped row, no vertical scrollbar, `scrollWidth ===
innerWidth` on the page everywhere.

**The bug that test caught, and geometry could not.** The first build put the
pointer handlers on the *scrolling box*, and the two modifiers are `shrink-0`
siblings **outside** it: every tap on `ctrl` or `alt` did nothing — the row
rendered, the chips looked pressable, the native listener saw
`defaultPrevented: false`, focus landed on the button and `aria-pressed` never
changed. Typecheck, 466 unit tests, the layout harness and the geometry probe all
passed, because none of them asks "did the tap do anything". The handlers now sit
on the row, which is the element that contains both the pinned chips and the
scroller. A UI change to this row is not verified until a real tap has been seen
to change something.

**The phone case that desktop input hides: an IME composes the letter.** Arming
`ctrl` and typing on a software keyboard does not always produce a keystroke —
Android keyboards commonly compose (or report `keyCode: 229`), so xterm hands
`onData` a *composed* string: several characters at once, or one character late.
`applyModifiers` deliberately rewrites only a single character (a paste must never
become a run of control bytes), so the chord could never form. Two halves fix it,
and the second is what makes it exact:

- **`onKeyDownCapture` on the terminal takes the keystroke before the IME does** —
  only while a modifier is armed, only for a single character, and only when it is
  not composing or a dead key. `preventDefault()` + `stopPropagation()` keep xterm
  and the IME from also inserting the letter, and the modifier is spent once.
- **`isChordEcho` swallows the echo** when an IME inserts the character anyway:
  same single character, within `CHORD_ECHO_MS` (150ms). Without it the person
  gets `0x03` *and* a bare `c`.

- **A chord does not need the keyboard at all.** Arming `ctrl` or `alt` makes the
  row lead with the characters a modifier can be applied to — `a`–`z`, then
  `@ [ \ ] ^ _ ?` and `space` (`CHORD_KEYS`, exactly the characters `controlCode`
  gives a control meaning to, so a chip is never a chord that does nothing) — then a
  divider and the usual special keys, which stay rather than disappearing. So
  `ctrl+c` is two taps on this row: no IME, no `keydown`, no composition, nothing
  to depend on. This is the answer to a soft keyboard that composes per word,
  where a single-key chord is not expressible *from* the keyboard no matter how
  careful the listeners are. The strip is the same 36px line (a chord chip is
  `min-w-8`, not `min-w-9` — a character needs no room to be read) and the row
  scrolls, so arming grows the content from 678px to 1915px rather than the row.
  **Arming also resets the row's scroll to the left**: the strip is inserted at
  the start of a row that may be scrolled far right, and without that the letters
  appear off-screen while the row looks unchanged.

- **Focus is put back twice.** `toggleModifier` (and a chip tap that interrupted
  typing) calls `focusPane`: `focus()` now, again on the next frame, again on the
  next task. A touch tap can apply the *element's* focus after our `pointerup`
  handler has run, so a chip can take the keyboard away from the terminal a moment
  after we handed it back — and the visible symptom is exactly the reported one:
  the chip stays armed and typing does nothing, because the keystrokes are going to
  a button. Mouse input never shows this, which is why the desktop probe passed.
- **One press per pointer id.** `presses` is a `Map`, not a single ref: a finger
  resting on a chip (or a stray touch) used to swallow the next tap, and a second
  finger inherited the first one's target.

Measured on stage against a real **pi TUI** session (wire = the bytes the app
actually sent): arm `ctrl`, press `c` → `[3]` once, no stray `c`, chip disarmed;
arm `ctrl`, press `m` → `[13]`, then an `insertText('m')` inside the window →
**no bytes** (the echo); arm `ctrl`, wait past the window, type `z` → `[26]`
(ctrl+z) — so a keyboard that only ever delivers composed text still gets its
modifier, via the `onData` fallback. A shell session measured the same way
(`[3]` for ctrl+c, `[11]` for ctrl+k).

**Verified with real touch events** (`Input.dispatchTouchEvent`, the path that
applies tap-focus): tap `ctrl` → the strip appears with 34 chips, `scrollLeft`
back to 0, first chip `a`, row still 36px, page `scrollWidth === innerWidth`; tap
`c` → `[3]` and the strip is gone, pane still focused; `alt` then `b` → `[27, 98]`
(ESC `b`); `ctrl` twice → nothing sent; `ctrl` then `space` (scrolled to) → `[0]`.
Worth recording: at 420 the strip is 1915px in a 301px window, so a chip ten
screens in is *clipped*, and a probe that taps its raw rect coordinates taps
whatever is there instead — measure, then `scrollIntoView`, then tap.

**Still only the phone can answer:** whether a *touch* drag scrolls the row while
a tap still fires, and whether a given keyboard app sends `keydown`, composition,
or both. The probe uses trusted CDP input, which covers the first two paths but
cannot be a Gboard.

## Limits

- One attach per WebSocket; closing the panel kills the child `hc connect`.
- The core's socket is `0700` and local-only. Never expose this route outside
  the gateway's auth: anyone who can attach can type into the terminal.
- A terminal that ends closes the socket with `ended`; a kept terminal waiting
  for a new shell answers `unavailable` and the panel shows the error.

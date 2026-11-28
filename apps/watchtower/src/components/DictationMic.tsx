// The microphone dictation is offered from, in both places it appears: the
// chat composer's row of verbs, and the text fields of a board card.
//
// One control, one set of labels — tap to start, tap to stop, the spinner while
// the microphone opens, the red dot while it is listening — because "is it still
// on?" is the same question a talker asks between sentences wherever it was
// tapped, and two copies of that answer would drift. Only the shell differs: the
// composer keeps the vendored input's small verb, a field wants a 36 px ghost
// that sits inside the field it writes into.
//
// Three states are drawn, decided by `lib/dictationState.ts` rather than here:
//
// - **starting** — opening the microphone, or the first `RECORDING_REVEAL_MS`
//   from the tap. One spinner, and no recording light: the app does not say
//   "recording" in the frame the finger tapped and take it back if the finger
//   changes its mind.
// - **recording** — the microphone glyph plus the pulsing red dot.
// - **sending** — a phrase is at the transcriber; the microphone stays (it is
//   still on) and the dot's slot holds a small spinner, because the words are on
//   their way back and that wait is worth showing.
//
// `state` is the hook's own state (`hooks/useDictation.ts`), so the caller owns
// where the text lands; this component never touches a value.
import { Loader2, Mic } from 'lucide-react';
import { cn } from '../lib/utils';
import { dictationPhase } from '../lib/dictationState';
import type { DictationState } from '../hooks/useDictation';

export interface DictationMicProps {
  state: DictationState;
  /** True once `RECORDING_REVEAL_MS` has passed since the tap. */
  revealed?: boolean;
  /** Phrases at the transcriber — the backend call being waited on. */
  pending?: number;
  /** Seconds the microphone has been open, for the tooltip's clock. */
  seconds: number;
  /** What a phrase is written into — "the message", "the card title". */
  target: string;
  onToggle: () => void;
  disabled?: boolean;
  /** `composer` sits inside a vendored prompt; `field` is an ordinary ghost. */
  variant?: 'composer' | 'field';
  className?: string;
}

export default function DictationMic({
  state,
  revealed = false,
  pending = 0,
  seconds,
  target,
  onToggle,
  disabled = false,
  variant = 'field',
  className,
}: DictationMicProps) {
  const phase = dictationPhase(state, { revealed, pending });
  const live = phase === 'recording' || phase === 'sending';
  const glyph = variant === 'composer' ? 16 : 14;
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const title =
    phase === 'starting'
      ? `starting dictation for ${target}…`
      : phase === 'sending'
        ? `listening ${clock} — sending a phrase; the text lands as it comes back`
        : phase === 'recording'
          ? `listening ${clock} — text appears as you pause; tap the microphone to stop`
          : `dictate ${target} — the microphone stays open and text lands as you pause`;
  return (
    <button
      type="button"
      // A tap that steals focus closes the phone's keyboard mid-thought; the
      // same trick `TerminalKeys` uses. Focus is not needed to append text.
      onPointerDown={(event) => event.preventDefault()}
      onClick={onToggle}
      disabled={disabled || state === 'starting'}
      aria-label={`${live ? 'stop' : 'start'} dictation for ${target}`}
      aria-pressed={live}
      title={title}
      data-dictation={phase}
      className={cn(
        'relative',
        variant === 'composer'
          ? 'cursor-pointer rounded-lg p-2 transition-colors hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-50'
          : 'inline-flex min-h-9 min-w-9 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50',
        live ? 'text-destructive' : 'text-muted-foreground',
        className,
      )}
    >
      {phase === 'starting' ? (
        <Loader2 aria-hidden="true" size={glyph} className="animate-spin" />
      ) : (
        <>
          <Mic aria-hidden="true" size={glyph} />
          {/* The microphone stays; the corner says what it is doing. A bare
              square read as an empty checkbox at this size, and a spinner there
              is the phrase being transcribed, not a second kind of recording. */}
          {phase === 'sending' ? (
            <Loader2 aria-hidden="true" size={8} className="recording-spin animate-spin" />
          ) : null}
          {phase === 'recording' ? <span aria-hidden="true" className="recording-dot" /> : null}
        </>
      )}
    </button>
  );
}

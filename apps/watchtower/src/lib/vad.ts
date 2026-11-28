// When a phrase starts and when it is over: the rule behind live dictation.
//
// Whisper is a batch model, so "streaming" here means cutting the audio on the
// speaker's own pauses — every phrase is a complete utterance, transcribed with the
// same vocabulary prompt as a push-to-talk clip, and appended to the composer while
// the microphone keeps listening. That is why this is a *speech* detector and not a
// timer: fixed windows cut words in half and burn money on silence.
//
// Pure and tested, because it is the part that decides what the transcriber hears.
// Two thresholds rather than one (hysteresis): a phrase opens at `openRms` and stays
// alive down to `keepRms`, so the natural dip between syllables does not end a
// sentence, and a quiet room does not open one.
export interface VadConfig {
  /** RMS that opens a phrase. */
  openRms: number;
  /** RMS that keeps a phrase alive. */
  keepRms: number;
  /** Silence long enough to end a phrase. */
  pauseMs: number;
  /**
   * Shorter than this is a cough, a door, a chair — not a sentence. 900 ms rather
   * than 700: a 700 ms chunk of noise is long enough for Whisper to invent a word
   * ("Yeah." tailed a real session), and dropping a clipped half-word costs less.
   */
  minPhraseMs: number;
  /** A phrase is force-cut here so a talker who never pauses still gets text. */
  maxPhraseMs: number;
}

export const VAD_DEFAULTS: VadConfig = {
  openRms: 0.02,
  keepRms: 0.012,
  pauseMs: 380,
  minPhraseMs: 900,
  maxPhraseMs: 15_000,
};

export interface VadState {
  speaking: boolean;
  /** When the current phrase opened. */
  startedAt: number | null;
  /** The last moment above `keepRms`. */
  lastVoiceAt: number | null;
}

export const VAD_IDLE: VadState = { speaking: false, startedAt: null, lastVoiceAt: null };

/** What the caller should do about the clip it is holding. */
export type VadEvent =
  /** A phrase opened: start recording. */
  | 'open'
  /** The phrase ended on a pause: stop recording and transcribe it. */
  | 'cut'
  /** Too short to be speech: stop recording and throw it away. */
  | 'blip'
  /** Nothing to do. */
  | 'none';

export function vadStep(state: VadState, sample: { rms: number; at: number }, config = VAD_DEFAULTS): { state: VadState; event: VadEvent } {
  if (!state.speaking) {
    if (sample.rms < config.openRms) return { state, event: 'none' };
    return {
      state: { speaking: true, startedAt: sample.at, lastVoiceAt: sample.at },
      event: 'open',
    };
  }

  const lastVoiceAt = sample.rms >= config.keepRms ? sample.at : (state.lastVoiceAt ?? sample.at);
  const silence = sample.at - lastVoiceAt;

  if (silence >= config.pauseMs) {
    const spokeFor = lastVoiceAt - (state.startedAt ?? lastVoiceAt);
    return { state: VAD_IDLE, event: spokeFor >= config.minPhraseMs ? 'cut' : 'blip' };
  }

  if (state.startedAt !== null && sample.at - state.startedAt >= config.maxPhraseMs) {
    // Force a cut and keep listening: the speaker has not paused, but a 30 s clip
    // is a worse trade than losing a breath at the seam.
    return {
      state: { speaking: true, startedAt: sample.at, lastVoiceAt },
      event: 'cut',
    };
  }

  return { state: { speaking: true, startedAt: state.startedAt, lastVoiceAt }, event: 'none' };
}

/** Pre-roll silence that is still inside a clip, for trimming at the source. */
export function isSpeechLevel(rms: number, config = VAD_DEFAULTS): boolean {
  return rms >= config.openRms;
}

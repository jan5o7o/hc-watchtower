// Live dictation: the microphone stays open and text appears phrase by phrase.
//
// Whisper is a batch model, so "streaming" means cutting the audio on the speaker's
// own pauses (`lib/vad.ts` owns that rule) and transcribing each phrase as it closes,
// while the recorder immediately opens the next one. Two consequences worth stating:
//
// - **Phrases are serialised.** One clip is in flight at a time and the rest queue,
//   so the gateway's one-in-flight rule holds and a fast talker cannot open five
//   requests a second. A phrase takes ~1 s to come back, pauses are usually longer.
// - **Only finalized text is inserted.** There are no volatile words to write into
//   the textarea and then take back — a phrase lands once, whole, and the status line
//   says what is happening (`listening · 0:12 · sending phrase…`).
//
// Tap starts listening, tap stops (flushing the phrase being spoken, so the last
// words are not lost). Enter is still the person's to press.
import { useCallback, useEffect, useRef, useState } from 'react';
import { RECORDING_REVEAL_MS, clipsPending } from '../lib/dictationState';
import { VAD_DEFAULTS, VAD_IDLE, vadStep, type VadState } from '../lib/vad';

export type DictationState = 'idle' | 'starting' | 'listening';

export interface DictationContext {
  project?: string | null;
  session?: string | null;
  machine?: string | null;
}

export interface Dictation {
  state: DictationState;
  /**
   * True only once `RECORDING_REVEAL_MS` has passed since the tap — or, if the
   * microphone took longer than that to open, as soon as it is listening.
   * The state is the truth of the microphone; this is the earliest moment it may
   * be *drawn* as recording (`lib/dictationState.ts` owns the rule), because a
   * light that appears in the same frame as the tap claims a recording that a
   * change of mind half a second later never made.
   */
  revealed: boolean;
  /** Seconds the microphone has been open. */
  seconds: number;
  /**
   * Clips not yet transcribed: the one at the transcriber plus any waiting behind
   * it. One number because that is what the status line and the button say —
   * "sending" starts when the call does, not when the clip is queued.
   */
  pending: number;
  error: string | null;
  supported: boolean;
  /** Opens the microphone. Exposed beside `toggle` because a second microphone
   * on the page has to hand over: stop the old one, aim, start. */
  start: () => void;
  toggle: () => void;
  cancel: () => void;
  clearError: () => void;
}

/** A live session is capped here: a forgotten microphone is a forgotten bill. */
const MAX_SESSION_SECONDS = 300;
/** How often the level is sampled. 16 Hz is enough to hear a 380 ms pause. */
const SAMPLE_MS = 60;

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];

function pickMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported?.(type));
}

function refusalText(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'microphone permission was refused';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no microphone found';
  if (name === 'NotReadableError') return 'the microphone is in use by something else';
  return error instanceof Error ? error.message : 'could not start listening';
}

interface SttResponse {
  text?: string;
  message?: string;
  error?: string;
}

/** JSON, or null — a proxied 502 can be an HTML page and must not throw. */
function parseSttResponse(body: string): SttResponse | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === 'object' ? (parsed as SttResponse) : null;
  } catch {
    return null;
  }
}

export function useDictation(context: DictationContext, onText: (text: string) => void): Dictation {
  const supported =
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    window.isSecureContext;

  const [state, setState] = useState<DictationState>('idle');
  const [revealed, setRevealed] = useState(false);
  const [seconds, setSeconds] = useState(0);
  /** A clip is at the transcriber right now. */
  const [sending, setSending] = useState(false);
  /** Clips waiting behind it (FIFO, one in flight at a time). */
  const [queued, setQueued] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sampleRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const clockRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const revealRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const vadRef = useRef<VadState>(VAD_IDLE);
  const mimeRef = useRef<string | undefined>(undefined);
  const queueRef = useRef<Blob[]>([]);
  const sendingRef = useRef(false);
  const stoppingRef = useRef(false);
  const elapsedRef = useRef(0);
  // Context read at send time, not at start: a rename mid-thought should shape the
  // prompt that is actually sent.
  const contextRef = useRef(context);
  contextRef.current = context;

  const send = useCallback(
    async (blob: Blob) => {
      queueRef.current.push(blob);
      setQueued(queueRef.current.length);
      if (sendingRef.current) return;
      sendingRef.current = true;
      try {
        while (queueRef.current.length > 0) {
          const next = queueRef.current.shift();
          setQueued(queueRef.current.length);
          if (!next) break;
          // The clip is at the transcriber now, which is the wait worth drawing:
          // the queue only counted what is *behind* it, so the one phrase a
          // person actually spoke used to leave the status line saying "speak,
          // then pause" while its words were in flight.
          setSending(true);
          try {
            const params = new URLSearchParams();
            const ctx = contextRef.current;
            if (ctx.project) params.set('project', ctx.project);
            if (ctx.session) params.set('session', ctx.session);
            if (ctx.machine) params.set('machine', ctx.machine);
            let response: Response;
            try {
              response = await fetch(`/api/stt?${params.toString()}`, {
                method: 'POST',
                headers: { 'content-type': next.type || 'audio/webm' },
                body: next,
              });
            } catch (failure) {
              setError(failure instanceof Error ? `could not send the recording: ${failure.message}` : 'could not send the recording');
              queueRef.current = [];
              break;
            }
            const body = await response.text();
            const parsed = parseSttResponse(body);
            if (!response.ok) {
              setError(parsed?.message ?? `dictation failed (${response.status})${parsed?.error ? ` · ${parsed.error}` : ''}`);
              queueRef.current = [];
              break;
            }
            const text = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
            if (text) onText(text);
          } finally {
            setSending(false);
          }
        }
      } finally {
        sendingRef.current = false;
        setSending(false);
        setQueued(queueRef.current.length);
      }
    },
    [onText],
  );

  const stopRecorder = useCallback(
    (keep: boolean) => {
      const recorder = recorderRef.current;
      if (!recorder) return;
      recorderRef.current = null;
      const chunks = chunksRef.current;
      chunksRef.current = [];
      const flush = () => {
        if (!keep || chunks.length === 0) return;
        void send(new Blob(chunks, { type: chunks[0].type || mimeRef.current || 'audio/webm' }));
      };
      if (recorder.state === 'inactive') {
        flush();
        return;
      }
      recorder.addEventListener('stop', flush, { once: true });
      recorder.stop();
    },
    [send],
  );

  const startRecorder = useCallback(() => {
    const stream = streamRef.current;
    if (!stream || recorderRef.current) return;
    const recorder = new MediaRecorder(stream, mimeRef.current ? { mimeType: mimeRef.current } : undefined);
    chunksRef.current = [];
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data);
    });
    recorder.start(250);
    recorderRef.current = recorder;
  }, []);

  const teardown = useCallback(() => {
    if (sampleRef.current) clearInterval(sampleRef.current);
    if (clockRef.current) clearInterval(clockRef.current);
    if (revealRef.current) clearTimeout(revealRef.current);
    sampleRef.current = null;
    clockRef.current = null;
    revealRef.current = null;
    setRevealed(false);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    void audioRef.current?.close().catch(() => undefined);
    audioRef.current = null;
    analyserRef.current = null;
    recorderRef.current = null;
    chunksRef.current = [];
    vadRef.current = VAD_IDLE;
  }, []);

  useEffect(() => teardown, [teardown]);

  const listen = useCallback(
    (stream: MediaStream, analyser: AnalyserNode) => {
      const buffer = new Float32Array(analyser.fftSize);
      sampleRef.current = setInterval(() => {
        analyser.getFloatTimeDomainData(buffer);
        let sum = 0;
        for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
        const rms = Math.sqrt(sum / buffer.length);
        const step = vadStep(vadRef.current, { rms, at: Date.now() });
        vadRef.current = step.state;
        if (step.event === 'open') startRecorder();
        else if (step.event === 'cut') stopRecorder(true);
        else if (step.event === 'blip') stopRecorder(false);
      }, SAMPLE_MS);
      clockRef.current = setInterval(() => {
        elapsedRef.current += 1;
        setSeconds(elapsedRef.current);
        if (elapsedRef.current >= MAX_SESSION_SECONDS) {
          stoppingRef.current = true;
          // The cap stops the microphone; a phrase in flight is still sent.
          if (vadRef.current.speaking) stopRecorder(true);
          teardown();
          setState('idle');
          setError(`dictation stopped after ${Math.round(MAX_SESSION_SECONDS / 60)} minutes`);
        }
      }, 1000);
      void stream;
      void analyser;
    },
    [startRecorder, stopRecorder, teardown],
  );

  const start = useCallback(async () => {
    setError(null);
    setState('starting');
    // The reveal gate counts from the tap, not from the microphone opening: 800 ms
    // is what a person asked to wait, and a `getUserMedia` that takes 250 ms must
    // not make it 1050. Starting before the stream exists is safe because the
    // state is `starting` until then, which `dictationPhase` draws as a spinner
    // whatever the gate says.
    setRevealed(false);
    if (revealRef.current) clearTimeout(revealRef.current);
    revealRef.current = setTimeout(() => setRevealed(true), RECORDING_REVEAL_MS);
    stoppingRef.current = false;
    elapsedRef.current = 0;
    setSeconds(0);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const AudioCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) throw new Error('this browser cannot sample audio levels');
      const audio = new AudioCtor();
      const source = audio.createMediaStreamSource(stream);
      const analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.2;
      source.connect(analyser);
      streamRef.current = stream;
      audioRef.current = audio;
      analyserRef.current = analyser;
      mimeRef.current = pickMime();
      vadRef.current = VAD_IDLE;
      setState('listening');
      listen(stream, analyser);
    } catch (failure) {
      teardown();
      setState('idle');
      setError(refusalText(failure));
    }
  }, [listen, teardown]);

  const stop = useCallback(() => {
    stoppingRef.current = true;
    // Flush the phrase being spoken: the person stopped the microphone, not the
    // sentence.
    if (vadRef.current.speaking) stopRecorder(true);
    teardown();
    setState('idle');
    setSeconds(0);
  }, [stopRecorder, teardown]);

  const toggle = useCallback(() => {
    if (state === 'listening') stop();
    else if (state === 'idle') void start();
  }, [start, state, stop]);

  return {
    state,
    revealed,
    seconds,
    pending: clipsPending(queued, sending),
    error,
    supported,
    start: useCallback(() => {
      void start();
    }, [start]),
    toggle,
    cancel: stop,
    clearError: useCallback(() => setError(null), []),
  };
}

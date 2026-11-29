// Speech to text for the chat composer.
//
// The browser records a clip and POSTs the bytes; this forwards them to
// OpenRouter's transcription endpoint and hands back text. Nothing is stored —
// not the audio, not the transcript — because a dictation is a keystroke that
// happens to be spoken, not a document this gateway owns.
//
// Why OpenRouter and not a local whisper: measured on this host, `base.en` takes
// ~2 s and `small.en` ~7 s for eleven seconds of speech, while the hosted
// large-v3-turbo answers in ~1 s at $0.00018 per minute — a couple of dollars a
// year at dictation volume. `docs/speech-to-text.md` has the numbers and the
// local fallback (`STT_ENDPOINT` pointed at a whisper.cpp server).
//
// Vocabulary is the whole quality story for this app: whisper's prompt biases the
// decoder, so the app's own words go in here and the machine, project and session
// names arrive per call (`sttPrompt`'s context) — a static list of somebody's
// hosts would be one install's fleet baked into everyone's.
import { homedir } from 'node:os';

/** OpenRouter's OpenAI-compatible transcription endpoint. */
const DEFAULT_ENDPOINT = 'https://openrouter.ai/api/v1/audio/transcriptions';
/** Cheapest tier, and the one whose formats the browser already produces. */
const DEFAULT_MODEL = 'openai/whisper-large-v3-turbo';
/**
 * OpenRouter asks for a referer to attribute traffic. It is *this deployment's*
 * URL, not the project's, so it is configuration and never a constant — a
 * default here would send every install's dictation under someone else's name.
 * Unset means no header, which OpenRouter accepts.
 */
const STT_REFERER = process.env.STT_REFERER?.trim() || null;

/** 60 s of opus is ~120 KB; 8 MB is generous room, not a target. */
export const STT_MAX_BYTES = 8 * 1024 * 1024;
/** The recorder stops itself here too; this is the backstop. */
export const STT_MAX_SECONDS = 60;

/** The words a dictation in this app is likely to contain. */
const VOCABULARY = [
  'watchtower',
  'herdr-core',
  'herdr',
  'hc',
  'pi',
  'the store',
  'custodian',
  'workspace',
  'session',
  'card',
  'board',
  'backlog',
  'doing',
  'review',
];

export interface SttConfig {
  key: string | null;
  model: string;
  language: string;
  endpoint: string;
}

/**
 * The engine, from the environment. `STT_ENDPOINT` is the escape hatch that makes
 * a local whisper.cpp server a config change rather than a code change — it takes
 * the same multipart shape (`file`, `model`, `language`, `response_format`).
 */
export function sttConfig(): SttConfig {
  return {
    key: process.env.OPENROUTER_API_KEY?.trim() || null,
    model: process.env.STT_MODEL?.trim() || DEFAULT_MODEL,
    language: process.env.STT_LANGUAGE?.trim() || 'en',
    endpoint: process.env.STT_ENDPOINT?.trim() || DEFAULT_ENDPOINT,
  };
}

/** Is dictation configured at all? `/api/health` and the composer both ask. */
export function sttEnabled(config = sttConfig()): boolean {
  // A local endpoint needs no key; the hosted one does.
  return config.endpoint !== DEFAULT_ENDPOINT || Boolean(config.key);
}

/**
 * The decoder hint: the app's vocabulary plus whatever this session is about.
 * Trimmed to 800 characters because Whisper's prompt competes with the audio for
 * context, and a long prompt starts leaking into the transcript.
 */
export function sttPrompt(context: { project?: string | null; session?: string | null; machine?: string | null } = {}): string {
  const extra = [context.project, context.session, context.machine]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean);
  return [...VOCABULARY, ...extra].join(', ').slice(0, 800);
}

export interface SttOk {
  ok: true;
  text: string;
  model: string;
  ms: number;
}
export interface SttFailure {
  ok: false;
  status: number;
  code: string;
  message: string;
}

/**
 * Upstream failures, in this app's language. A transcription that fails must say
 * *why* in one line — "the key is out of credit" and "the model rejected the
 * format" are different afternoons.
 */
export function sttErrorFor(status: number, body: string): SttFailure {
  const detail = body.trim().slice(0, 300);
  if (status === 401 || status === 403) {
    return { ok: false, status: 503, code: 'stt_unauthorized', message: 'the transcribe key was refused — check OPENROUTER_API_KEY' };
  }
  if (status === 402) {
    return { ok: false, status: 503, code: 'stt_no_credit', message: 'the transcribe key is out of credit' };
  }
  if (status === 429) {
    return { ok: false, status: 429, code: 'stt_rate_limited', message: 'transcribe is rate limited right now — try again in a moment' };
  }
  if (status === 413) {
    return { ok: false, status: 413, code: 'stt_audio_too_large', message: 'that recording is too large to send' };
  }
  if (status >= 400 && status < 500) {
    return { ok: false, status: 502, code: 'stt_rejected', message: `the transcriber refused the clip${detail ? `: ${detail}` : ''}` };
  }
  return { ok: false, status: 502, code: 'stt_unreachable', message: `the transcriber did not answer${detail ? `: ${detail}` : ''}` };
}

/** A whisper result: `{ text }`, or OpenAI's verbose shape. */
export function sttTextFrom(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const text = (payload as { text?: unknown }).text;
  if (typeof text !== 'string') return null;
  return text.replace(/\s+/g, ' ').trim();
}

export interface SttRequest {
  /** The raw clip bytes — `ArrayBuffer`, so it can go straight into a `Blob`. */
  audio: ArrayBuffer;
  contentType: string;
  prompt?: string;
  language?: string;
}

/** One call to the transcriber. The caller owns rate limiting and response codes. */
export async function transcribeClip(request: SttRequest, config = sttConfig()): Promise<SttOk | SttFailure> {
  if (!sttEnabled(config)) {
    return { ok: false, status: 503, code: 'stt_disabled', message: 'dictation is not configured on this gateway (OPENROUTER_API_KEY)' };
  }
  if (request.audio.byteLength === 0) {
    return { ok: false, status: 400, code: 'stt_empty', message: 'no audio arrived' };
  }
  if (request.audio.byteLength > STT_MAX_BYTES) {
    return { ok: false, status: 413, code: 'stt_audio_too_large', message: 'that recording is too large to send' };
  }

  const form = new FormData();
  const extension = request.contentType.includes('mp4') ? 'm4a' : request.contentType.includes('ogg') ? 'ogg' : 'webm';
  form.set('file', new Blob([request.audio], { type: request.contentType }), `dictation.${extension}`);
  form.set('model', config.model);
  form.set('language', request.language ?? config.language);
  form.set('response_format', 'json');
  const prompt = request.prompt?.trim();
  if (prompt) form.set('prompt', prompt);

  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      headers: {
        ...(config.key ? { authorization: `Bearer ${config.key}` } : {}),
        // OpenRouter asks for these to attribute traffic; harmless on a local endpoint.
        ...(STT_REFERER ? { 'http-referer': STT_REFERER } : {}),
        'x-title': 'watchtower',
      },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    return {
      ok: false,
      status: 504,
      code: 'stt_unreachable',
      message: `could not reach the transcriber: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const body = await response.text();
  if (!response.ok) return sttErrorFor(response.status, body);

  let payload: unknown = null;
  try {
    payload = JSON.parse(body);
  } catch {
    return { ok: false, status: 502, code: 'stt_unreadable', message: 'the transcriber answered something that is not JSON' };
  }
  const text = sttTextFrom(payload);
  if (text === null) {
    return { ok: false, status: 502, code: 'stt_unreadable', message: 'the transcriber answered without a transcript' };
  }
  return { ok: true, text, model: config.model, ms: Date.now() - started };
}

// ── rate limiting ────────────────────────────────────────────────────────────
//
// One clip in flight per session, and a small burst budget. A dictation is one
// request every few seconds by nature; anything above that is a bug or a bored
// person holding the button, and both are cheap to refuse.
const IN_FLIGHT = new Set<string>();
const RECENT = new Map<string, number[]>();
// Live dictation sends one clip per phrase — a phrase every few seconds, so the
// budget is a phrase cadence, not a click budget. One clip is still in flight at a
// time (the composer serialises), so this only bounds a runaway client.
const BURST = 30;
const BURST_WINDOW_MS = 60_000;

export type SttSlot = { ok: true; release: () => void } | { ok: false; code: string; message: string; status: number };

export function takeSttSlot(owner: string, now = Date.now()): SttSlot {
  if (IN_FLIGHT.has(owner)) {
    return { ok: false, status: 429, code: 'stt_busy', message: 'still transcribing the last one' };
  }
  const recent = (RECENT.get(owner) ?? []).filter((at) => now - at < BURST_WINDOW_MS);
  if (recent.length >= BURST) {
    return { ok: false, status: 429, code: 'stt_rate_limited', message: 'too many dictations this minute' };
  }
  recent.push(now);
  RECENT.set(owner, recent);
  IN_FLIGHT.add(owner);
  return {
    ok: true,
    release: () => {
      IN_FLIGHT.delete(owner);
    },
  };
}

/** Test seam: forget every slot and burst window. */
export function resetSttLimits(): void {
  IN_FLIGHT.clear();
  RECENT.clear();
}

/** Where a local whisper.cpp install would keep its model — documented, not used here. */
export const LOCAL_STT_HINT = `${homedir()}/.local/share/watchtower-stt`;

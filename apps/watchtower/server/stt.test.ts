// The transcription route's rules, without a network or a microphone.
//
// What can silently go wrong: a failure the composer cannot explain, a prompt that
// grows without bound (Whisper's hint competes with the audio), an empty clip
// reaching the provider, and a rate limiter that either never fires or fires on
// somebody else's session.
import { describe, expect, test } from 'bun:test';
import {
  STT_MAX_BYTES,
  resetSttLimits,
  sttConfig,
  sttEnabled,
  sttErrorFor,
  sttPrompt,
  sttTextFrom,
  takeSttSlot,
  transcribeClip,
} from './stt';

describe('stt config', () => {
  test('a local endpoint needs no key; the hosted one does', () => {
    const saved = { ...process.env };
    try {
      delete process.env.OPENROUTER_API_KEY;
      delete process.env.STT_ENDPOINT;
      expect(sttEnabled(sttConfig())).toBe(false);
      expect(sttEnabled({ ...sttConfig(), key: 'sk-or-v1-x' })).toBe(true);
      process.env.STT_ENDPOINT = 'http://127.0.0.1:5282/inference';
      expect(sttEnabled(sttConfig())).toBe(true);
    } finally {
      process.env = saved;
    }
  });
});

describe('the decoder hint', () => {
  test('carries the fleet vocabulary and the session it is about', () => {
    const prompt = sttPrompt({ project: 'hc-watchtower', session: 'board: review hand-off', machine: 'machine-b' });
    expect(prompt).toContain('herdr-core');
    expect(prompt).toContain('machine-b');
    expect(prompt).toContain('hc-watchtower');
    expect(prompt).toContain('board: review hand-off');
  });

  test('is bounded, and ignores nothing-shaped context', () => {
    const prompt = sttPrompt({ project: 'x'.repeat(5000), session: null, machine: undefined });
    expect(prompt.length).toBeLessThanOrEqual(800);
    expect(sttPrompt({})).toBe(sttPrompt({ project: null, session: null, machine: null }));
    expect(sttPrompt({}).startsWith('watchtower')).toBe(true);
  });
});

describe('upstream failures become sentences', () => {
  test('auth, credit, rate limit, too large and rejection are told apart', () => {
    expect(sttErrorFor(401, '').code).toBe('stt_unauthorized');
    expect(sttErrorFor(402, '').code).toBe('stt_no_credit');
    expect(sttErrorFor(429, '').status).toBe(429);
    expect(sttErrorFor(413, '').status).toBe(413);
    const rejected = sttErrorFor(422, '{"error":"unsupported audio format"}');
    expect(rejected.code).toBe('stt_rejected');
    expect(rejected.message).toContain('unsupported audio format');
    expect(sttErrorFor(500, '').code).toBe('stt_unreachable');
  });
});

describe('the transcript', () => {
  test('is the text field, whitespace-collapsed; anything else is a failure', () => {
    expect(sttTextFrom({ text: '  hello\n  there ' })).toBe('hello there');
    expect(sttTextFrom({})).toBeNull();
    expect(sttTextFrom({ text: 42 })).toBeNull();
    expect(sttTextFrom('nope')).toBeNull();
  });
});

describe('the clip itself', () => {
  test('an empty clip is refused before any network call', async () => {
    const result = await transcribeClip({ audio: new ArrayBuffer(0), contentType: 'audio/webm' }, { ...sttConfig(), key: 'k' });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.code).toBe('stt_empty');
  });

  test('an oversized clip is refused with the size the caller needs to hear', async () => {
    const result = await transcribeClip(
      { audio: new ArrayBuffer(STT_MAX_BYTES + 1), contentType: 'audio/webm' },
      { ...sttConfig(), key: 'k' },
    );
    expect(!result.ok && result.status).toBe(413);
  });

  test('unconfigured says so, rather than pretending to listen', async () => {
    const result = await transcribeClip(
      { audio: new ArrayBuffer(64), contentType: 'audio/webm' },
      { key: null, model: 'm', language: 'en', endpoint: 'https://openrouter.ai/api/v1/audio/transcriptions' },
    );
    expect(!result.ok && result.code).toBe('stt_disabled');
  });
});

describe('the rate limiter', () => {
  test('one clip in flight per owner, and a burst budget that resets', () => {
    resetSttLimits();
    const first = takeSttSlot('session-a', 0);
    expect(first.ok).toBe(true);
    const second = takeSttSlot('session-a', 10);
    expect(!second.ok && second.code).toBe('stt_busy');
    if (first.ok) first.release();

    resetSttLimits();
    let refusals = 0;
    for (let i = 0; i < 45; i++) {
      const slot = takeSttSlot('session-b', i * 1000);
      if (slot.ok) slot.release();
      else refusals += 1;
    }
    expect(refusals).toBeGreaterThan(0);
    // a minute later the budget is back
    expect(takeSttSlot('session-b', 120_000).ok).toBe(true);

    resetSttLimits();
    expect(takeSttSlot('session-c', 0).ok).toBe(true);
  });
});

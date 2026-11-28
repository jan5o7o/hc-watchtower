// A microphone on a gateway that cannot transcribe is a button whose only
// behaviour is a 503, and the person cannot tell that from a broken microphone.
// So the control is drawn only when the gateway says it can do the work — and
// "it did not answer" has to mean "off", never "on".
//
// The fetch stub is installed per test and restored in `finally`: `bun test`
// loads every file into one process, and a global left in place is the
// environment the next file runs in (that lesson cost a CI run — see
// CONTRIBUTING.md).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSttConfig } from './useSttConfig';

const realFetch = globalThis.fetch;
let calls = 0;

function stub(response: () => Promise<Response> | Response) {
  globalThis.fetch = (async () => {
    calls++;
    return response();
  }) as unknown as typeof fetch;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = 0;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('readSttConfig', () => {
  test('a configured gateway is on, with the model and the clip cap', async () => {
    stub(() => json({ ok: true, enabled: true, model: 'openai/whisper-large-v3-turbo', maxSeconds: 60 }));
    expect(await readSttConfig()).toEqual({
      enabled: true,
      model: 'openai/whisper-large-v3-turbo',
      maxSeconds: 60,
    });
    expect(calls).toBe(1);
  });

  test('an unconfigured gateway is off — this is the case the microphone honours', async () => {
    stub(() => json({ ok: true, enabled: false, model: null, maxSeconds: null }));
    expect((await readSttConfig()).enabled).toBe(false);
  });

  test('a body without a boolean `enabled` is off, not assumed on', async () => {
    stub(() => json({ ok: true }));
    expect((await readSttConfig()).enabled).toBe(false);
  });

  test('an older gateway answering 503 is off', async () => {
    stub(() => json({ error: 'stt_disabled' }, 503));
    expect((await readSttConfig()).enabled).toBe(false);
  });

  test('a proxy HTML page is off rather than a thrown parse error', async () => {
    stub(() => new Response('<!DOCTYPE html><title>502</title>', { status: 502 }));
    expect((await readSttConfig()).enabled).toBe(false);
  });

  test('a dead network is off', async () => {
    stub(() => {
      throw new TypeError('fetch failed');
    });
    expect((await readSttConfig()).enabled).toBe(false);
  });
});

describe('the microphone is drawn only when the gateway can transcribe', () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');

  // A source scan, the way projectsList.test.ts pins its wiring: the failure
  // this guards is a component that quietly stops asking.
  test('the composer and the card form both ask, and both gate on the answer', () => {
    const chat = read('views/SessionChat.tsx');
    const form = read('components/TaskForm.tsx');
    for (const [name, source, gate] of [
      ['SessionChat', chat, 'dictation.supported && stt?.enabled'],
      ['TaskForm', form, 'const micShown = dictation.supported && Boolean(stt?.enabled)'],
    ] as const) {
      expect({ name, asks: source.includes('useSttConfig()') }).toEqual({ name, asks: true });
      expect({ name, gated: source.includes(gate) }).toEqual({ name, gated: true });
    }
  });

  test('the card form reserves the microphone\'s padding by the same rule', () => {
    const form = read('components/TaskForm.tsx');
    // `dictation.supported && 'pr-10'` would leave 40px of empty field on a
    // gateway with no dictation — a gap where a control used to be.
    expect(form.includes("dictation.supported && 'pr-10'")).toBe(false);
    expect(form.split("micShown && 'pr-10'").length - 1).toBe(3);
  });
});

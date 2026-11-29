# Speech to text (the microphone in the composer and on a card)

Dictation for the chat composer and for a board card's prose fields: tap the
microphone, speak, tap it again, and the transcript lands in the input box —
**inserted, never sent**. Pressing Enter is still the person's decision, and the
transcript is in the box to fix, because Whisper hears "herdr" as "herder" until
the prompt says otherwise.

| Piece | Where |
|---|---|
| engine call, vocabulary prompt, failure sentences, rate limiter | `server/stt.ts` |
| `GET`/`POST /api/stt` | `server/main.ts` |
| capture + transcribe + states | `src/hooks/useDictation.ts` |
| what the button may say, and when | `src/lib/dictationState.ts` (pure, tested) |
| where the text goes | `src/lib/dictationText.ts` (pure, tested) |
| the button | `src/components/DictationMic.tsx` (composer row and card fields) |
| its status lines | `src/views/SessionChat.tsx`, `src/components/TaskForm.tsx` |

## The engine, and why

**OpenRouter `openai/whisper-large-v3-turbo`** — `$0.000003/second`, i.e.
**$0.00018/minute, ~$0.0108/hour**, ≈ $2/year at half an hour of dictation a day.
Measured on this host against the alternatives:

| | 11 s of speech | notes |
|---|---|---|
| this route (hosted large-v3-turbo) | **1.5 s** end to end | what ships |
| local `whisper.cpp` `base.en` (8 vCPU EPYC) | 2.1–2.3 s, 284 MB, 5.3 cores | `docs/themes.md`-style measured; worse model |
| local `whisper.cpp` `small.en` | 6.9–7.0 s, 750 MB | too slow to feel like a feature |
| local `large-v3-turbo` | ~30–40 s | out of the question on CPU |

So the hosted model is both **faster and better** than anything this box can run
locally, for less than a coffee a decade. The same page also lists Qwen3-ASR-0.6B
and Nemotron-3.5-ASR at the same price; whisper turbo won because its page
documents accepting **webm/mp4** (exactly what `MediaRecorder` produces) and a
`prompt` for vocabulary. Revisit Nemotron if live/streaming dictation ever matters.

**The control is drawn only when the gateway can transcribe.** `GET /api/stt`
answers `enabled`, and the composer and the card fields ask it once per page load
before rendering a microphone — a button whose only behaviour is `503 stt_disabled`
is indistinguishable from a broken microphone. With no key (and no local endpoint)
there is no microphone anywhere, and no reserved space where one used to be.

**Configuration** (env, never the repo — `/etc/hc-watchtower*.env`, mode 600):

| var | default | meaning |
|---|---|---|
| `OPENROUTER_API_KEY` | — | required for the hosted endpoint |
| `STT_MODEL` | `openai/whisper-large-v3-turbo` | any transcription slug |
| `STT_LANGUAGE` | `en` | ISO-639-1; omit for auto-detect |
| `STT_ENDPOINT` | OpenRouter | **the escape hatch**: point it at a local `whisper-server` and no key is needed |
| `STT_REFERER` | unset | the URL OpenRouter records for attribution. It is *this* deployment's address, so it is configuration and not a constant; unset sends no header |

`GET /api/stt` answers `{enabled, model, maxSeconds}` so the composer could hide
the button on a gateway with no key — today it hides itself on an insecure origin
instead, and the route answers `503 stt_disabled` with the reason.

## The vocabulary is the feature

Whisper's `prompt` biases the decoder, so the request carries the app's own words
(`watchtower`, `herdr-core`, `hc`, `pi`, `machine-a`, `the store`, board lanes) plus
the session's project, title and machine. Bounded at 800 characters: the prompt
competes with the audio for context, and a long one starts leaking into the
transcript. Add a term here when a dictation mangles it.

## Shape of the route

```
GET  /api/stt                 → {enabled, model, maxSeconds}
POST /api/stt?project=&session=&machine=
     body: raw audio bytes, Content-Type: audio/webm (or audio/mp4)
     → {text, model, ms}
```

- **Raw `audio/*` body**, not multipart: the client already has the bytes and this
  is the only consumer.
- Cookie session + `crossSiteWrite` (the gateway's existing write gate), so a
  dictation from another origin is refused like any other write.
- Caps: `STT_MAX_BYTES` (8 MB) before the body is read, 60 s in the recorder, and
  `AbortSignal.timeout(60_000)` on the upstream call.
- **One clip in flight per session, 12 per minute**, then `429 stt_busy` /
  `429 stt_rate_limited`. A dictation is one request every few seconds by nature;
  a held button and a bug both look the same from here, and both are cheap to refuse.
- **Nothing is stored**: not the audio, not the transcript. The log line is
  `[stt] 74 chars in 1509ms (model)` — length, not content.

## Failures, in the app's voice

A transcription that fails says *why* in one line, because "the key is out of
credit" and "the model refused the clip" are different afternoons:
`stt_disabled` · `stt_unauthorized` · `stt_no_credit` · `stt_rate_limited` ·
`stt_audio_too_large` · `stt_rejected` (with the provider's own words) ·
`stt_unreachable` · `stt_unreadable` · `stt_empty` · `stt_busy` ·
`stt_unsupported_audio`.

The client never `res.json()`s blind — a proxied 502 can be an HTML page — and the
same rule as the custodian panel applies: read text, parse inside a guard, report
"the gateway answered 502 with an HTML page".

## Live mode: the microphone stays open

Whisper is a batch model, so "streaming" here is **segmentation, not transport**:
the level is sampled 16 times a second, and the audio is cut on the speaker's own
pauses. Each phrase is a complete utterance — transcribed with the same vocabulary
prompt as a push-to-talk clip — and appended to the composer while the next one
starts recording. `src/lib/vad.ts` owns the rule, pure and tested:

| | |
|---|---|
| opens a phrase at | RMS ≥ 0.020 |
| keeps it alive down to | RMS ≥ 0.012 (hysteresis: the dip between syllables is not a pause) |
| ends it after | **380 ms** of silence |
| drops it if shorter than | **900 ms** — 700 ms of noise was long enough for Whisper to invent "Yeah." |
| force-cuts at | **15 s**, so a talker who never pauses still gets text |
| session cap | **5 min**, then it stops itself and says so |

- **Phrases are serialised** in the hook: one clip in flight, the rest queued. That
  keeps the gateway's one-in-flight rule and stops a fast talker opening five
  requests a second; a phrase takes ~1 s to come back and people pause longer than
  that. The server's burst budget went 12 → **30 clips/minute** for the same reason:
  it is a phrase cadence now, not a click budget.
- **Only finalized text is inserted.** There are no volatile words to write into the
  textarea and take back, so the caret never moves under the person's fingers and
  undo stays sane. The status line carries the live state instead:
  `listening 0:06 · speak, then pause` → `listening 0:12 · sending 2 phrases…`.
- **Stopping flushes**: tapping stop mid-sentence sends the phrase being spoken
  rather than dropping it.
- A pause *is* a commit: dictate a long sentence with pauses and it arrives in
  pieces, each accurate; dictating one short sentence in one breath arrives whole.
  That is the trade for text appearing while you speak, and why the endpoint,
  model and cost are unchanged.

### Verified live

Fake microphone again (Chromium looping 11 s of speech), phone and desktop widths:
**7 s in, still listening, the composer already held "And so, my fellow Americans,"**
and after stopping 13 s it held four phrases joined — with the seam artifacts the
fake device produces visible: Chrome *loops* the file, so the last word is spliced
into the first and transcribed as ("…ask Not!"). A real microphone has no seam; the
lesson from it is only that a phrase boundary is a phrase boundary.

## The microphone in the UI

- **Tap to start listening, tap to stop** (not push-to-talk): on a phone, holding a
  button while you compose the next sentence is a cramped hand for nothing, and the
  microphone wants to stay open so phrases can land as you speak.
- One component draws every microphone (`components/DictationMic.tsx`), in two
  shells: the composer's action row (the vendored attach button's shape) and, in
  the board card's three prose fields, an ordinary 36 px ghost sitting inside the
  field. Both cancel `pointerdown` so a tap cannot close the phone's keyboard
  mid-thought (the `TerminalKeys` trick).
- **A card form dictates into one field at a time.** The title, the scope and the
  done test each have a microphone; the form owns **one** hook and aims it at the
  field that was tapped, so tapping a second microphone stops the first and the
  phrase lands where the speaker was looking, not where the focus happened to be.
  The branch and the blocked reason have none — a dictated git ref is a ref that
  no longer resolves.
- The fields take a right padding (`pr-10`) while the button is drawn, and the
  single-line done test puts it at `top-0` because a 36 px control does not fit
  `top-1` inside a 36 px input. That is measured (`getBoundingClientRect` on the
  button and on the field), not eyeballed.
- States, on the composer's own status line: `listening 0:06 · speak, then pause`,
  `listening 0:12 · sending 2 phrases…`, then — once stopped —
  `dictated — press enter to send`; a refusal is red and replaces them, and the
  notice is suppressed while listening so two lines never compete. A card's line
  also names its target: `listening 0:06 · into the card scope · speak, then pause`.
- **Secure context only**: `getUserMedia` does not exist on plain http, so dev
  over `http://<tailnet>:5270` has no button and the phone's real Chrome (or DeX)
  is the way to try it. `MediaRecorder` picks webm/opus where it can, mp4 on Safari.
- The button keeps the **microphone glyph** and gains a **pulsing red dot** while
  listening (`.recording-dot` in `index.css`, off under `prefers-reduced-motion` —
  the dot still shows, it just stops pulsing). A bare red square was tried first
  and read as an empty checkbox at 16 px: the glyph says *what* the control is, the
  dot says *that it is on*. Tapping it still stops; the spinner replaces both while
  the microphone is opening.
- **The light waits 800 ms** — `RECORDING_REVEAL_MS` in `lib/dictationState.ts`,
  which owns the three phases and is pinned by `dictationState.test.ts`. It is
  **counted from the tap**, not from the microphone opening: 800 ms is what a
  person asked to wait, and a `getUserMedia` that takes 250 ms must not make it
  1050. Tapping shows the *starting* spinner and nothing claims to record until
  the gate has passed, because a dot in the click's own frame is a recording a
  finger that changes its mind never made. The hook's `state` stays the truth of
  the microphone (`listening` starts immediately); `revealed` is only when it may
  be drawn, and both the button and the status line read it.
- **A phrase in flight is drawn too**: the dot's corner slot holds a small spinner
  while a clip is at the transcriber (`.recording-spin`), so "I spoke and nothing
  happened yet" is answered on the control instead of only on the status line.
  `pending` counts the in-flight clip plus any queued behind it (`clipsPending`),
  so the common single phrase is visible; it used to count the queue only, and
  both the button and the status line stayed silent through the call.
  `data-dictation` (`idle` · `starting` · `recording` · `sending`) is the probe hook.

## Verified

End to end, in a real browser with a **fake microphone** (`chrome-headless-shell`
with `--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=…/jfk.wav`)
against a scratch gateway and a scratch hc core: record 5 s → stop → the composer
filled with *"And so, my fellow Americans, Ask not!"* and the status said
`dictated — press enter to send`. The same clip through `curl` returns the whole
sentence in 1.5 s.

The board's fields were verified the same way, with `STT_ENDPOINT` pointed at a
**fake transcriber** (a local server answering `{text: "dictated phrase N"}`) so
the check was about this app, not about Whisper's accuracy: at 420 / 840 / 1280 /
1600 px the three microphones are 36 × 36 and inside their fields
(`pr-10`, `scrollWidth === innerWidth`), the title microphone filled the title and
then handed over to the scope's (the title kept its text, the scope started
empty), the status line named the field, and stopping cleared `aria-pressed`.
The edit sheet draws the same three, and the branch/blocked fields draw none.

Pinned by `server/stt.test.ts` (config, prompt bounds, every failure sentence, the
empty/oversized clip, one-in-flight and the burst budget),
`src/lib/dictationState.test.ts` (the 800 ms reveal gate, and that a phrase at the
transcriber outranks it) and `src/lib/dictationText.test.ts` (append on one space,
no double space, silence changes nothing).

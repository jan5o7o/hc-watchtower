// The custodian, on the project page.
//
// Three questions and a free-text box. It is deliberately not a chat: the call
// carries no transcript and the next question starts from the project's facts
// again. What each answer *is* now is recorded (the custodian logs tab, one row
// per question) — the panel shows the light one and hands the history to the tab,
// so an answer is never lost when the panel is dismissed or the page reloads.
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, Loader2, MoreVertical, X } from 'lucide-react';
import Markdown from './Markdown';
import { custodianLogsKey } from '../hooks/useCustodianLogs';
import { CUSTODIAN_PRESETS, presetLabel } from '../lib/custodian';
import { cn } from '../lib/utils';

/**
 * How long before the wait gets a second, more honest sentence.
 *
 * A measured answer is ~5 s and a slow machine's is closer to a minute (one
 * `hc exec` boots pi, loads the provider extension and reads the project), so
 * the first line only says what is happening — a "this can take a minute" on
 * every ask would read as an excuse for a call that usually is quick.
 */
const SLOW_HINT_MS = 6_000;

interface Answer {
  preset: string;
  answer: string;
  ms: number;
  /** `provider/model` the gateway reported, so the default is visible, not assumed. */
  model: string | null;
}

/** What is in flight: a preset id, or `free` with the person's own question. */
interface Asked {
  preset: string;
  question: string | null;
}

export default function Custodian({ projectId }: { projectId: string }) {
  const client = useQueryClient();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [slow, setSlow] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const busy = asked !== null;
  // **The three questions are listed where there is room and folded on a phone.**
  // From `md` up they are three buttons in the row — `state of play`, `what's
  // stale`, `what next` — in front of the ask box, because they are the whole
  // reason the card exists and one tap is what they cost. Below `md` the same
  // three would take ~290 px of a row that is ~390 px wide and push the ask box
  // off the card, so there they stay behind one ⋯ (a disclosure, not a place: the
  // open state is local and the dismissal rule is the project header's menus).
  // The menu and the list render the same `CUSTODIAN_PRESETS`, so they cannot
  // drift into naming different questions.
  const [presetsOpen, setPresetsOpen] = useState(false);
  const presetsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!presetsOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!presetsRef.current?.contains(event.target as Node)) setPresetsOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPresetsOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [presetsOpen]);

  // The ask outlives a few frames by seconds, so the wait is said in two stages:
  // what was sent (immediately, below the buttons) and then that it is still
  // working, once "still working" is information rather than noise.
  useEffect(() => {
    setSlow(false);
    if (asked === null) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_HINT_MS);
    return () => window.clearTimeout(timer);
  }, [asked]);

  const ask = async (input: { preset?: string; question?: string }) => {
    setAsked({ preset: input.preset ?? 'free', question: input.question ?? null });
    setError(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/custodian`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      // A proxy answers an `/api/` request whose upstream is down (or whose
      // upstream died mid-answer) with its own **HTML** page. `res.json()` on
      // that throws `Unexpected token '<'`, which is not a sentence a person can
      // act on — so read the body once and say what actually arrived.
      const text = await res.text();
      let body: Partial<Answer> & { error?: string; detail?: string };
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        const html = text.trimStart().startsWith('<');
        setError(
          `the gateway answered ${res.status} with ${html ? 'an HTML page' : 'something that is not JSON'}` +
            (html ? ' — is the gateway up?' : ''),
        );
        return;
      }
      if (!res.ok || !body.answer) {
        setError(body.detail ?? body.error ?? `custodian answered ${res.status}`);
        return;
      }
      setAnswer({
        preset: body.preset ?? input.preset ?? 'free',
        answer: body.answer,
        ms: body.ms ?? 0,
        model: body.model ?? null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAsked(null);
      // The gateway records the attempt whether it answered or not (a failed run
      // is the interesting row), so the history is re-read on every attempt —
      // including the one the panel could not show, because the log tab can.
      void client.invalidateQueries({ queryKey: custodianLogsKey(projectId) });
    }
  };

  return (
    <section className="mt-3 rounded-lg border border-border bg-card">
      {/* One row, two lines on a phone, and the order utilities are what make
          that one statement: the mark and the label take the first line, the ⋯
          keeps its right end, and only the ask box wraps beneath them. Below
          `md` the box wants the whole width and a control does not, so at that
          width the box is its own line (`w-full`, last in the order) and the ⋯
          stays where a row's actions belong — beside the thing it is a row about.
          From `md` up the row reads left to right in the order the questions are
          asked: mark, `custodian`, the three questions, then the ask box, which
          takes the slack (`ml-auto`) and the dismiss beside it. */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
        {/* The panel's own mark, and the one thing in this row that is not a
            control: a 13 px muted glyph beside the ⋯ that opens the three
            questions read as another control's bullet. A badge at the row
            height (32 px) with a 20 px glyph, and the label in the body colour,
            is what makes the custodian the thing you find first. `bg-muted` +
            `border` rather than a hue: the state colours mean a session or a
            card, and the mark's magenta belongs to the app's own watchtower. */}
        <span
          aria-hidden="true"
          className="order-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-foreground"
        >
          <Bot size={20} />
        </span>
        <span className="order-2 mr-1 text-xs font-medium text-foreground">custodian</span>
        <form
          // The ask box is the row's own input and the only thing that needs
          // the width — a whole line of it on a phone, and from `md` up a fixed
          // 288 px at the row's right, which is wide enough for a question and
          // narrow enough that the three listed questions fit beside it at 840.
          className="order-4 flex w-full min-w-0 items-center gap-1.5 sm:ml-auto sm:w-auto sm:max-w-xs md:w-72 md:max-w-none"
          onSubmit={(event) => {
            event.preventDefault();
            if (!question.trim()) return;
            void ask({ question: question.trim() });
            setQuestion('');
          }}
        >
          <input
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="ask about this project…"
            className="min-h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs"
          />
          <button
            type="submit"
            disabled={busy || !question.trim()}
            className="inline-flex min-h-8 shrink-0 items-center rounded-md border border-border px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            ask
          </button>
        </form>
        {/* The three questions, listed. One button each, the label the same word
            the log tab uses and the hint in `title`, because the card is not a
            quiz: three questions nobody can read at a glance would be a menu
            again, just wider. The one that produced the answer on screen keeps
            the accent fill, so an answer is never floating above a row that is
            all equally unselected. */}
        <div className="order-3 hidden shrink-0 items-center gap-1.5 md:flex">
          {CUSTODIAN_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              title={preset.hint}
              disabled={busy}
              onClick={() => void ask({ preset: preset.id })}
              className={cn(
                'inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50',
                answer?.preset === preset.id && 'bg-accent text-foreground',
              )}
            >
              {asked?.preset === preset.id ? <Loader2 size={11} className="animate-spin" /> : null}
              {preset.label}
            </button>
          ))}
        </div>
        {/* The panel's actions stay at the row's right end at every width, and
            on a phone that end is the label's own line: the optional dismiss
            and the ⋯ that opens the three questions. The ⋯ leaves the row from
            `md` up, where the questions are listed in front of the ask box and
            a second way to reach them would be a duplicate control. */}
        <div className="order-3 ml-auto flex shrink-0 items-center gap-1.5 sm:order-5 sm:ml-0">
          {answer ? (
            <button
              type="button"
              onClick={() => setAnswer(null)}
              aria-label="dismiss the answer"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X size={12} />
            </button>
          ) : null}
          {/* The three questions, behind one ⋯ at the row's right end — the
              phone's row only. The menu shows the same labels and carries each
              hint in its `title`, so nothing the listed buttons say is lost. It
              opens leftwards because its trigger is at the right edge. */}
          <div className="relative shrink-0 md:hidden" ref={presetsRef}>
            <button
              type="button"
              onClick={() => setPresetsOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={presetsOpen}
              aria-label="custodian questions"
              title="ask the custodian one of its three questions"
              disabled={busy}
              className={cn(
                'inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50',
                presetsOpen && 'bg-accent text-foreground',
              )}
            >
              <MoreVertical size={14} />
            </button>
            {presetsOpen ? (
              <div
                role="menu"
                aria-label="custodian questions"
                className="absolute right-0 top-full z-20 mt-1 w-56 overflow-hidden rounded-lg border border-border bg-popover"
              >
                {CUSTODIAN_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    role="menuitem"
                    title={preset.hint}
                    disabled={busy}
                    onClick={() => {
                      setPresetsOpen(false);
                      void ask({ preset: preset.id });
                    }}
                    className={cn(
                      'flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-2.5 py-1.5 text-left last:border-b-0 hover:bg-accent/60 disabled:opacity-50',
                      answer?.preset === preset.id && 'bg-accent',
                    )}
                  >
                    <span className="flex items-center gap-1.5 text-xs text-foreground">
                      {asked?.preset === preset.id ? <Loader2 size={11} className="animate-spin" /> : null}
                      {preset.label}
                    </span>
                    <span className="text-[0.625rem] text-muted-foreground">{preset.hint}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* The wait, in two stages. Immediately: what was sent, so a tap that
          did nothing is visibly not nothing. After `SLOW_HINT_MS`: why it is
          still going, because that is the point a person starts to wonder
          whether to reload the page — which would lose the answer and leave a
          row in the log they never see. */}
      {asked ? (
        <div aria-live="polite" className="border-t border-border/60 px-3 py-2">
          <p className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground">
            <Loader2 size={11} className="mt-0.5 shrink-0 animate-spin" aria-hidden="true" />
            <span className="min-w-0">
              asking{' '}
              {asked.question ? (
                <span className="line-clamp-2 text-foreground" title={asked.question}>
                  “{asked.question}”
                </span>
              ) : (
                presetLabel(asked.preset)
              )}
              …
            </span>
          </p>
          {slow ? (
            <p className="mt-1 pl-[1.1rem] text-xs text-muted-foreground">
              still reading — it runs pi read-only on the machine that owns the checkout, so an answer
              usually lands in a few seconds and a slow machine can take a minute. leave the page open:
              the answer is kept, and the question is already in the log.
            </p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="border-t border-border/60 px-3 py-2 text-xs text-destructive">{error}</p>
      ) : null}

      {answer ? (
        <div className="border-t border-border/60 px-3 py-2">
          <div className="text-sm">
            <Markdown>{answer.answer}</Markdown>
          </div>
          <p className="mt-2 font-mono text-[0.625rem] text-muted-foreground">
            {answer.preset} · {answer.model ?? 'model not reported'} · {(answer.ms / 1000).toFixed(1)}s ·
            read-only, nothing was changed
          </p>
        </div>
      ) : null}
    </section>
  );
}

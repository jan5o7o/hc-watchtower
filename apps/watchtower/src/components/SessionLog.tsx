// The last messages of a session, read where the row is.
//
// A closed session is a record, not a place to work: what a person wants from
// it is what was said, and leaving the page for its chat lost the list they were
// scanning. So the row is a disclosure — closed until asked — and the answer
// opens underneath it, the same shape the custodian log's Q and A rows have.
//
// It is a *peek*, not the chat: the newest few messages only, no composer, no
// tools, no reasoning, no live stream. The page still exists for everything
// else; this is what the list can answer without one.
import { Loader2 } from 'lucide-react';
import { ClampedText } from './Collapsible';
import Markdown from './Markdown';
import UsageFacts from './UsageFacts';
import { useTranscript, type TranscriptItem } from '../hooks/useTranscript';
import { usageOf, type RunUsage } from '../lib/usage';

/**
 * How many turns are shown. A closed session can have hundreds of messages, and
 * the question a list is asked is "what did it end with" — so the tail is the
 * honest window, and the line under it says where the rest lives.
 */
const LAST_TURNS = 6;

type ShownItem = Extract<TranscriptItem, { kind: 'user' | 'assistant' }>;

function isEmpty(item: TranscriptItem): boolean {
  return item.kind !== 'user' && item.kind !== 'assistant';
}

export default function SessionLog({
  sessionId,
  kind,
  usage,
}: {
  sessionId: string;
  /** `terminal` sessions have no transcript by construction — say so, do not ask. */
  kind: string | null;
  /**
   * What the run cost, when it is known: the card's own record for an archived
   * card, the session row's for a closed session. The log is where finished work
   * is read, so the cost belongs at its top — above the messages, because it is
   * a fact about the whole run and not about the last thing it said.
   */
  usage?: RunUsage | null;
}) {
  // The caller mounts this only while its disclosure is open, so "closed rows
  // make no requests" is the mount, not a flag. A closed session's file is also
  // final, hence no interval.
  const transcript = useTranscript(sessionId, kind !== 'terminal', false);
  // The prop is the recorded copy (a card's own, or the session row's). When it
  // is absent the transcript answer carries one: the gateway reads a finished
  // session's usage on the first open, which is how a record written before this
  // existed still says what it cost. The prop wins because a card's copy outlives
  // the session row that produced it.
  const facts =
    usage ??
    (transcript.data?.ok ? usageOf(transcript.data.usage) : null);

  if (kind === 'terminal') {
    return (
      <>
        <p className="border-t border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
          a terminal session has no transcript — its output lived in the pane, not in a file
        </p>
      </>
    );
  }

  if (transcript.isPending) {
    return (
      <>
        <UsageFacts usage={facts} />
        <p className="flex items-center gap-2 border-t border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          reading the log…
        </p>
      </>
    );
  }

  if (!transcript.data) {
    return (
      <>
        <UsageFacts usage={facts} />
        <p className="border-t border-border/60 px-3 py-2.5 text-xs text-destructive">
          could not read the transcript —{' '}
          {transcript.error instanceof Error ? transcript.error.message : 'no answer'}
        </p>
      </>
    );
  }

  if (!transcript.data.ok) {
    return (
      <>
        <UsageFacts usage={facts} />
        <p className="border-t border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
          {transcript.data.missing
            ? 'pi never wrote a transcript for this session, so there is no log to read.'
            : transcript.data.error}
        </p>
      </>
    );
  }

  const items = transcript.data.items.filter((item): item is ShownItem => !isEmpty(item));
  const shown = items.slice(-LAST_TURNS);

  if (shown.length === 0) {
    return (
      <>
        <UsageFacts usage={facts} />
        <p className="border-t border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
          no messages were recorded before this session closed
        </p>
      </>
    );
  }

  return (
    <div>
      <UsageFacts usage={facts} />
      <div className="border-t border-border/60 px-3 pb-3 pt-2">
      {items.length > shown.length ? (
        <p className="mb-2 text-[0.625rem] text-muted-foreground">
          the last {shown.length} of {items.length} messages
        </p>
      ) : null}
      <div className="flex flex-col gap-2.5">
        {shown.map((item) =>
          item.kind === 'user' ? (
            // The question: a filled row, so a Q and an A are one glance apart.
            <div key={item.id} className="rounded-md bg-muted/60 px-2.5 py-1.5">
              <p className="mb-0.5 text-[0.625rem] text-muted-foreground">you</p>
              <p className="whitespace-pre-wrap break-words text-sm">{item.text}</p>
            </div>
          ) : (
            <div key={item.id} className="min-w-0">
              <p className="mb-0.5 text-[0.625rem] text-muted-foreground">pi</p>
              {/* Clamped like anything unbounded in this app: a final answer can
                  be a diff or a table, and the row is a peek. */}
              <ClampedText text={item.text}>
                <div className="text-sm">
                  <Markdown>{item.text}</Markdown>
                </div>
              </ClampedText>
            </div>
          ),
        )}
      </div>
      </div>
    </div>
  );
}

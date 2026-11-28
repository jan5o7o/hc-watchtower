// One session's conversation.
//
// The panel owns its own scrolling: the transcript scrolls, the header and
// composer stay put, so a long reply never pushes the input off screen. On
// phones it takes the whole screen (a small inline box would be unusable for a
// coding transcript); from `lg` up it fills the detail column instead.
//
// Everything is derived from two reads — the session's JSONL and the pane
// footer — because that is all the gateway has. The JSONL is the transcript;
// the footer is the only live model/context/cost signal, since a `/model`
// switch is not recorded in the file.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Brain, Cpu, FolderTree, Info, Loader2, MessagesSquare, Power, RefreshCw, SquareTerminal, X } from 'lucide-react';
import AIMessage from '../components/ui/ai-message';
import AIPromptInput from '../components/ui/ai-prompt-input';
import SkeletonLoader from '../components/ui/skeleton-loader';
import AnimatedTabs from '../components/ui/animated-tabs';
import TabBar from '../components/TabBar';
import Drawer from '../components/ui/smoothui-drawer';
import AILoader from '../components/ui/ai-loader';
import CommandPalette from '../components/CommandPalette';
import { appCommandFor, matchCommands, parseSlashCommand, type SlashCommand } from '../lib/commands';
import { orderConversation } from '../lib/conversation';
import Collapsible, { ClampedText } from '../components/Collapsible';
import DictationMic from '../components/DictationMic';
import { useDictation } from '../hooks/useDictation';
import { appendDictation } from '../lib/dictationText';
import { useCancelSession, useCloseSession } from '../hooks/useSessions';
import ToolCallRow from '../components/ToolCallRow';
import FilePanel from '../components/FileDrawer';
import Markdown from '../components/Markdown';
import MachineDot from '../components/MachineDot';
import { useMachineColors } from '../hooks/useMachineColors';
// Split out: xterm is only fetched when someone actually opens the terminal,
// so the transcript path does not carry a terminal emulator's bytes.
const LiveTerminal = lazy(() => import('../components/LiveTerminal'));
import {
  useModels,
  usePrompt,
  useSessionStatus,
  useSwitchModel,
  useTranscript,
  type LiveModel,
  type TranscriptItem,
  type TranscriptMeta,
} from '../hooks/useTranscript';
import type { SessionRecord } from '../hooks/useSessions';
import { useNav } from '../hooks/useNav';
import { useSttConfig } from '../hooks/useSttConfig';
import { useDrawerFocus } from '../lib/useDrawerFocus';
import { cn } from '../lib/utils';
// One state-tone map for the whole app; see the file for why the label is not
// painted in the raw state hue.
import { STATE_TONE } from '../lib/sessionTone';

/**
 * `ai-message` caps its body at `max-w-prose` even with `bubble={false}`, which
 * is right for a chat column and wrong here: an assistant turn is a full coding
 * transcript (tables, diffs), so it should use the panel's width. The body is
 * the root's last `div`, and its content div is the first child of that.
 */
const FULL_WIDTH =
  '[&>div:last-child]:w-full [&>div:last-child>div:first-child]:w-full [&>div:last-child>div:first-child]:max-w-none';

type UserItem = Extract<TranscriptItem, { kind: 'user' }>;
type AssistantItem = Extract<TranscriptItem, { kind: 'assistant' }>;
type OtherItem = Extract<TranscriptItem, { kind: 'other' }>;

/** One session's four views — `?tab=` carries everything but the default. */
type SessionView = 'chat' | 'terminal' | 'files' | 'details';

function formatTime(at: number | null): string | undefined {
  if (!at) return undefined;
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** A length hint for a collapsed reasoning trace, e.g. "2.4k chars". */
function formatChars(length: number): string {
  if (length < 1_000) return `${length} chars`;
  return `${(length / 1_000).toFixed(1)}k chars`;
}

function UserTurn({ item }: { item: UserItem }) {
  return (
    <div className="fade-in flex w-full justify-end">
      <div className="flex max-w-[85%] flex-col items-end gap-1">
        <div className="rounded-2xl rounded-br-md bg-primary px-3.5 py-2.5 text-sm leading-relaxed text-primary-foreground">
          <div className="whitespace-pre-wrap break-words">{item.text}</div>
        </div>
        {formatTime(item.at) ? (
          <span className="px-1 text-[0.625rem] tabular-nums text-muted-foreground">
            {formatTime(item.at)}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function AssistantTurn({ item, active = false }: { item: AssistantItem; active?: boolean }) {
  return (
    <AIMessage
      bubble={false}
      className={cn('fade-in', FULL_WIDTH)}
      copyText={item.text || undefined}
      from="assistant"
      timestamp={formatTime(item.at)}
    >
      <div className="flex flex-col gap-2">
        {item.reasoning ? (
          <Collapsible
            label={
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                {/* Collapsed but still working: this is the case that looked inert. */}
                <Brain className="h-3 w-3" />
                Thinking · {formatChars(item.reasoning.length)}
                {item.reasoningTruncated ? ' · truncated' : ''}
              </span>
            }
          >
            <ClampedText
              className="mt-1 border-l border-border pl-3"
              text={item.reasoning}
            >
              <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                {item.reasoning}
              </div>
            </ClampedText>
          </Collapsible>
        ) : null}

        {/* The agent's answer is never clamped. Tool output and reasoning are,
            because they are unbounded machine noise; the reply is the thing the
            reader came for, and hiding part of it behind "show more" makes the
            panel lie about what the agent said. */}
        {item.text ? <Markdown>{item.text}</Markdown> : null}

        {item.tools.length === 1 ? (
          <ToolCallRow tool={item.tools[0]} />
        ) : item.tools.length > 1 ? (
          // A coding turn can run dozens of tools. Listing them one by one buries
          // the answer, so a burst collapses to a single summary line that opens
          // on demand; a lone call is cheap enough to show outright.
          <Collapsible
            label={
              <span className="inline-flex items-center gap-1.5">{item.tools.length} tool calls</span>
            }
            defaultOpen={false}
          >
            <div className="flex flex-col gap-1.5">
              {item.tools.map((tool) => (
                <ToolCallRow key={tool.id} tool={tool} />
              ))}
            </div>
          </Collapsible>
        ) : null}
      </div>
    </AIMessage>
  );
}

/**
 * A turn that is in flight: the reader has sent, and the transcript has not
 * copied the finished reply yet.
 *
 * There is nothing to stream. pi writes a message to its JSONL when that message
 * is complete, so what the chat reads is always a *finished* turn; the work
 * happening right now is visible in the live terminal, which is a tab away. This
 * row is the honest placeholder — a loader, the word, and the cancel button —
 * and the transcript replaces it with the real reply.
 */
function InFlightTurn({ cancelling, onCancel }: { cancelling: boolean; onCancel: () => void }) {
  return (
    <AIMessage from="assistant" bubble={false} className={FULL_WIDTH}>
      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[0.625rem] text-muted-foreground">
        <AILoader variant="dots" />
        <span className="min-w-0 max-w-full truncate">working…</span>
        <button
          type="button"
          onClick={onCancel}
          disabled={cancelling}
          title="cancel this turn (sends Escape to pi)"
          className="ml-auto inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md px-2 text-[0.6875rem] text-muted-foreground hover:bg-accent hover:text-destructive disabled:opacity-50"
        >
          <Ban className="h-3 w-3" />
          {cancelling ? 'cancelling…' : 'cancel'}
        </button>
      </div>
    </AIMessage>
  );
}

/** A pi subagent result (or other non-chat entry): clearly secondary. */
function OtherTurn({ item }: { item: OtherItem }) {
  return (
    <div className="fade-in rounded-lg border border-border bg-muted/30 px-3 py-2">
      <div className="mb-1 font-mono text-[0.625rem] text-muted-foreground">
        {item.label}
      </div>
      <ClampedText className="text-muted-foreground" text={item.text}>
        <Markdown>{item.text}</Markdown>
      </ClampedText>
    </div>
  );
}

/** The last `count` non-empty lines, padded so the block keeps a stable height. */
function tailLines(text: string, count: number): string[] {
  const lines = text.split('\n').map((l) => l.trimEnd());
  const tail = lines.slice(-count);
  while (tail.length < count) tail.unshift('');
  return tail;
}

/** `provider/model · thinking · context · cost` — only the parts we know. */
/**
 * The picker's trigger renders whatever `label` it is given, and that button is
 * `w-full` by design, so a long label makes the trigger fight the header for
 * space. Only the model's own name and the thinking level go in the trigger;
 * the provider, context usage and cost are rendered as a quieter line beneath
 * the header row, where they can truncate without crowding anything.
 */
function modelParts(live: LiveModel | null, meta: TranscriptMeta | null) {
  const provider = live?.provider ?? meta?.model?.provider ?? null;
  const model = live?.model ?? meta?.model?.modelId ?? null;
  const thinking = live?.thinkingLevel ?? meta?.thinkingLevel ?? null;
  return {
    name: model ? model.split('/').filter(Boolean).pop() : 'model',
    thinking,
    detail: [provider, model ? `${provider ? '' : ''}${model}` : null, live?.context, live?.cost]
      .filter(Boolean)
      .join(' · '),
    // Just the numbers, for the header's second line: they are short and they
    // change, which is the opposite of the model name next to them.
    usage: [live?.context, live?.cost].filter(Boolean).join(' · '),
  };
}

export default function SessionChat({
  session,
  onClose,
  onOpenProject,
}: {
  session: SessionRecord;
  onClose: () => void;
  /** Opens the project this session belongs to. Absent for a direct session. */
  onOpenProject?: (projectId: string, projectName: string | null) => void;
}) {
  // A shell has no transcript, no turn and no model: asking for them would be a
  // request per poll that can only ever 404.
  const isShell = session.kind === 'terminal';
  // The header names the machine, so the header draws its colour too — the same
  // palette every other surface reads, by this session's gateway id.
  const colors = useMachineColors();
  const transcript = useTranscript(session.id, !isShell);
  const status = useSessionStatus(session.id, !isShell);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const models = useModels(session.machine_id, refreshNonce, !isShell);
  const prompt = usePrompt(session.id);
  const cancel = useCancelSession();
  const closeSession = useCloseSession();
  // Terminating is destructive and irreversible, so it is two clicks: the first
  // arms it, the second within three seconds ends the program on its machine.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  // The reader's own message is shown the moment they send it. Waiting for the
  // transcript poll (a file write on another machine, then a 3s fetch) made a
  // sent message look like it had been swallowed.
  const [pendingUser, setPendingUser] = useState<{ id: string; key: string; text: string; sentAt: number }[]>([]);
  const switchModel = useSwitchModel(session.id);

  const [text, setText] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // Dictation appends to what is already typed — it is an input method, not a
  // send button. The error is surfaced where every other composer line goes.
  // Whether this gateway can transcribe at all — a microphone that only
  // answers 503 is worse than no microphone.
  const stt = useSttConfig();
  const dictation = useDictation(
    { project: session.project_name, session: session.title ?? session.agent_name, machine: session.machine_id },
    (spoken) => {
      setText((previous) => appendDictation(previous, spoken));
      setNotice('dictated — press enter to send');
    },
  );
  // `RECORDING_REVEAL_MS` after the tap — the earliest moment the status line may
  // say what it is doing (`lib/dictationState.ts`).
  const listening = dictation.state === 'listening' && dictation.revealed;
  const paletteCommands = useMemo(() => matchCommands(text), [text]);
  // One index, clamped, shared by the highlight and by Enter. Reading a raw
  // `paletteIndex` on Enter was a real bug: narrow the list with the arrows held
  // over from a longer one and the palette painted the top row while Enter used
  // the stale offset — so `/`, ↓, ↓, `ref`, Enter *displayed* `/refresh`
  // highlighted and sent the literal `/ref` to pi (measured against the session
  // JSONL, which recorded "text":"/ref").
  const paletteActive =
    paletteCommands.length === 0 ? 0 : Math.min(paletteIndex, paletteCommands.length - 1);
  const [pickerNonce, setPickerNonce] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // True once the reader has intentionally scrolled up; auto-scroll pauses
  // until they come back to the bottom.
  const parkedRef = useRef(false);

  const items = transcript.data?.ok ? transcript.data.items : [];

  useEffect(() => {
    if (pendingUser.length === 0) return;
    const delivered = new Set(items.filter((i) => i.kind === 'user').map((i) => i.text.trim()));
    setPendingUser((prev) => prev.filter((p) => !delivered.has(p.text.trim())));
  }, [items, pendingUser.length]);
  const meta = transcript.data?.ok ? transcript.data.meta : null;

  const live = status.data;
  const liveModel = live && (live.provider || live.model) ? live : null;
  const { detail: modelDetail, usage: modelUsage, name: modelName, thinking: modelThinking } = modelParts(liveModel, meta);

  const last = items[items.length - 1];
  // A turn is in flight when the newest thing in the transcript is the user's
  // own message. That is the only honest signal available: the reply lands in
  // the JSONL when it is finished, so there is nothing to stream from.
  const awaitingReply = session.state === 'running' && last?.kind === 'user';

  // Work can be happening behind a *collapsed* block: pi writes a message when it
  // completes, so a tool-calling turn already has transcript content while it is
  // still running. Two signals, because no single one is always available:
  //   * `awaitingReply`      the reader has just spoken
  //   * a transcript tool still without a result — pi writes a message when it
  //     completes, so mid-turn the last item is already an assistant turn.
  const lastTurn = items[items.length - 1];
  const toolInFlight =
    lastTurn?.kind === 'assistant' && lastTurn.tools.some((tool) => tool.result === null);
  // `pendingUser.length` is the important one on a *fresh* session: the
  // transcript is still empty, so there is no last item to reason about, and the
  // reader's own send is the only evidence that work is starting.
  const turnActive = pendingUser.length > 0 || awaitingReply || toolInFlight;

  // A turn is done when the transcript reports it — the poll in
  // `useTranscript` is the only clock the chat needs now.
  //
  // Which assistant content is on screen: the transcript, the reader's pending
  // messages, and one placeholder while a turn is in flight. There are no
  // provisional rows any more — nothing arrives faster than the transcript.
  const rows = useMemo(
    () =>
      orderConversation({
        itemIds: items.map((item) => item.id),
        pending: pendingUser,
        below: turnActive ? [{ key: 'live', startedAt: Number.POSITIVE_INFINITY }] : [],
      }),
    [items, pendingUser, turnActive],
  );


  const switchError =
    switchModel.error?.message ??
    (switchModel.data && !switchModel.data.ok ? switchModel.data.error : undefined);

  // The dropdown owns its own selection, so once an option is clicked its
  // button stops showing `label`. Remounting it clears that — on failure so the
  // chip snaps back to the model actually running, on success when the footer
  // poll reports the new model.
  useEffect(() => {
    if (switchModel.data && !switchModel.data.ok) setPickerNonce((n) => n + 1);
  }, [switchModel.data]);
  useEffect(() => {
    if (switchModel.error) setPickerNonce((n) => n + 1);
  }, [switchModel.error]);

  const modelKey = `${liveModel?.provider ?? meta?.model?.provider ?? ''}/${
    liveModel?.model ?? meta?.model?.modelId ?? ''
  }`;

  // Grouped by provider, because that is how the modal is organised: one tab per
  // provider, two columns of models. 500+ openrouter entries in a flat dropdown
  // was exactly the wrong shape for this.
  const groups = useMemo(() => {
    const byProvider = new Map<string, { value: string; name: string; scoped: boolean }[]>();
    for (const option of models.data?.models ?? []) {
      const list = byProvider.get(option.provider) ?? [];
      list.push({ value: `${option.provider}/${option.id}`, name: option.name, scoped: option.scoped === true });
      byProvider.set(option.provider, list);
    }
    return [...byProvider.entries()]
      .map(([provider, items]) => ({ provider, items: items.sort((a, b) => a.name.localeCompare(b.name)) }))
      .sort((a, b) => a.provider.localeCompare(b.provider));
  }, [models.data]);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [provider, setProvider] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  // The vendored drawer cannot take `onOpenAutoFocus` (its prop interface is
  // closed), and without it focus stays on `<body>` while 23 background nodes go
  // `aria-hidden` — the trap is armed and never entered. See the hook for the
  // measurement; it focuses the picker's first control once the children have
  // mounted through the `AnimatePresence`.
  const pickerFocusRef = useDrawerFocus<HTMLDivElement>(pickerOpen);

  const SCOPED = 'scoped';
  const activeProvider = provider ?? SCOPED;
  const visibleModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const labelled = (group: { provider: string }, m: { name: string }) => ({ name: `${group.provider} · ${m.name}` });
    const items =
      activeProvider === SCOPED
        ? // pi's own curated subset — what its `/model` picker calls "scoped" —
          // with the provider kept in each row. If a machine has no curated list,
          // showing everything beats showing nothing.
          (() => {
            const curated = groups.flatMap((group) =>
              group.items.filter((m) => m.scoped).map((m) => ({ ...m, ...labelled(group, m) })),
            );
            return curated.length > 0
              ? curated
              : groups.flatMap((group) => group.items.map((m) => ({ ...m, ...labelled(group, m) })));
          })()
        : (groups.find((g) => g.provider === activeProvider)?.items ?? []);
    return needle ? items.filter((m) => `${m.name} ${m.value}`.toLowerCase().includes(needle)) : items;
  }, [groups, activeProvider, query]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    parkedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight > 80;
    // The picker's panel is fixed-positioned once, from the trigger's rect, and
    // never repositioned. Closing it (by remounting the dropdown) is better than
    // leaving it hovering over content that has since scrolled underneath.
    if (document.querySelector('[aria-label="Dropdown options"]')) setPickerNonce((n) => n + 1);
  }, []);

  // Layout changes that move the trigger (soft keyboard, rotation, a resized
  // window) leave the portalled panel behind, so any size change of the panel
  // itself closes it. A ResizeObserver catches all of those; a window resize
  // listener alone misses the keyboard, which is the common case on a phone.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(() => {
      if (document.querySelector('[aria-label="Dropdown options"]')) setPickerNonce((n) => n + 1);
    });
    observer.observe(root);
    const onResize = () => {
      if (document.querySelector('[aria-label="Dropdown options"]')) setPickerNonce((n) => n + 1);
    };
    window.addEventListener('resize', onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, []);

  useEffect(() => {
    // New session: nothing to preserve, and the reader has not scrolled yet.
    parkedRef.current = false;
  }, [session.id]);

  const scrollToEnd = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  // Follow the bottom on every render: a resize, a tool block opening, or a new
  // item moves it, and jumping only on the coarse events made the panel lag a
  // full screen behind a long answer. The rAF keeps it to one write per frame,
  // and `parkedRef` still means "the reader scrolled up, leave them".
  useEffect(() => {
    if (parkedRef.current) return;
    const frame = requestAnimationFrame(() => scrollToEnd());
    return () => cancelAnimationFrame(frame);
  });

  const canSend = session.state === 'running' && text.trim().length > 0 && !prompt.isPending;
  // A terminal only exists while the pane does; a closed/failed session has no
  // pty to attach to, so the toggle disappears rather than failing on click.
  const canAttach = session.state === 'running';

  /**
   * Which of the session's views is showing, read from the URL (`?tab=files`)
   * instead of held in this component.
   *
   * It was a `useState`, and that made the file drawer something only a click
   * could open: a link could not name it, a reload dropped it, and the drawer's
   * own check had to *search* the tab row for the `Files` button and press it
   * before it could measure anything. A view is a place, so it belongs in the
   * address. The transcript is the default and therefore absent — a session's
   * URL stays short for the common case. A stale or impossible value (a
   * `?tab=terminal` on a session with no pty, `?tab=details` on a shell) falls
   * back to the view this session actually has, never to an empty panel.
   */
  const nav = useNav();
  const views: SessionView[] = isShell
    ? ['terminal', 'files']
    : canAttach
      ? ['chat', 'terminal', 'files', 'details']
      : ['chat', 'files', 'details'];
  const wanted = nav.sessionTab as SessionView | null;
  const view: SessionView = wanted && views.includes(wanted) ? wanted : isShell ? 'terminal' : 'chat';
  const setView = (next: SessionView) => {
    // `replace`: a tab is a view of this page, not a new page — back should
    // leave the session, not walk through the tabs you looked at first. `chat`
    // is the default, so it is the one value the URL does not spell out.
    nav.setMany({ sessionTab: next === 'chat' ? null : next }, { replace: true });
  };

  const noMessages =
    transcript.data !== undefined &&
    !transcript.data.ok &&
    (transcript.data.missing === true || /no readable messages/i.test(transcript.data.error));
  const transcriptError =
    transcript.data && !transcript.data.ok && !noMessages ? transcript.data.error : null;


  /** Runs a command the browser handles; no prompt is sent. */
  const runAppCommand = (command: SlashCommand) => {
    setText('');
    setPaletteIndex(0);
    switch (command.name) {
      case 'model':
        setPickerOpen(true);
        break;
      case 'cancel':
        cancel.mutate(session.id);
        setNotice('interrupting the turn…');
        break;
      case 'close':
        closeSession.mutate(session.id, { onSuccess: () => onClose() });
        setNotice('closing this session’s workspace…');
        break;
      case 'refresh':
        void transcript.refetch();
        setNotice('re-read the transcript');
        break;
      default:
        setNotice(`/${command.name} is not wired up here`);
    }
  };

  return (
    <div
      ref={rootRef}
      className="fixed inset-x-0 bottom-0 top-[var(--site-header-h)] z-30 flex flex-col bg-background lg:static lg:z-auto lg:min-h-0 lg:flex-1"
    >
      {/* The panel starts *below* the site-wide header on a phone, not over it:
          the header is where the trail and the navigation trigger live now, so
          covering it would take both away from the one view that needs them
          most. No trail or menu button of its own — the header draws those. */}
      <header className="shrink-0 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            {/* The title owns its whole line, on every device class. It used to
                share that line with the project chip, and the chip does not
                shrink while the title does — so at 420px, with the model's name
                beside both of them, the row left the title 38px of the 344 it
                needs: `Fix …` and no way to read what you were looking at.
                The two things that crowded it are both *about* the session
                rather than being it, so they moved out of its way: the chip
                (which is also a place, like the machine next to it) went down to
                the metadata line, and the model's *name* waits for `sm` where
                there is room for it. */}
            <div className="truncate text-sm font-medium">{session.title ?? session.agent_name}</div>
            {/* Status on the line under the title, then the project, then the
                place and the live numbers. One line of metadata either way, so
                the header stays two lines tall on every device class: phone,
                tablet/wide foldable, desktop. The pill and the chip do not
                shrink and the metadata does, so a narrow phone truncates the
                numbers and never the state — and the chip is capped, because a
                64-character project name is a label, not a reason to push the
                numbers off the row. */}
            <div className="mt-0.5 flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'shrink-0 rounded-full border px-2 py-0.5 text-[0.625rem] font-medium',
                  STATE_TONE[session.state] ?? STATE_TONE.closed,
                )}
              >
                {session.state}
              </span>
              {/* A session is a project's session, so the project is one tap away
                  rather than something you have to remember the name of. */}
              {session.project_id && onOpenProject ? (
                <button
                  type="button"
                  onClick={() => onOpenProject(session.project_id!, session.project_name)}
                  title="open the project this session belongs to"
                  className="max-w-[45%] shrink-0 truncate rounded-full border border-border px-1.5 py-0.5 font-mono text-[0.625rem] text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  {session.project_name ?? session.project_id}
                </button>
              ) : null}
              <span className="flex min-w-0 flex-1 items-center gap-1 font-mono text-[0.625rem] text-muted-foreground">
                <MachineDot color={colors.colorFor(session.machine_id)} label={session.machine_id} />
                <span className="min-w-0 truncate">
                  {session.machine_id} · {session.workspace_id ?? '—'}
                  {session.pane_id ? ` · ${session.pane_id}` : ''}
                  {modelUsage ? ` · ${modelUsage}` : ''}
                </span>
              </span>
            </div>
          </div>

          {/* A shell has no model: the picker would be a control that changes nothing. */}
          {session.kind === 'terminal' ? null : (
            // The model on the right, level with the title, and still the control
            // that opens the picker. From `sm` up the name alone fits one line;
            // the full provider/model/context string is in the title, and the
            // numbers are on the line under the title.
            //
            // Below `sm` it is the icon alone — a 36px ghost like every other
            // icon-only button (measured 36 × 36 at 420). The name costs 166px
            // there, and 166px of a model name is what left a 344px session
            // title showing five characters. It is not lost: the picker this
            // opens says it, the `title` here says the whole
            // provider/model/context, and Details lists it — and what a phone
            // header can hold one of is the session's own name.
            <button
            type="button"
            onClick={() => setPickerOpen(true)}
            aria-label={`model: ${modelName} — change it`}
            title={live?.raw ?? modelDetail ?? 'change model'}
            className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-1.5 text-left font-mono text-[0.625rem] text-muted-foreground hover:bg-accent hover:text-foreground sm:max-w-[42%] sm:justify-start lg:max-w-[50%]"
          >
            {switchModel.isPending ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
            ) : (
              <Cpu className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            )}
            {/* The name itself waits for `sm`, where the title has room to give;
                the thinking level waits for the name, because dropping a suffix
                reads better than truncating one. */}
            <span className="hidden min-w-0 truncate sm:block">
              {modelName}
              {modelThinking ? <span className="hidden sm:inline"> · {modelThinking}</span> : null}
            </span>
          </button>
          )}

          {/* Two different verbs, deliberately adjacent: `terminate` ends the
              program in hc (kill + rm), `close` only leaves the panel. */}
          <button
            type="button"
            onClick={() => {
              if (!armed) {
                setArmed(true);
                return;
              }
              setArmed(false);
              closeSession.mutate(session.id, { onSuccess: () => onClose() });
            }}
            disabled={closeSession.isPending}
            aria-label={armed ? 'confirm terminate session' : 'terminate session'}
            title={
              armed
                ? 'click again to terminate — the terminal is killed on its machine'
                : 'terminate this session: kills the program in herdr-core and removes the terminal'
            }
            className={cn(
              'inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md px-1.5 text-muted-foreground',
              armed
                ? 'bg-destructive/15 text-destructive hover:bg-destructive/25'
                : 'hover:bg-destructive/10 hover:text-destructive',
            )}
          >
            {closeSession.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Power className="h-4 w-4" />}
            {armed ? <span className="text-[0.625rem] font-medium">terminate?</span> : null}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="close"
            title="close the panel — the session keeps running"
            className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {switchError ? (
          <p className="mt-1 text-[0.625rem] text-destructive" title={switchError}>
            {switchError}
          </p>
        ) : null}
      </header>

      {/* Four views of one session, switched like tabs: the transcript, the
          real terminal, its files, its details. Each takes the whole panel; the
          chat body stays mounted (hidden) so switching back keeps the reader's
          place in the transcript.

          It is `TabBar` — the same 36 px row, 12 px icons and 2 px underline as
          the project page and the two indexes — not the vendored segment group
          it used to be. That group sat on a `p-0.5` inset inside a `py-1`
          wrapper, so this bar measured 48 px tall against every other bar's 36:
          twelve pixels of chrome taken from the transcript, in the one panel
          where vertical space is the scarcest thing on the page. The wrapper is
          a bare `px-3` now, so the bar's own hairline is the only rule under it
          and the tabs start on the header's text edge. */}
      <div className="px-3">
        <TabBar
          label="session view"
          value={view}
          onChange={(id) => {
            // `terminal` only exists while the pty does; its tab is not rendered
            // then, so this catches a URL that asked for it anyway.
            if (id === 'terminal' && !canAttach) {
              setView('chat');
              return;
            }
            setView(id === 'terminal' || id === 'files' || id === 'details' ? id : 'chat');
          }}
          // A shell has no conversation and no model to describe, so the chat
          // and details tabs would be empty rooms: it gets the pty and its
          // files, nothing else.
          items={
            session.kind === 'terminal'
              ? [
                  { id: 'terminal', label: 'Terminal', icon: SquareTerminal },
                  { id: 'files', label: 'Files', icon: FolderTree },
                ]
              : [
                  { id: 'chat', label: 'Chat', icon: MessagesSquare },
                  ...(canAttach ? [{ id: 'terminal', label: 'Terminal', icon: SquareTerminal }] : []),
                  { id: 'files', label: 'Files', icon: FolderTree },
                  { id: 'details', label: 'Details', icon: Info },
                ]
          }
        />
      </div>

      {canAttach && view === 'terminal' ? (
        <div className="flex min-h-0 flex-1 flex-col px-3 py-2">
          <Suspense
            fallback={
              <div className="flex min-h-0 flex-1 items-center justify-center rounded-md border border-border bg-card font-mono text-[0.625rem] text-muted-foreground">
                loading terminal…
              </div>
            }
          >
            <LiveTerminal sessionId={session.id} fill />
          </Suspense>
        </div>
      ) : null}

      {(view === 'files' || view === 'details') && (
        <div className="flex min-h-0 flex-1 flex-col px-3 py-2">
          <FilePanel
            sessionId={session.id}
            tab={view}
            onTabChange={(next) => setView(next)}
            details={{
              title: session.title ?? session.agent_name ?? 'session',
              projectName: session.project_name ?? null,
              machineId: session.machine_id,
              workspaceId: session.workspace_id,
              paneId: session.pane_id,
              agentName: session.agent_name,
              state: session.state,
              modelLabel: modelDetail || null,
              messages: items.filter((i) => i.kind === 'user' || i.kind === 'assistant').length,
              toolCalls: items.reduce((n, i) => n + (i.kind === 'assistant' ? i.tools.length : 0), 0),
              createdAt: session.created_at,
              lastSeen: session.last_seen,
              // The run's recorded cost — the same numbers the archived card
              // and the closed session's log carry. A live session's read is
              // refreshed when its turn settles, so this is "what it has cost so
              // far", not a projection.
              usage: session.usage ?? null,
            }}
          />
        </div>
      )}

      <div
        className={cn(
          'relative flex min-h-0 flex-1 flex-col',
          view !== 'chat' && 'hidden',
        )}
      >
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
      >
        {transcript.isPending && (
          <div className="space-y-2">
            <SkeletonLoader className="h-12 w-2/3" />
            <SkeletonLoader className="h-16 w-1/2" />
          </div>
        )}

        {noMessages && (
          <div className="mx-auto max-w-sm rounded-lg border border-border bg-card px-4 py-6 text-center">
            <p className="text-sm">No messages yet.</p>
            <p className="mt-1 text-xs text-muted-foreground">
              pi writes the transcript when the session gets its first message. Say something below.
            </p>
          </div>
        )}

        {transcriptError && (
          <p className="px-2 py-6 text-center text-xs text-destructive">{transcriptError}</p>
        )}

        {rows.map((row) => {
          if (row.kind === 'pending') {
            // Sent but not yet in the transcript: an ordinary turn, in its place
            // in time rather than appended to the bottom.
            return (
              <UserTurn
                key={row.key}
                item={{ kind: 'user', id: row.message.id, text: row.message.text, at: row.message.sentAt }}
              />
            );
          }
          if (row.kind === 'turn') {
            return (
              <InFlightTurn
                key="live"
                cancelling={cancel.isPending}
                onCancel={() => cancel.mutate(session.id)}
              />
            );
          }
          const item = items[row.index];
          if (!item) return null;
          if (item.kind === 'user') return <UserTurn key={item.id} item={item} />;
          if (item.kind === 'assistant') {
            // The last assistant turn is the one in flight, if anything is.
            return (
              <AssistantTurn
                key={item.id}
                item={item}
                active={turnActive && row.index === items.length - 1}
              />
            );
          }
          return <OtherTurn key={item.id} item={item} />;
        })}

      </div>

      {cancel.data && !cancel.data.ok ? (
        <p className="border-t border-border px-3 py-2 text-xs text-destructive">
          cancel: {cancel.data.error}
        </p>
      ) : null}

      {session.error && (
        <p className="border-t border-border px-3 py-2 text-xs text-destructive">{session.error}</p>
      )}

      <div
        className="relative shrink-0 border-t border-border px-3 py-2"
        onKeyDown={(event) => {
          if (paletteCommands.length === 0) return;
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setPaletteIndex((i) => (i + 1) % paletteCommands.length);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setPaletteIndex((i) => (i - 1 + paletteCommands.length) % paletteCommands.length);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            // Dismiss without destroying what was typed.
            setText('');
          }
        }}
      >
        <CommandPalette
          commands={paletteCommands}
          index={paletteActive}
          onIndexChange={setPaletteIndex}
          onPick={runAppCommand}
        />
        <AIPromptInput
          aria-label="message this session"
          placeholder={
            session.state === 'running'
              ? 'message this session…'
              : session.state === 'closed'
                ? 'this session is closed'
                : `session is ${session.state}`
          }
          value={text}
          // A new query is a new list, so the highlight goes back to the top. Only
          // the arrows move it after that; they do not touch the text.
          onValueChange={(next) => {
            setText(next);
            setPaletteIndex(0);
          }}
          onSubmit={(value) => {
            if (!canSend || !value.trim()) return;
            const value2 = value;

            // Enter is the composer's own submit, so this is where the palette
            // gets its chance: a highlighted command runs instead of sending.
            const highlighted = paletteCommands[paletteActive];
            const typed = parseSlashCommand(value2);
            if (highlighted && typed && !typed.escaped) {
              if (highlighted.layer === 'app') {
                runAppCommand(highlighted);
                return;
              }
              // A pi command with no arguments: send it as-is so pi sees it.
            }
            // `//text` sends a literal leading slash.
            const text = typed?.escaped ? typed.args : value2.trim();
            setText('');
            setPendingUser((prev) => [...prev, { id: `local-${Date.now()}`, key: 'local', text, sentAt: Date.now() }]);
            // Send means "show me what happens": clear the parked state and move
            // now, then again on the next frame once the bubble is in the DOM.
            parkedRef.current = false;
            scrollToEnd();
            requestAnimationFrame(scrollToEnd);
            prompt.mutate(text, {
              onError: () => {
                // Delivery failed: drop the echo rather than leaving a message on
                // screen that never reached the agent.
                setPendingUser((prev) => prev.filter((p) => p.text !== text));
              },
            });
          }}
          disabled={session.state !== 'running' || prompt.isPending}
          className="w-full"
        >
          {/* Dictation sits where the composer already keeps its verbs, and takes
              the attach button's shape rather than the 36 px ghost: it is one of a
              row of small controls inside a vendored component. The control itself
              is shared with the board's card fields, because "is it still on?"
              must read the same in both places. */}
          {dictation.supported && stt?.enabled ? (
            <DictationMic
              variant="composer"
              state={dictation.state}
              revealed={dictation.revealed}
              pending={dictation.pending}
              seconds={dictation.seconds}
              target="the message"
              onToggle={() => {
                dictation.clearError();
                dictation.toggle();
              }}
              disabled={session.state !== 'running' || prompt.isPending}
            />
          ) : null}
        </AIPromptInput>
        <div className="mt-1.5 h-4 px-1 text-xs">
          {dictation.error ? (
            <span className="text-destructive">{dictation.error}</span>
          ) : listening ? (
            <span className="text-muted-foreground">
              listening {Math.floor(dictation.seconds / 60)}:{String(dictation.seconds % 60).padStart(2, '0')}
              {dictation.pending > 0 ? ` · sending ${dictation.pending === 1 ? 'a phrase' : `${dictation.pending} phrases`}…` : ' · speak, then pause'}
            </span>
          ) : null}
          {prompt.isPending && !dictation.error && <span className="text-muted-foreground">sending…</span>}
          {prompt.data && !prompt.data.ok && <span className="text-destructive">{prompt.data.error}</span>}
          {prompt.data?.ok && <span className="text-muted-foreground">delivered</span>}
          {notice && !listening && !dictation.error ? <span className="text-muted-foreground">{notice}</span> : null}
        </div>
      </div>

      {/* The model picker: provider tabs over a two-column grid. 500+ models in
          one scrolling list was unusable, and a provider is the axis people
          actually think in. */}
      </div>

      <Drawer
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        side="bottom"
        title="model"
        description={activeProvider ? `${groups.find((g) => g.provider === activeProvider)?.items.length ?? 0} available` : 'loading…'}
      >
        <div ref={pickerFocusRef} className="flex max-h-[60vh] flex-col gap-3 overflow-hidden px-1 pb-2">
          {models.isPending ? (
            <p className="py-6 text-center text-xs text-muted-foreground">loading models…</p>
          ) : models.isError ? (
            <p className="py-6 text-center text-xs text-destructive">could not load the model list</p>
          ) : (
            <>
              <AnimatedTabs
                tabs={[
                  {
                    id: SCOPED,
                    label: `scoped ${
                      groups.reduce((n, g) => n + g.items.filter((m) => m.scoped).length, 0) ||
                      groups.reduce((n, g) => n + g.items.length, 0)
                    }`,
                  },
                  ...groups.map((group) => ({ id: group.provider, label: `${group.provider} ${group.items.length}` })),
                ]}
                activeTab={activeProvider ?? ''}
                onChange={(id) => {
                  setProvider(id);
                  setQuery('');
                }}
                variant="pill"
                // The group's own `p-1` inset is removed here rather than in the
                // vendored file: `cn` is `twMerge`, so the caller wins. Without
                // it this row is 44 px where every other tab row in the app is
                // 36 — the provider pills are already 36 px buttons, and the
                // inset was the only thing making the row taller. It keeps the
                // pill look (this is a filter over a list inside a sheet, not a
                // view of the page), it just stands on the same row height.
                className="p-0"
              />

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRefreshNonce((n) => n + 1)}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <RefreshCw className="h-3 w-3" />
                  refresh
                </button>
                <span className="truncate text-[0.625rem] text-muted-foreground">
                  {models.data
                    ? `${models.data.cached ? 'cached' : 'fresh'} · read ${new Date(models.data.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                    : ''}
                </span>
              </div>

              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="filter…"
                aria-label="filter models"
                className="min-h-9 w-full rounded-md border border-input bg-muted px-3 text-sm outline-none focus:ring-1 focus:ring-ring"
              />

              <div className="min-h-0 flex-1 overflow-y-auto">
                {visibleModels.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">no models match</p>
                ) : (
                  <div className="grid grid-cols-2 gap-1.5">
                    {visibleModels.map((model) => {
                      const current = (live?.model ?? meta?.model?.modelId ?? '') === model.value.split('/').slice(1).join('/');
                      return (
                        <button
                          key={model.value}
                          type="button"
                          disabled={switchModel.isPending}
                          onClick={() => {
                            switchModel.mutate(model.value);
                            setPickerOpen(false);
                          }}
                          title={model.value}
                          className={cn(
                            'flex min-h-10 items-center rounded-md px-2.5 py-1.5 text-left text-xs transition-colors disabled:opacity-50',
                            current ? 'bg-success/10 text-foreground' : 'hover:bg-accent',
                          )}
                        >
                          <span className="truncate">{model.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {switchError ? <p className="text-xs text-destructive">{switchError}</p> : null}
        </div>
      </Drawer>
    </div>
  );
}

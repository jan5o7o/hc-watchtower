// One form for a board card, in both of its lives: creating a card above the
// board and editing an existing one in the sheet.
//
// It is one component because the fields are one thing — a title, scope for the
// agent, the done test, the branch — and because a second copy of this markup
// would drift the moment either gained a field. The two lives differ only in
// what is filled in and where the buttons live: the create form carries its own
// row, the sheet puts the same buttons in the drawer's footer (a `form=` target
// is why the form has an id) so they cannot scroll away behind a phone keyboard.
//
// `blockedReason` is edit-only: a card is created unblocked, and the reason is
// written by a person when it stops moving.
//
// The first three fields carry a microphone, because they are the ones a person
// writes prose in (a title, a scope, a done test) and a phone keyboard is the
// worst tool for all three. There is **one** dictation session for the form, not
// one per field: a phrase belongs to the field its microphone was tapped beside
// (`dictating` here), tapping another microphone hands the sentence over, and
// only one engine call can be in flight anyway (`hooks/useDictation.ts`).
//
// On the create form `add` is a split button: the label is the common case (the
// card waits in `backlog`) and the caret is the same four things a person means
// by it — backlog, ready, start now, or queue. The choices come from the caller
// (`choicesOf`), so the rule about which of them can be honoured lives in
// `lib/board.ts` beside the other board rules rather than in the form's markup.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Loader2, Plus } from 'lucide-react';
import { cn } from '../lib/utils';
import { DEFAULT_CREATE_ACTION, doneTestChoices, type CreateAction, type CreateChoice } from '../lib/board';
import { useDictation } from '../hooks/useDictation';
import { useSttConfig } from '../hooks/useSttConfig';
import { dictationInto } from '../lib/dictationText';
import DictationMic from './DictationMic';

/** The writable text fields of a card. Everything here is a string, '' = unset. */
export interface TaskDraft {
  title: string;
  brief: string;
  acceptance: string;
  branch: string;
  blockedReason: string;
}

/** The subset of a card this form reads, so the board's type does not leak in. */
export interface EditableTask {
  title: string;
  brief: string;
  acceptance: string | null;
  branch: string | null;
  blockedReason: string | null;
}

export const EMPTY_DRAFT: TaskDraft = { title: '', brief: '', acceptance: '', branch: '', blockedReason: '' };

/** The fields a microphone writes into. The branch is a `git` ref and the
 *  blocked reason is a note to a person; neither is dictated. */
const DICTATED = ['title', 'brief', 'acceptance'] as const;
type DictatedField = (typeof DICTATED)[number];

const FIELD_NAME: Record<DictatedField, string> = {
  title: 'card title',
  brief: 'card scope',
  acceptance: 'done test',
};

export function draftOf(task: EditableTask): TaskDraft {
  return {
    title: task.title,
    brief: task.brief ?? '',
    acceptance: task.acceptance ?? '',
    branch: task.branch ?? '',
    blockedReason: task.blockedReason ?? '',
  };
}

/** '' and whitespace mean "unset", which is `null` on the wire, not an empty string. */
function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Only what actually changed, because a PATCH that resends every field is a write
 * with no reason behind it: `updatedAt` moves for a save that changed nothing, and
 * the board's "edited in watchtower" liveness would then be lying.
 */
export function patchOf(task: EditableTask, draft: TaskDraft): Record<string, string | null> {
  const patch: Record<string, string | null> = {};
  const pairs: Array<[keyof TaskDraft, string | null]> = [
    ['title', draft.title.trim()],
    ['brief', draft.brief.trim()],
    ['acceptance', nullable(draft.acceptance)],
    ['branch', nullable(draft.branch)],
    ['blockedReason', nullable(draft.blockedReason)],
  ];
  for (const [key, next] of pairs) {
    const current = task[key] ?? '';
    if ((current ?? '') !== (next ?? '')) patch[key] = next;
  }
  return patch;
}

export interface TaskFormProps {
  /** Must be unique on the page: the sheet's footer buttons submit by this id. */
  id: string;
  initial?: TaskDraft;
  /** `action` is what the create form's split button was asked for; a form that
   *  has no choices (the sheet) ignores it and the default is `backlog`. */
  onSubmit: (draft: TaskDraft, action: CreateAction) => void;
  /**
   * The create form's four ways to add. Present = `add` is a split button; absent
   * = one plain submit (the sheet's `save`).
   *
   * A function of the draft, not a list: whether `add and start` can be honoured
   * depends on the done test and the scope a person is still typing.
   */
  choicesOf?: (draft: TaskDraft) => CreateChoice[];
  busy?: boolean;
  error?: string | null;
  note?: string;
  /** Edit mode only: a card is created unblocked. */
  showBlockedReason?: boolean;
  /** The create form sits above the board and stays two rows tall. */
  compact?: boolean;
  /** The sheet renders its buttons in the drawer footer instead. */
  hideActions?: boolean;
  submitLabel?: string;
  onCancel?: () => void;
  autoFocus?: boolean;
  /** Names the project a phrase belongs to, so the transcriber knows the words. */
  dictationContext?: { project?: string | null };
  /**
   * The branches this project has a worktree on, for the branch field's own
   * datalist. A card's branch is not decoration: a start in that branch goes to
   * its worktree when there is one, so the list is what makes the tag visible
   * instead of a string a person has to remember exactly.
   */
  worktreeBranches?: string[];
  /** branch → checkout path, for the line that says where a tagged card runs. */
  worktreePaths?: Record<string, string>;
  /**
   * The done tests this project has used before, for the field's dropdown
   * (`doneTestChoices`). Order is the caller's; the form drops the one already
   * typed and draws nothing at all when there is none.
   */
  doneTests?: string[];
}

export default function TaskForm({
  id,
  initial = EMPTY_DRAFT,
  onSubmit,
  choicesOf,
  busy = false,
  error = null,
  note,
  showBlockedReason = false,
  compact = false,
  hideActions = false,
  submitLabel = 'add',
  onCancel,
  autoFocus = false,
  dictationContext,
  doneTests = [],
  worktreeBranches = [],
  worktreePaths = {},
}: TaskFormProps) {
  const [draft, setDraft] = useState<TaskDraft>(initial);
  const set = (key: keyof TaskDraft) => (event: { target: { value: string } }) =>
    setDraft((current) => ({ ...current, [key]: event.target.value }));
  const canSubmit = draft.title.trim() !== '' && !busy;

  // One dictation session, aimed by `dictating`. The ref is what the phrase
  // callback reads: it is created once, so it must not close over a render's
  // state — a phrase finalized after a re-render still lands in the right field.
  const [dictating, setDictating] = useState<DictatedField | null>(null);
  const dictatingRef = useRef<DictatedField | null>(null);
  const stt = useSttConfig();
  const dictation = useDictation(
    { project: dictationContext?.project ?? null },
    useCallback((spoken: string) => {
      const field = dictatingRef.current;
      if (!field) return;
      setDraft((current) => dictationInto(current, field, spoken));
    }, []),
  );

  // The split button's menu: a disclosure, so it closes on a pick, on Escape and
  // on a press anywhere else — the same three the project header's split button
  // answers to.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const toggleDictation = (field: DictatedField) => {
    const active = dictation.state === 'listening' || dictation.state === 'starting';
    dictation.clearError();
    if (active && dictatingRef.current === field) {
      dictatingRef.current = null;
      setDictating(null);
      dictation.cancel();
      return;
    }
    // Handing over: the old microphone is stopped before the next one opens, and
    // `start` (not `toggle`) is what does it — toggle would have read the state
    // of the render that still said "listening" and stopped instead.
    if (active) dictation.cancel();
    dictatingRef.current = field;
    setDictating(field);
    dictation.start();
  };

  // One rule for all three fields: a microphone, and the room it takes, only
  // when this gateway can actually transcribe.
  const micShown = dictation.supported && Boolean(stt?.enabled);

  const mic = (field: DictatedField) =>
    micShown ? (
      <DictationMic
        state={dictating === field ? dictation.state : 'idle'}
        revealed={dictating === field && dictation.revealed}
        pending={dictating === field ? dictation.pending : 0}
        seconds={dictating === field ? dictation.seconds : 0}
        target={`the ${FIELD_NAME[field]}`}
        onToggle={() => toggleDictation(field)}
        // Opening a microphone takes a moment and the hook has no cancel token,
        // so every microphone waits it out: a second `getUserMedia` racing the
        // first would leave one stream open and one sampling interval loose.
        disabled={busy || dictation.state === 'starting'}
        // One-line inputs are exactly one button tall, so a `top-1` would hang
        // 4 px below the field's own border; the textareas are taller and want
        // the inset. Both sit inside the field, which is the claim a probe can
        // check (`getBoundingClientRect` on the button and on its field).
        className={field === 'acceptance' ? 'absolute right-1 top-0' : 'absolute right-1 top-1'}
      />
    ) : null;

  // Said only once the light is allowed to be: the first `RECORDING_REVEAL_MS`
  // after the tap is still "starting" (`lib/dictationState.ts`), so a tap and a
  // change of mind never prints "listening 0:00".
  const listeningField =
    dictation.state === 'listening' && dictation.revealed ? dictating : null;
  const dictationStatus = listeningField ? (
    <p className="text-[0.625rem] text-muted-foreground" role="status">
      listening {Math.floor(dictation.seconds / 60)}:{String(dictation.seconds % 60).padStart(2, '0')}
      {' · '}
      into the {FIELD_NAME[listeningField]}
      {dictation.pending > 0
        ? ` · sending ${dictation.pending === 1 ? 'a phrase' : `${dictation.pending} phrases`}…`
        : ' · speak, then pause'}
    </p>
  ) : null;

  /**
   * Sending the draft, by the default `add` or by a choice in the menu.
   *
   * Submitting is the person saying they are done writing, so a microphone left
   * open is closed first: it would otherwise keep appending to a draft that has
   * already been sent. The menu closes for the same reason — its answer is a card
   * now, not a list.
   */
  const send = (action: CreateAction = DEFAULT_CREATE_ACTION) => {
    if (!canSubmit) return;
    dictation.cancel();
    dictatingRef.current = null;
    setDictating(null);
    setMenuOpen(false);
    onSubmit(draft, action);
  };

  const choices = choicesOf?.(draft) ?? null;
  const branchListId = `${id}-worktree-branches`;
  // The checkout this draft's branch names, when it names one: the field decides
  // where the run goes, so it says so while it is typed.
  const runsIn = draft.branch.trim() ? (worktreePaths[draft.branch.trim()] ?? null) : null;

  /*
   * The done test is an input with a dropdown, and the dropdown is a native
   * `datalist` rather than a menu of our own. Three reasons, all of them the
   * field's shape: it is one line of command text, a person usually wants the
   * project's own word for "done" verbatim, and a list of our own would be a
   * popover hung under a field that already carries a microphone — measured px,
   * at three widths — while a list that opened on focus and closed on blur is
   * the failure the sessions index and the spaces form both paid for (a click
   * aimed at `add` landing on a suggestion). The browser draws this one outside
   * the page, so nothing in the form moves and nothing can be clicked through.
   *
   * An engine without datalist support (Android WebView, older Safari) simply
   * shows the input: the field keeps working, only the suggestions are missing.
   */
  const doneTestsId = `${id}-done-tests`;
  const suggestions = doneTestChoices(doneTests, draft.acceptance);

  return (
    <form
      id={id}
      className="flex min-w-0 flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {/* The title is a box, not a line: "what has to get done" is the one field a
          person writes a sentence in, and a single-line input scrolled it away
          from them at the first wrap. It is still a title — the store trims and
          slices it — so Enter makes a newline rather than submitting; the add
          button is the submit. */}
      <div className="relative">
        <textarea
          autoFocus={autoFocus}
          value={draft.title}
          onChange={set('title')}
          placeholder="what has to get done"
          aria-label="card title"
          rows={compact ? 2 : 3}
          className={cn(
            'min-h-9 w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-sm',
            micShown && 'pr-10',
          )}
        />
        {mic('title')}
      </div>
      <div className="relative">
        <textarea
          value={draft.brief}
          onChange={set('brief')}
          placeholder="scope for the agent: what to touch, what not to, any constraint"
          aria-label="card brief"
          rows={compact ? 2 : 3}
          className={cn(
            'w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs',
            micShown && 'pr-10',
          )}
        />
        {mic('brief')}
      </div>
      <div className="flex flex-col gap-1.5 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <input
            value={draft.acceptance}
            onChange={set('acceptance')}
            /* `list` only while there is something to offer: an input pointing
               at an empty datalist draws an arrow that opens nothing. */
            list={suggestions.length > 0 ? doneTestsId : undefined}
            placeholder="done when this passes: bun test x"
            aria-label="done test"
            title={
              suggestions.length > 0
                ? 'pick a done test this project has used before, or type one'
                : undefined
            }
            className={cn(
              'min-h-9 w-full rounded-md border border-border bg-background px-2 font-mono text-[0.6875rem]',
              micShown && 'pr-10',
            )}
          />
          {mic('acceptance')}
          {suggestions.length > 0 ? (
            <datalist id={doneTestsId}>
              {suggestions.map((text) => (
                <option key={text} value={text} />
              ))}
            </datalist>
          ) : null}
        </div>
        <div className="relative min-w-0 flex-1">
          <input
            value={draft.branch}
            onChange={set('branch')}
            list={worktreeBranches.length > 0 ? branchListId : undefined}
            // The field is the worktree question now — a branch that has a
            // checkout decides *where the run happens* — so it says both words.
            // It is still optional: a card with neither runs in the project's
            // default space, which is where such a card always ran.
            placeholder="worktree / branch"
            aria-label="worktree or branch"
            title={
              worktreeBranches.length > 0
                ? 'pick a worktree branch, or name a new branch — a branch with a checkout starts in it'
                : 'a branch with a worktree starts in it; empty means the project’s default checkout'
            }
            className="min-h-9 w-full rounded-md border border-border bg-background px-2 font-mono text-[0.6875rem]"
          />
          {/* The project's worktree branches, as a native list: a branch here is
              not a label any more — a start in it goes to that branch's checkout
              (or cuts one), so the field should offer what exists. */}
          {worktreeBranches.length > 0 ? (
            <datalist id={branchListId}>
              {worktreeBranches.map((branch) => (
                <option key={branch} value={branch} />
              ))}
            </datalist>
          ) : null}
          {runsIn ? (
            <span
              className="mt-0.5 block truncate font-mono text-[0.625rem] text-muted-foreground/70"
              title={runsIn}
            >
              → runs in …/{runsIn.split('/').slice(-2).join('/')}
            </span>
          ) : null}
        </div>
      </div>
      {showBlockedReason ? (
        <input
          value={draft.blockedReason}
          onChange={set('blockedReason')}
          placeholder="blocked because… (empty means not blocked)"
          aria-label="blocked reason"
          className="min-h-9 rounded-md border border-border bg-background px-2 text-xs"
        />
      ) : null}

      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {dictation.error ? <p className="text-xs text-destructive" role="status">{dictation.error}</p> : null}
      {dictationStatus}

      {hideActions ? null : (
        <div className="flex items-center gap-2">
          {note ? <p className="min-w-0 flex-1 text-[0.625rem] text-muted-foreground">{note}</p> : <span className="flex-1" />}
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex min-h-8 items-center rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              cancel
            </button>
          ) : null}
          {choices ? (
            // Two controls, one shape — the project header's split button in the
            // form's footer: the label is the common case (a card that waits in
            // `backlog`), the caret is the other three. A lone caret would hide
            // the default behind a disclosure; a lone label would make a person
            // add a card and then go find it in a lane to start it.
            <div className="relative flex shrink-0 items-center" ref={menuRef}>
              <button
                type="submit"
                disabled={!canSubmit}
                title="add the card to the backlog"
                className="inline-flex min-h-8 items-center gap-1 rounded-l-md border border-border px-2.5 text-xs hover:bg-accent disabled:opacity-50"
              >
                {busy ? <Loader2 className="animate-spin" size={12} /> : <Plus size={12} />} {submitLabel}
              </button>
              <button
                type="button"
                onClick={() => setMenuOpen((open) => !open)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label="choose what happens to the card"
                title="add to backlog, to ready, and start, or queue it"
                className={cn(
                  'inline-flex min-h-8 min-w-8 items-center justify-center rounded-r-md border border-l-0 border-border px-1 text-muted-foreground hover:bg-accent hover:text-foreground',
                  menuOpen && 'bg-accent text-foreground',
                )}
              >
                <ChevronDown aria-hidden="true" size={12} />
              </button>

              {menuOpen ? (
                /* `popover`, opaque: the menu overlays the board it hangs over,
                   and it opens *down*, which is where the room is — the form sits
                   above the lanes. */
                <div
                  role="menu"
                  aria-label="what to do with the new card"
                  className="absolute right-0 top-full z-20 mt-1 w-64 overflow-hidden rounded-lg border border-border bg-popover"
                >
                  {choices.map((choice) =>
                    choice.blocked ? (
                      <div
                        key={choice.action}
                        role="menuitem"
                        aria-disabled="true"
                        title={choice.blocked}
                        data-choice={choice.action}
                        data-blocked="true"
                        className="cursor-not-allowed px-2.5 py-1.5 opacity-50"
                      >
                        <p className="text-xs">{choice.label}</p>
                        <p className="mt-0.5 text-[0.625rem] text-destructive">{choice.blocked}</p>
                      </div>
                    ) : (
                      <button
                        key={choice.action}
                        type="button"
                        role="menuitem"
                        onClick={() => send(choice.action)}
                        data-choice={choice.action}
                        className="block w-full px-2.5 py-1.5 text-left hover:bg-accent"
                      >
                        <p className="text-xs">{choice.label}</p>
                        <p className="mt-0.5 text-[0.625rem] text-muted-foreground">{choice.hint}</p>
                      </button>
                    ),
                  )}
                </div>
              ) : null}
            </div>
          ) : (
            <button
              type="submit"
              disabled={!canSubmit}
              className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border px-2.5 text-xs hover:bg-accent disabled:opacity-50"
            >
              {busy ? <Loader2 className="animate-spin" size={12} /> : <Plus size={12} />} {submitLabel}
            </button>
          )}
        </div>
      )}
    </form>
  );
}

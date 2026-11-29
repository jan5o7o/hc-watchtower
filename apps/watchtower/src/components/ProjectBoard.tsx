// A project's board.
//
// Five lanes, because that is the smallest set where a human is still in the
// loop: `backlog` (not ready), `ready` (brief + done test + where to run),
// `doing` (an agent holds it), `review` (an agent stopped; a person decides),
// `done` (a person merged). An agent never moves its own card to `done`.
//
// `doing` is the one lane with a queue under it: a card that asked to run behind
// a busy checkout is still stored `ready`, and it is drawn after the running
// cards (`doing 1 - queued 3`) because that is where it will run and the wait is
// visible nowhere else. See `drawnLane` in `src/lib/board.ts`.
//
// Storage is the store — it owns meaning, and the gateway only forwards the
// reads and writes. Starting a card is the one action that is not a forward:
// the gateway creates the session and sends the brief, because only it can.
//
// A card is editable from the sheet below, and it has to be: the done test is
// what makes a card startable, and until this sheet existed the only place to
// type one was the create form — so a card made without one could never move.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Archive, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, FolderGit2, GripVertical, ListPlus, Loader2, Play, Plus, Trash2, X } from 'lucide-react';
import { cn } from '../lib/utils';
import { SPRING_DEFAULT } from '../lib/animation';
import WorktreeList from './WorktreeList';
import { useWorktrees } from '../hooks/useWorktrees';
import {
  checkoutHolder,
  createChoices,
  createStateFor,
  doingCounts,
  doneTestChoices,
  PENDING_PREFIX,
  drawnLane,
  isQueued,
  optimisticCard,
  promisedCard,
  queueCanMove,
  queueLabel,
  queueTitle,
  queueTone,
  removeCard,
  runEdge,
  runLabel,
  runTone,
  startOffer,
  unqueuedCard,
  upsertCard,
  withCardState,
  withQueueRank,
  type CardQueue,
  type CardRun,
  type CreateAction,
} from '../lib/board';
import { machineOptionLabel, useMachineLiveness } from '../hooks/useMachineLiveness';
import { useMachineColors } from '../hooks/useMachineColors';
import { useNewCards } from '../hooks/useNewCards';
import { defaultSpace } from '../lib/spaces';
import TaskForm, { EMPTY_DRAFT, draftOf, patchOf, type TaskDraft } from './TaskForm';
import ArchiveList from './ArchiveList';
import MachineDot from './MachineDot';
import { archiveCountIsDrawn, archivedCardsOf, archivedListWith, archivedRowOf, type ArchivedCard } from '../lib/archive';
import { BOARD_LANE, BOARD_LANE_HEADER, BOARD_LANES, LaneCardsSkeleton, ListSkeleton } from './Skeletons';
import Skeleton from './ui/skeleton-loader';

const LANES = [
  { id: 'backlog', label: 'backlog' },
  { id: 'ready', label: 'ready' },
  { id: 'doing', label: 'doing' },
  { id: 'review', label: 'review' },
  { id: 'done', label: 'done' },
] as const;

export interface BoardTask {
  id: string;
  projectId: string;
  title: string;
  brief: string;
  acceptance: string | null;
  branch: string | null;
  state: string;
  blockedReason: string | null;
  machineId: string | null;
  cwd: string | null;
  sessionId: string | null;
  /**
   * The session that proposed this card, when an agent wrote it rather than a
   * person. Not `sessionId`, which is the run — a proposal has no run yet, and
   * that is the whole point: nothing has been started.
   */
  proposedBy?: string | null;
  prUrl: string | null;
  position: number;
  /** The run this card points at, joined by the gateway. Absent on an old one. */
  run?: CardRun | null;
  /** Its place in a checkout's queue, if someone asked for one. */
  queue?: CardQueue | null;
}

export interface BoardProject {
  id: string;
  name: string;
  workspaces: Array<{
    id: string;
    path: string | null;
    machineId: string;
    /** The one space a run starts in; marked by the store, absent on an old one. */
    isDefault?: boolean;
    createdAt?: number | null;
  }>;
  placement: { ranked: string[] };
  /** The base a new worktree's branch starts from, when the store knows it. */
  defaultBranch?: string;
}

export interface BoardMachine {
  id: string;
  label: string;
}

/** Where a run is asked to go: the pair the form fills in and the start posts. */
export interface StartTarget {
  machineId: string;
  cwd: string;
}

export interface ProjectBoardProps {
  project: BoardProject;
  /** watchtower machine id → the gateway's machine row */
  machineByStoreId: Map<string, BoardMachine>;
  onOpenSession: (sessionId: string) => void;
}

const PILL = 'rounded-full px-2 py-0.5 font-mono text-[0.625rem] leading-none';

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return { error: 'unreadable_response', detail: text.slice(0, 200) };
  }
}

function errorOf(body: unknown): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const detail = typeof record.detail === 'string' ? record.detail : null;
    const error = typeof record.error === 'string' ? record.error : null;
    if (detail || error) return detail ?? error ?? 'request failed';
  }
  return 'request failed';
}

/**
 * The second write of an `add and start` / `add to queue`: the card exists, and
 * now something is asked of it.
 *
 * It answers a refusal instead of throwing, because the two failures are not the
 * same fact. A thrown error means no card was made; this means the card is on
 * the board and only the run did not happen — and a person must not be handed
 * their text back to type a second card over the first. `busy` is the one
 * refusal with a way out (`one run per checkout` → the queue), so it travels
 * with the message rather than being re-derived by a regex at the call site.
 *
 * A thrown fetch (the gateway down mid-create) is the same kind of answer: the
 * card may exist, so it is said in the board's red line too.
 */
async function followThrough(
  id: string,
  action: CreateAction,
  target: StartTarget,
): Promise<{ error: string | null; busy: boolean }> {
  if (action !== 'start' && action !== 'queue') return { error: null, busy: false };
  try {
    const res = await fetch(`/api/tasks/${id}/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(target),
    });
    const body = await readJson(res);
    if (res.ok) return { error: null, busy: false };
    const message = errorOf(body);
    return { error: message, busy: /one run per checkout/i.test(message) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), busy: false };
  }
}

export default function ProjectBoard({ project, machineByStoreId, onOpenSession }: ProjectBoardProps) {
  const queryClient = useQueryClient();
  // Every animation on this board is decoration on top of a fact. A person who
  // asked the system to stop moving things gets the fact without the decoration,
  // never a slower page.
  const reduceMotion = useReducedMotion();
  const [composing, setComposing] = useState(false);
  /**
   * Cards the store has not answered for yet. They are *not* in the query cache:
   * a board refetch (window focus, another tab's move) replaces that cache
   * wholesale, and would drop a card the server simply has not heard about.
   * Local state survives the refetch, and the set is emptied by the answer.
   */
  const [pendingCards, setPendingCards] = useState<BoardTask[]>([]);
  /** The draft a refused create must not throw away; the form reopens with it. */
  const [failedDraft, setFailedDraft] = useState<TaskDraft | null>(null);
  /** Remounts the create form so a restored draft is actually shown. */
  const [createKey, setCreateKey] = useState(0);
  const [starting, setStarting] = useState<string | null>(null);
  const [target, setTarget] = useState({ machineId: 'local', cwd: '' });
  const [error, setError] = useState<string | null>(null);
  /**
   * A start the gateway refused because the checkout is taken, kept *with the
   * target it was refused for*.
   *
   * Not derived from `starting`/`target` at render time: a person who starts a
   * second card, or edits the folder, would otherwise leave a `queue it` button
   * offering to queue one card for another card's directory. The refusal is the
   * only moment both facts are certainly about the same card.
   */
  const [refused, setRefused] = useState<{ id: string; machineId: string; cwd: string } | null>(null);
  /** The card being edited, or null. The sheet is mounted only while one is open. */
  const [editing, setEditing] = useState<BoardTask | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  /** The two-step confirm: the delete button says what it will do before it does it. */
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** A card whose agent is waiting on an answer gets a dialog before the delete. */
  const [askBlocked, setAskBlocked] = useState(false);
  /**
   * The queued card a finger has hold of, while it drags it up or down its line.
   *
   * Only the id and the rank it started at: a drag is not a live reorder (the
   * list would move under the thumb), it is a pointer that ends on another card,
   * and *that* card's rank is what the move asks for. The arrows are the
   * keyboard-and-precision path; this is the same write from a gesture.
   */
  const [dragging, setDragging] = useState<{ id: string; index: number } | null>(null);
  /**
   * The board's other sides, read in place rather than by leaving the board.
   *
   * Three answers, one strip: `tasks` (the five lanes), `archived` (finished work
   * that left for the archive) and `worktrees` (the checkouts this project's cards
   * can run in). Each label is the control for the list it names and is drawn at
   * every count — a control that appeared when the first card archived itself (a
   * 30 s poll, nobody touching the page) would make the header jump, and a `0` is
   * a count, not the door.
   *
   * Local state, like the archive swap: which list you are looking at is a view of
   * this board, not somewhere to link to.
   */
  const [view, setView] = useState<'tasks' | 'archived' | 'worktrees'>('tasks');
  const showArchived = view === 'archived';
  const showWorktrees = view === 'worktrees';
  const navigate = useNavigate();

  // Choosing a machine that is not answering is how a start fails minutes later.
  const liveness = useMachineLiveness();
  // A card names its machine too, so it wears the fleet's colour for it. The
  // palette answers in either vocabulary and returns null for a machine this
  // gateway cannot see — the chip still names the machine, with no invented tint.
  const colors = useMachineColors();
  // The chip shows the gateway id; the dot's hover line speaks the label a
  // person edits, when this board holds the row for it.
  const machineLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const machine of machineByStoreId.values()) labels.set(machine.id, machine.label);
    return labels;
  }, [machineByStoreId]);

  const tasks = useQuery({
    queryKey: ['board', project.id],
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/board?project=${encodeURIComponent(project.id)}`, {
        headers: { accept: 'application/json' },
        signal,
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      const cards = (body as { cards?: BoardTask[] } | null)?.cards;
      if (!Array.isArray(cards)) throw new Error('the gateway answered without cards');
      return cards;
    },
  });

  // The board and the nav badge are one read; a card that moved must not leave a
  // stale count in the rail, so the invalidation is the whole `board` prefix.
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['board'] });

  /**
   * What this project calls "done", for the done-test field's dropdown.
   *
   * The board's own cards, because a done test names this checkout's check: the
   * answer is already in the read the lanes draw from, so the suggestions cost
   * no request and cannot disagree with the cards on screen. Archived cards are
   * not asked for (`ArchivedCard` does not carry `acceptance`), and that is the
   * one limit — a value used only by work that has been put away is not
   * offered.
   */
  const doneTests = doneTestChoices((tasks.data ?? []).map((card) => card.acceptance));

  /**
   * This project's archived cards — the count the board prints and, when it is
   * asked for, the list it draws instead of the lanes.
   *
   * Its own read, not a field on the board's: `/api/tasks` excludes archived
   * cards unless it is asked for them, and folding them into the board read
   * would mean every lane had to filter a list that includes work it never
   * shows. Keyed under `['tasks', 'archive', …]` so the archive page's
   * invalidation and this one are the same prefix — an archive or a restore on
   * either surface refreshes both.
   */
  const archived = useQuery({
    queryKey: ['tasks', 'archive', project.id],
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/tasks?project=${encodeURIComponent(project.id)}&archived=1`, {
        headers: { accept: 'application/json' },
        signal,
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      return archivedCardsOf(body);
    },
    retry: false,
    // The store's sweep is the one thing that can add a row with nobody touching
    // this page: a card a day past `done` leaves the lanes on someone else's
    // clock, and the count has to follow it without a reload.
    refetchInterval: 30_000,
  });
  const archivedCount = archived.data?.length ?? 0;

  /** One place for a failure, so a stale `queue it` never outlives its red line. */
  const report = (message: string) => {
    setError(message);
    setRefused(null);
  };

  // The card lands on the board before the request leaves. A create used to be a
  // round trip the person waited through with the form still open, and the only
  // thing it bought was knowing the id — which nothing needs until the answer.
  //
  // `add` can mean four things (the split button in `TaskForm`, the rules in
  // `createChoices`): a card in the backlog, one in `ready`, one started now, or
  // one queued behind a checkout. Three of them are *two* writes, and the second
  // one is a request about a card that already exists — which is why a failed
  // start does not withdraw the card or reopen the form. Retyping a card that is
  // already on the board is how one intention becomes two cards.
  const create = useMutation({
    mutationFn: async ({ draft, action }: { draft: TaskDraft; action: CreateAction }) => {
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId: project.id,
          title: draft.title.trim(),
          brief: draft.brief.trim(),
          acceptance: draft.acceptance.trim() || null,
          branch: draft.branch.trim() || null,
          state: createStateFor(action),
        }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      const task = body as BoardTask;
      // From here the card exists, so nothing below may take it back.
      const aftermath = await followThrough(task.id, action, targetFor(task.branch));
      return { task, aftermath };
    },
    onMutate: ({ draft, action }: { draft: TaskDraft; action: CreateAction }) => {
      const id = `${PENDING_PREFIX}${crypto.randomUUID()}`;
      const card = optimisticCard(id, project.id, draft, tasks.data ?? [], { state: createStateFor(action) });
      // `add and start` and `add to queue` are two writes, and the card is drawn
      // as the *second* one asks the instant the form closes — a pending card
      // that looked merely filed would grow its `queued` or `starting` pill two
      // round trips later, under the person's nose. A refusal costs the pill and
      // the lane and leaves the card where the create put it (`ready`), which is
      // the lane a refused follow-up leaves it in anyway. See `promisedCard`.
      const shown =
        action === 'start' || action === 'queue'
          ? promisedCard(card, action, targetFor(draft.branch), { board: tasks.data ?? [] })
          : card;
      setPendingCards((cards) => [...cards, shown]);
      // The form closes because its work is done: the card is the answer now.
      setComposing(false);
      setFailedDraft(null);
      setError(null);
      setRefused(null);
      return { id };
    },
    onSuccess: ({ task, aftermath }, { draft, action }: { draft: TaskDraft; action: CreateAction }, context) => {
      setPendingCards((cards) => removeCard(cards, context.id));
      // Put the real card in place of the optimistic one, so the lane does not
      // blink between this answer and the board refetch. The refetch is still
      // what fills in the run and queue joins, which a create cannot answer —
      // but the follow-up write that started or queued the card has already
      // landed by now, and the create's own answer still says `ready`, so the
      // card is drawn with that write applied rather than falling back a lane for
      // the length of one read.
      const shown =
        !aftermath?.error && (action === 'start' || action === 'queue')
          ? promisedCard(task, action, targetFor(draft.branch), { board: tasks.data ?? [] })
          : task;
      queryClient.setQueryData<BoardTask[]>(['board', project.id], (cards) =>
        cards ? upsertCard(cards, shown) : cards,
      );
      if (aftermath?.error) {
        // The card is on the board; the run is not. The refusal is said in the
        // board's red line — and when it is the checkout, the same `queue it`
        // button the start's own refusal offers is the way out, posting the
        // target the create tried.
        report(aftermath.error);
        if (aftermath.busy) setRefused({ id: task.id, ...targetFor(task.branch) });
      }
      invalidate();
    },
    onError: (err: Error, { draft }: { draft: TaskDraft; action: CreateAction }, context) => {
      // The create itself was refused, so there is no card: it was a promise.
      // Withdrawing it and giving the draft back is the honest failure. Keeping
      // it on the board would show work that does not exist, and dropping the
      // text would ask a person to type it again.
      if (context) setPendingCards((cards) => removeCard(cards, context.id));
      setFailedDraft(draft);
      setCreateKey((key) => key + 1);
      setComposing(true);
      report(err.message);
    },
  });

  // Only the changed fields are sent: a save that changed nothing must not bump
  // `updatedAt`, which the rail reads as "edited in watchtower".
  const edit = useMutation({
    mutationFn: async ({ task, draft }: { task: BoardTask; draft: TaskDraft }) => {
      const patch = patchOf(task, draft);
      if (Object.keys(patch).length === 0) return task;
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      return body as BoardTask;
    },
    onSuccess: () => {
      setEditing(null);
      setEditError(null);
      invalidate();
    },
    onError: (err: Error) => setEditError(err.message),
  });

  // Deleting is two clicks, not a browser confirm: the first arms it in place, so
  // the button a person is already looking at says what will happen. The store
  // refuses a card a run holds (`409 task_active`), and that message is the whole
  // point of the red line under the fields.
  const remove = useMutation({
    mutationFn: async (task: BoardTask) => {
      const res = await fetch(`/api/tasks/${task.id}`, { method: 'DELETE' });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      return body;
    },
    onSuccess: () => {
      setEditing(null);
      setEditError(null);
      setConfirmDelete(false);
      setAskBlocked(false);
      invalidate();
    },
    onError: (err: Error) => setEditError(err.message),
  });

  const openEditor = (task: BoardTask) => {
    setEditError(null);
    setConfirmDelete(false);
    setAskBlocked(false);
    setStarting(null);
    setEditing(task);
  };
  const closeEditor = () => {
    setEditing(null);
    setEditError(null);
    setConfirmDelete(false);
    setAskBlocked(false);
  };

  // Escape closes from anywhere, and the board behind must not scroll under the
  // sheet. The vendored overlay did this for us; a panel I lay out myself does it
  // in as many lines as it takes to say out loud.
  useEffect(() => {
    if (!editing) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // The dialog is on top, so it is what closes: dismissing both at once
      // would throw away the sheet a person was still reading.
      if (askBlocked) {
        setAskBlocked(false);
        return;
      }
      closeEditor();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKey);
    };
  }, [editing, askBlocked]);

  // A move lands in the target lane before the PATCH leaves, and comes back to
  // the lane it left if the store refuses it. Server-first made every chevron feel
  // like a request: the card sat still for a round trip and then jumped.
  // `onMutate` is what makes the animation the answer rather than a thing that
  // happens after the answer.
  //
  // Only `state` is guessed. Position, run and queue belong to the store and to
  // hc, and inventing them would put a claim on the board that the answer then
  // has to take back. The snapshot is the rollback, and `onSettled` still
  // invalidates so the gateway's join (run, queue, hand-off) is what the board
  // finally shows — optimistic is a first paint, not a second truth.
  const move = useMutation({
    mutationFn: async ({ id, state }: { id: string; state: string }) => {
      const res = await fetch(`/api/tasks/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ state }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      return body;
    },
    onMutate: async ({ id, state }) => {
      const key = ['board', project.id] as const;
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<BoardTask[]>(key) ?? null;
      queryClient.setQueryData<BoardTask[]>(key, (cards) =>
        cards ? withCardState(cards, id, state) : cards,
      );
      setError(null);
      setRefused(null);
      return { key, previous };
    },
    onError: (err: Error, _vars, context) => {
      // The card animates back to where it was: the reversal is one gesture, so
      // a refusal reads as the board correcting itself rather than as a second
      // change that happens to undo the first.
      if (context?.previous) queryClient.setQueryData(context.key, context.previous);
      report(err.message);
    },
    onSettled: () => invalidate(),
  });

  const start = useMutation({
    // The target travels with the card instead of being read from state when the
    // answer arrives, because a refusal has to be remembered *about* a target —
    // reading `target` later is how the queue button ends up naming another card's
    // folder.
    mutationFn: async ({ id, target: t }: { id: string; target: StartTarget }) => {
      const res = await fetch(`/api/tasks/${id}/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(t),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      return body as { session?: { id: string } };
    },
    onSuccess: () => {
      setStarting(null);
      setError(null);
      setRefused(null);
    },
    // The card enters its run before the POST leaves: it moves to `doing` under a
    // `starting` pill the moment the form is submitted, because that is what the
    // request says and waiting for it is a lane that looks like nothing happened.
    // `promisedCard` guesses only what was asked for, and a refusal puts the
    // snapshot back so the card animates home with the red line under it — which
    // is also what re-opens the form, since the card is `ready` again.
    onMutate: async ({ id, target: t }: { id: string; target: StartTarget }) => {
      const key = ['board', project.id] as const;
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<BoardTask[]>(key) ?? null;
      queryClient.setQueryData<BoardTask[]>(key, (cards) =>
        cards
          ? cards.map((card) => (card.id === id ? promisedCard(card, 'start', t, { board: cards }) : card))
          : cards,
      );
      setError(null);
      setRefused(null);
      return { key, previous };
    },
    onError: (err: Error, vars: { id: string; target: StartTarget }, context) => {
      if (context?.previous) queryClient.setQueryData(context.key, context.previous);
      setError(err.message);
      // Only the checkout refusal has a second option. A missing brief, a machine
      // that is down or a pi that is not installed would make the queue fail the
      // same way on every poll, with nobody watching for it.
      setRefused(/one run per checkout/i.test(err.message) ? { id: vars.id, ...vars.target } : null);
    },
    onSettled: () => invalidate(),
  });

  // A checkout another card holds is the one refusal with a second option — going
  // in line. It posts exactly the target the start posted, from the refusal
  // rather than from the form, so the two cannot disagree about machine or folder.
  const enqueue = useMutation({
    mutationFn: async ({ id, ...t }: { id: string } & StartTarget) => {
      const res = await fetch(`/api/tasks/${id}/queue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(t),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      return body as { requestedAt: number };
    },
    // The request is a row and a pill, and both are drawn before the POST leaves:
    // the card slides to `doing` as queued the instant it is asked for, whether
    // that tap was `add to queue` in the footer or `queue it` in a start's red
    // line. The holder the row names is the card the board can already see in
    // that checkout, so the pill says the whole wait without a round trip. A
    // refusal puts the card back in `ready` with the gateway's words.
    onMutate: async ({ id, ...t }: { id: string } & StartTarget) => {
      const key = ['board', project.id] as const;
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<BoardTask[]>(key) ?? null;
      queryClient.setQueryData<BoardTask[]>(key, (cards) =>
        cards
          ? cards.map((card) => (card.id === id ? promisedCard(card, 'queue', t, { board: cards }) : card))
          : cards,
      );
      setError(null);
      setRefused(null);
      return { key, previous };
    },
    onSuccess: () => {
      // The form closes because its answer is now on the card, not in it: the pill
      // says who it is behind, and the gateway starts it with nobody watching.
      setStarting(null);
      setError(null);
      setRefused(null);
    },
    onError: (err: Error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(context.key, context.previous);
      report(err.message);
    },
    onSettled: () => invalidate(),
  });

  // Moving a card inside its line: the one write on this board that is about the
  // *order* and not about the card. `index` is the rank to take, 1 is the head,
  // and the gateway renumbers only the rows sharing that checkout.
  //
  // Optimistic for the same reason a move between lanes is: the arrow is one
  // gesture and the line should answer it. What is guessed is only the rank among
  // the queued cards this board can see — the gateway owns which rows are one
  // line and answers the order it wrote, and the next board read is the truth.
  // A refusal puts the numbers back and says so in the board's red line, which is
  // the same line every failed write already uses.
  const reorder = useMutation({
    mutationFn: async ({ id, index }: { id: string; index: number }) => {
      const res = await fetch(`/api/tasks/${id}/queue`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ index }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      return body as { index: number; order: string[] };
    },
    onMutate: async ({ id, index }: { id: string; index: number }) => {
      const key = ['board', project.id] as const;
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<BoardTask[]>(key) ?? null;
      queryClient.setQueryData<BoardTask[]>(key, (cards) =>
        cards ? withQueueRank(cards, id, index) : cards,
      );
      setError(null);
      setRefused(null);
      return { key, previous };
    },
    onError: (err: Error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(context.key, context.previous);
      report(err.message);
    },
    onSettled: () => invalidate(),
  });

  const dequeue = useMutation({
    mutationFn: async ({ id }: { id: string }) => {
      const res = await fetch(`/api/tasks/${id}/queue`, { method: 'DELETE' });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      return body;
    },
    // The mirror of the tap that put it in line: the row is one delete and the
    // pill is 14px tall, so the card is back in its own lane before the answer —
    // and it returns to `queued` if the gateway refuses, one revert, not two.
    onMutate: async ({ id }: { id: string }) => {
      const key = ['board', project.id] as const;
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<BoardTask[]>(key) ?? null;
      queryClient.setQueryData<BoardTask[]>(key, (cards) =>
        cards ? cards.map((card) => (card.id === id ? unqueuedCard(card) : card)) : cards,
      );
      // The sheet holds a *snapshot* of the card, so dropping the queue row on the
      // board is not enough: the block `remove from queue` lives in is drawn from
      // that copy, and a tap that waited for the answer would still be offering to
      // take back a request it had just taken back.
      const sheet = editing?.id === id ? editing : null;
      setEditing((current) => (current && current.id === id ? unqueuedCard(current) : current));
      setEditError(null);
      return { key, previous, sheet };
    },
    onError: (err: Error, vars, context) => {
      if (context?.previous) queryClient.setQueryData(context.key, context.previous);
      const sheet = context?.sheet ?? null;
      if (sheet) setEditing((current) => (current && current.id === vars.id ? sheet : current));
      // A failure belongs where the person is: in the sheet when the sheet asked,
      // on the board when the pill did — the board's error row is behind the sheet.
      if (editing?.id === vars.id) setEditError(err.message);
      else report(err.message);
    },
    onSettled: () => invalidate(),
  });

  // A done card leaves the board a day after it got there, on the store's own
  // clock. This is the person who does not want to wait: one tap, and the card is
  // in `/archive`, which is also where it comes back from. Archiving is a flag —
  // the brief, the done test and the session stay — so the tap is reversible and
  // needs no dialog. The card leaves the board and the archive gains its row
  // before the PATCH answers, and both caches are put back if the store refuses:
  // an archive that waited for a round trip made a one-tap action feel like a
  // request, while the row it produces is exactly the row already in hand.
  const archive = useMutation({
    mutationFn: async (task: BoardTask) => {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ archived: true }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      const row = body as { archivedAt?: unknown } | null;
      if (!row || typeof row.archivedAt !== 'number') {
        throw new Error('the store answered 200 but the card is not archived');
      }
      return task.id;
    },
    onMutate: async (task: BoardTask) => {
      const boardKey = ['board', project.id] as const;
      const archiveKey = ['tasks', 'archive'] as const;
      await Promise.all([
        queryClient.cancelQueries({ queryKey: boardKey }),
        queryClient.cancelQueries({ queryKey: archiveKey }),
      ]);
      const previousBoard = queryClient.getQueryData<BoardTask[]>(boardKey) ?? null;
      // Both archive reads share this prefix — this project's list and the global
      // page's — and an archive is a fact about the card, not about one view.
      const previousArchive = queryClient.getQueriesData<ArchivedCard[]>({ queryKey: archiveKey });
      queryClient.setQueryData<BoardTask[]>(boardKey, (cards) =>
        cards ? removeCard(cards, task.id) : cards,
      );
      queryClient.setQueriesData<ArchivedCard[]>({ queryKey: archiveKey }, (rows) =>
        rows ? archivedListWith(rows, archivedRowOf(task)) : rows,
      );
      setError(null);
      setRefused(null);
      return { previousBoard, previousArchive };
    },
    onError: (err: Error, _task, context) => {
      if (context?.previousBoard) queryClient.setQueryData(['board', project.id], context.previousBoard);
      for (const [key, data] of context?.previousArchive ?? []) {
        if (data !== undefined) queryClient.setQueryData(key, data);
      }
      report(err.message);
    },
    onSettled: () => {
      // The board loses the card; the archive page (`['tasks', 'archive']`) gains
      // it, and the session-row annotation (`['tasks']`) reads the same cards.
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });

  // Where a run should go: the project's default space, which the store marks and
  // the compose form reads too — one answer to "where does work start" rather
  // than a second, newer one here. Falls back to the first-ranked machine, with
  // no folder guessed for it.
  const suggested = useMemo(() => {
    const primary = defaultSpace(project.workspaces);
    if (primary?.path) {
      const machine = machineByStoreId.get(primary.machineId);
      if (machine) return { machineId: machine.id, cwd: primary.path };
    }
    const ranked = project.placement.ranked[0];
    const machine = ranked ? machineByStoreId.get(ranked) : undefined;
    return { machineId: machine?.id ?? 'local', cwd: '' };
  }, [project.workspaces, project.placement.ranked, machineByStoreId]);

  // Only this project's in-flight cards: a create sent moments before switching
  // projects belongs to the project it was sent for, not to the lane now open.
  const pendingHere = useMemo(
    () => pendingCards.filter((card) => card.projectId === project.id),
    [pendingCards, project.id],
  );

  /** What the lanes read: the saved board plus anything still being saved. */
  const visible = useMemo(() => {
    const saved = tasks.data ?? [];
    const known = new Set(saved.map((task) => task.id));
    return [...saved, ...pendingHere.filter((card) => !known.has(card.id))];
  }, [tasks.data, pendingHere]);
  const pendingIds = useMemo(() => new Set(pendingHere.map((card) => card.id)), [pendingHere]);

  /**
   * The cards that have just landed on the board, for one fade of the brand
   * colour on their border. A card says it is new once — on the saved card, not
   * on the `pending_` one a create draws a moment earlier, because the answer
   * re-keys it and a pass on both would flash the same card twice. The diff
   * lives in `useNewCards`, the pass itself is `.card-added` in `index.css`.
   *
   * `ready` is `!isPending && !isError` and not just `!isPending`: a board whose
   * read failed is not a board of zero cards, so the first read that *works* is
   * the baseline — otherwise a recovered gateway would light up every card on the
   * page as if it had just invented them.
   */
  const cardIds = useMemo(() => visible.map((card) => card.id), [visible]);
  const newCards = useNewCards(cardIds, project.id, !tasks.isPending && !tasks.isError);

  /**
   * The card already running in the checkout a start would use, if any.
   *
   * A start into a checkout somebody holds is not a start: `startTask` refuses
   * it (`one run per checkout`), and the refusal used to be the *first* thing a
   * person saw — click start, open a form, submit, read a red line, click again.
   * Knowing it before the click turns those four steps into the one the person
   * meant: `add to queue`. See `checkoutHolder` for why this cannot disagree
   * with the refusal except by saying less, which leaves the old path intact.
   */
  const holder = useMemo(() => checkoutHolder(visible, suggested), [visible, suggested]);

  // Read on every board view, not only when the panel or a start form is open:
  // the create form's branch list, the strip's count and a start's target all
  // come from it, and gating the read on a panel meant the tag was invisible
  // exactly when a person was making one. One request per board, shared by all
  // three readers through the key.
  const worktrees = useWorktrees(project.id);
  const worktreePaths = useMemo(
    () => (worktrees.data?.worktrees ?? []).filter((entry) => entry.exists !== false).map((entry) => entry.path),
    [worktrees.data],
  );
  /** The branches those checkouts have out — the card form's own suggestion list. */
  // A start form opened before the worktree read landed would show the project's
  // default space for a card that names a branch with a checkout. Re-point it once
  // the list arrives — but only while the target is still the project default, so
  // a path a person typed is never taken from them.
  useEffect(() => {
    if (!starting) return;
    const card = visible.find((entry) => entry.id === starting);
    if (!card) return;
    const resolved = targetFor(card.branch);
    if (resolved.cwd === suggested.cwd) return;
    setTarget((current) => (current.cwd === suggested.cwd ? resolved : current));
    // `targetFor` reads `worktrees`; the effect's job is to run when that lands.
  }, [starting, worktrees.data, suggested.cwd]);

  const worktreeBranches = useMemo(
    () => [...new Set((worktrees.data?.worktrees ?? []).map((entry) => entry.branch))],
    [worktrees.data],
  );
  /** branch → checkout, so the form can say where a tagged card will run. */
  const worktreePathByBranch = useMemo(() => {
    const map: Record<string, string> = {};
    for (const entry of worktrees.data?.worktrees ?? []) {
      if (entry.exists !== false) map[entry.branch] = entry.path;
    }
    return map;
  }, [worktrees.data]);

  /**
   * Where a card's run should go: its branch's worktree when there is one.
   *
   * A card's `branch` used to be an instruction with no consequence. Now a card
   * that names a branch runs in that branch's checkout — the worktree is the tag
   * made real — so every path that starts one (the footer's `start`, the queue,
   * a create's `add and start`) resolves the same way instead of all assuming the
   * project's default space. A branch with no worktree falls back to the default
   * space, which is where such a card always ran.
   */
  const targetFor = (branch: string | null | undefined): StartTarget => {
    const wanted = (branch ?? '').trim();
    if (!wanted) return suggested;
    const match = (worktrees.data?.worktrees ?? []).find(
      (entry) => entry.branch === wanted && entry.exists !== false,
    );
    return match ? { machineId: match.machine_id, cwd: match.path } : suggested;
  };
  /**
   * What the `worktrees` label counts: every checkout the panel will list — ours
   * plus git's, and each one once (a row we cut is also in git's list).
   *
   * Drawn the way `archived` draws its own: once there is something to count, or
   * while the list is open (an open empty list is an answer, and it should say
   * which one). `tasks`/`archived`/`worktrees` in one strip must not disagree
   * about whether a count is a claim or decoration.
   */
  const worktreeCount = useMemo(() => {
    const rows = worktrees.data?.worktrees ?? [];
    const theirs = (worktrees.data?.git ?? []).filter(
      (entry) => !entry.bare && !rows.some((row) => row.path === entry.path),
    );
    return rows.length + theirs.length;
  }, [worktrees.data]);

  const byLane = useMemo(() => {
    const map = new Map<string, BoardTask[]>();
    for (const lane of LANES) map.set(lane.id, []);
    for (const task of visible) {
      // A queued card is *drawn* in `doing`, below the running cards, because
      // that is where it will run (see `drawnLane`). Its stored state is still
      // `ready`, so no write ever reads this grouping.
      const lane = drawnLane(task);
      map.get(map.has(lane) ? lane : 'backlog')!.push(task);
    }
    for (const lane of LANES) {
      map.get(lane.id)!.sort((a, b) => {
        // Running cards first, then the queue: a wait is not work in progress.
        const aQueued = isQueued(a);
        const bQueued = isQueued(b);
        if (aQueued !== bQueued) return aQueued ? 1 : -1;
        // Among the queued cards, the line's own order — the rank the gateway
        // starts them in, so the board reads top-to-bottom as who runs next. The
        // rank is the data a person edits (`PATCH .../queue`); `requestedAt` is
        // only the fallback for a row the gateway has not numbered yet.
        if (aQueued && bQueued) {
          return (
            (a.queue?.index ?? Number.MAX_SAFE_INTEGER) - (b.queue?.index ?? Number.MAX_SAFE_INTEGER) ||
            (a.queue?.requestedAt ?? 0) - (b.queue?.requestedAt ?? 0)
          );
        }
        return a.position - b.position;
      });
    }
    return map;
  }, [visible]);

  // The doing lane is the one lane with two counts, and they come from the
  // whole board: a queued card is stored in `ready`.
  const doing = useMemo(() => doingCounts(visible), [visible]);

  const laneIndex = (state: string) => LANES.findIndex((lane) => lane.id === state);

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        {/*
          Two labels, two lists: `tasks 48` and `archived 6`, and each one is the
          control for the list it names. It used to be one icon in front of the
          pair, which said "tap me" about neither — a person reads `tasks` and
          `archived`, so the word for the list they want is what they tap. The
          label on screen keeps the accent fill, so the strip still answers
          "which of the two am I looking at", and it is drawn at every count
          (see `showArchived`).
        */}
        <div role="group" aria-label="board view" className="flex shrink-0 items-center gap-1">
          {/* Three words, three lists: each is the control for the list it names,
              and the one on screen keeps the accent fill. */}
          <button
            type="button"
            onClick={() => setView('tasks')}
            aria-pressed={view === 'tasks'}
            data-action="show-tasks"
            title="the five lanes — every card still moving"
            className={cn(
              'inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs hover:bg-accent hover:text-foreground',
              view === 'tasks' ? 'bg-accent text-foreground' : 'text-muted-foreground',
            )}
          >
            tasks
            {/* No count until there are cards to count: the board is read on
                mount, and "0" over four empty lanes is the one wrong reading. */}
            {tasks.isPending ? (
              <Skeleton className="h-2.5 w-4" />
            ) : visible.length > 0 ? (
              <span className="font-mono text-[0.625rem] text-muted-foreground">{visible.length}</span>
            ) : null}
          </button>
          {/* The archive's own label, and its count is drawn once there is
              something to count — an `archived 0` would be a claim the read has
              not made — or while the archive is open, so an open empty list
              still says what it is. The *label* is never conditional: it is the
              control, and the count inside it is the claim. */}
          <button
            type="button"
            onClick={() => setView('archived')}
            aria-pressed={showArchived}
            aria-controls="board-archive"
            data-action="show-archived"
            title="cards that left the board a day after done — read them here"
            className={cn(
              'inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs hover:bg-accent hover:text-foreground',
              showArchived ? 'bg-accent text-foreground' : 'text-muted-foreground',
            )}
          >
            archived
            {archiveCountIsDrawn(archivedCount, showArchived) ? (
              <span className="font-mono text-[0.625rem] text-muted-foreground/70">{archivedCount}</span>
            ) : null}
          </button>
          {/* The third list: where this project's cards can run. It is the board's
              business because `checkout_busy` is the board's refusal — one
              checkout means cards take turns, and a worktree is the way out. */}
          <button
            type="button"
            onClick={() => setView('worktrees')}
            aria-pressed={showWorktrees}
            aria-controls="board-worktrees"
            data-action="show-worktrees"
            title="checkouts a card can run in — one per branch, so two cards can be live at once"
            className={cn(
              'inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs hover:bg-accent hover:text-foreground',
              showWorktrees ? 'bg-accent text-foreground' : 'text-muted-foreground',
            )}
          >
            <FolderGit2 size={11} aria-hidden="true" />
            worktrees
            {archiveCountIsDrawn(worktreeCount, showWorktrees) ? (
              <span className="font-mono text-[0.625rem] text-muted-foreground/70">{worktreeCount}</span>
            ) : null}
          </button>
        </div>
        <button
          type="button"
          onClick={() => {
            // Cancel throws the draft away; opening starts from nothing (or from
            // the draft a failed create gave back).
            setFailedDraft(null);
            setCreateKey((key) => key + 1);
            setComposing((open) => !open);
          }}
          className="ml-auto inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-[0.6875rem] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {composing ? <X size={12} /> : <Plus size={12} />} {composing ? 'cancel' : 'new task'}
        </button>
      </div>

      {tasks.isError ? (
        <p className="mt-1 text-xs text-destructive">board could not be read: {(tasks.error as Error).message}</p>
      ) : null}
      {error ? (
        <div className="mt-1 flex items-center gap-2 rounded-md border border-destructive/40 px-2 py-1">
          <p className="min-w-0 flex-1 text-xs text-destructive">{error}</p>
          {/* The one refusal with a way out. Nothing here guesses which card is
              in the way — the gateway answers `checkout_busy` naming it, and the
              queue pill says so once the request is in. */}
          {refused ? (
            <button
              type="button"
              disabled={enqueue.isPending}
              onClick={() => enqueue.mutate({ id: refused.id, machineId: refused.machineId, cwd: refused.cwd })}
              data-action="queue"
              className="inline-flex min-h-9 shrink-0 items-center rounded-md border border-border px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            >
              {enqueue.isPending ? <Loader2 className="animate-spin" size={11} /> : null} queue it
            </button>
          ) : null}
        </div>
      ) : null}

      {composing ? (
        <div className="mt-1.5 rounded-md border border-border bg-card p-2">
          <TaskForm
            // A restored draft has to be a fresh mount: `initial` is read once.
            key={createKey}
            id="task-create-form"
            initial={failedDraft ?? EMPTY_DRAFT}
            onSubmit={(draft, action) => create.mutate({ draft, action })}
            // The split `add`: same rule as the card's own footer
            // (`startOffer`), one step earlier — where the card lands, and
            // whether a run can start from it at all.
            choicesOf={(draft) =>
              createChoices({
                acceptance: draft.acceptance,
                brief: draft.brief,
                cwd: targetFor(draft.branch).cwd,
                held: holder,
              })
            }
            busy={create.isPending}
            compact
            doneTests={doneTests}
            worktreeBranches={worktreeBranches}
            worktreePaths={worktreePathByBranch}
            dictationContext={{ project: project.name }}
            note="a card without a done test cannot be started — the agent would have no way to finish"
          />
        </div>
      ) : null}

      {/*
        The archive, where the lanes were. The `archived` label is the whole
        swap — not a navigation: this project's finished work is a question about
        the same board, and leaving the page to read it lost the lanes. The rows are
        the same component `/archive` draws (`ArchiveList`) — one row shape for
        one kind of card, whether the project is named on it or is the page.
      */}
      {showArchived ? (
        <div id="board-archive" className="mt-1.5">
          {archived.isPending ? (
            <ListSkeleton rows={Math.min(Math.max(archivedCount, 1), 3)} label="reading the archive…" />
          ) : archived.isError ? (
            <p className="text-xs text-destructive">
              the archive could not be read: {(archived.error as Error).message}
            </p>
          ) : (
            <>
              {/* An empty archive is still an answer: the board can hold every
                  card while the archive holds none, and that is what it says. */}
              {archivedCount === 0 ? (
                <p className="rounded-md border border-dashed border-border/70 px-2 py-2 text-[0.625rem] text-muted-foreground/60">
                  nothing archived — a card moves here a day after it reaches done
                </p>
              ) : (
                <ArchiveList
                  cards={archived.data ?? []}
                  showProject={false}
                  note="restore puts a card back in the lane it left · the tasks label puts the lanes back"
                />
              )}
            </>
          )}
        </div>
      ) : showWorktrees ? (
        /* The third list, in place of the lanes: this project's checkouts. A card
           started in one is `startTask` with that directory; the link here opens
           the compose form aimed at it, which is the same directory for a person. */
        <WorktreeList
          projectId={project.id}
          machines={[...machineByStoreId.values()]}
          defaultBranch={project.defaultBranch}
          onSession={(machineId, path) =>
            navigate({
              to: '/sessions',
              search: {
                compose: '1',
                ctxProject: project.id,
                ctxProjectName: project.name,
                ctxMachine: machineId,
                cwd: path,
              },
            })
          }
        />
      ) : (
      // The strip's own geometry, shared with the board's skeleton: lanes scroll
      // sideways inside the page's padding rather than widening the page.
      <div className={BOARD_LANES}>
        {LANES.map((lane) => {
          // Pending reads as *no cards yet*, not as empty lanes: the placeholder
          // below is what says "still reading", so nothing may render the real
          // zero state on top of it. A card being saved is the exception — it is
          // real enough to show, and it is what the person just did.
          const laneCards = byLane.get(lane.id) ?? [];
          const cards = tasks.isPending ? laneCards.filter((task) => pendingIds.has(task.id)) : laneCards;
          return (
            <div key={lane.id} className={BOARD_LANE}>
              <div className={BOARD_LANE_HEADER}>
                <span className="font-mono text-[0.625rem] uppercase tracking-wide text-muted-foreground">
                  {lane.label}
                </span>
                {tasks.isPending ? null : lane.id === 'doing' ? (
                  // The only header that counts two things: what is running, and
                  // what is waiting for a checkout behind it. The queued part is
                  // omitted at zero — a lane with no queue says only `doing`.
                  <>
                    <span className="font-mono text-[0.625rem] text-muted-foreground/70">{doing.running}</span>
                    {doing.queued > 0 ? (
                      <>
                        <span className="font-mono text-[0.625rem] text-muted-foreground/70">-</span>
                        <span className="font-mono text-[0.625rem] text-muted-foreground">queued</span>
                        <span className="font-mono text-[0.625rem] text-muted-foreground/70">{doing.queued}</span>
                      </>
                    ) : null}
                  </>
                ) : (
                  <span className="font-mono text-[0.625rem] text-muted-foreground/70">{cards.length}</span>
                )}
              </div>

              {/* `empty` is a claim about the project, so it waits for the read:
                  a card sits in whichever lane it is in, and while the answer is
                  in flight every lane would otherwise say it holds nothing. */}
              {tasks.isPending && cards.length === 0 ? (
                <div aria-busy="true" className="flex flex-col gap-1" role="status">
                  <span className="sr-only">reading the board…</span>
                  <LaneCardsSkeleton cards={lane.id === 'backlog' || lane.id === 'ready' ? 1 : 0} />
                </div>
              ) : null}

              {!tasks.isPending && cards.length === 0 ? (
                <p className="rounded-md border border-dashed border-border/70 px-2 py-2 text-[0.625rem] text-muted-foreground/60">
                  empty
                </p>
              ) : null}

              {/* One card, one key, two lanes: a move unmounts it from the lane
                  it left and mounts it in the lane it went to in the same
                  render, so the board cross-fades rather than teleporting. The
                  exit is what makes a removal readable — a card dragged out of
                  `doing` should look like it left, not like it was never there. */}
              <AnimatePresence initial={false}>
              {cards.map((task) => {
                const index = laneIndex(task.state);

                const pending = pendingIds.has(task.id);
                // Drawn here but stored elsewhere: the queue puts a `ready` card
                // under `doing`, and the card has to say so or it reads as a run.
                const queued = isQueued(task);
                // Where its arrows may go: the ends of its own checkout's line are
                // the ends, and an unnumbered row has no line to move in yet.
                const canMove = queueCanMove(task.queue);
                const isNew = newCards.has(task.id);
                // What the footer offers, decided by `startOffer` (pure, tested):
                // a held checkout offers the queue rather than a start that would
                // be refused, and a card with no done test offers neither. `null`
                // means the footer offers nothing at all — the card is not in
                // `ready` (backlog, doing, review, done) or it is already queued.
                const offer = startOffer({
                  state: task.state,
                  acceptance: task.acceptance,
                  queued,
                  held: Boolean(holder),
                });
                return (
                  <motion.div
                    key={task.id}
                    // `position`, not full layout: a card entering a lane should
                    // not stretch the ones below it, and interpolating size on a
                    // card whose title wraps is how a move looks like a shudder.
                    layout={reduceMotion ? false : 'position'}
                    initial={reduceMotion ? false : { opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={
                      reduceMotion
                        ? { opacity: 0, transition: { duration: 0 } }
                        : { opacity: 0, scale: 0.94, transition: { duration: 0.16 } }
                    }
                    transition={SPRING_DEFAULT}
                    // The card is the edit target. A div rather than a wrapping
                    // button because the footer holds real buttons, and a button
                    // inside a button is not a thing; the title button is the
                    // keyboard path, this is the pointer path.
                    onClick={(event) => {
                      if (pending) return;
                      if ((event.target as HTMLElement).closest('button, input, textarea, select, form')) return;
                      openEditor(task);
                    }}
                    aria-busy={pending || undefined}
                    className={cn(
                      'min-w-0 rounded-md border bg-card px-2 py-1.5',
                      // The edge is the card's own: a run that is going wears the
                      // running pill's green (the owner's request), and every
                      // other card keeps the hairline and the hover it had.
                      runEdge(task.run),
                      pending && 'opacity-80',
                      // The one pass of brand on a card that has just been listed.
                      // `useNewCards` takes it off once the fade is over, and it
                      // is never given to the `pending_` card a create draws —
                      // the pulse belongs to the saved card, so one card
                      // flashes once.
                      isNew && 'card-added',
                    )}
                    data-card={task.id}
                    data-card-state={task.state}
                    data-card-queued={queued || undefined}
                    // The drop target of a line drag: a card a finger lands on says
                    // which rank the move is asking for.
                    data-queue-index={queued ? task.queue?.index : undefined}
                    data-card-pending={pending || undefined}
                    data-card-new={isNew || undefined}
                  >
                    <div className="flex items-start gap-1">
                      {pending ? (
                        <p className="min-w-0 flex-1 whitespace-pre-line break-words text-left text-xs font-medium">{task.title}</p>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openEditor(task)}
                          aria-label={`edit card: ${task.title}`}
                          className="min-w-0 flex-1 whitespace-pre-line break-words text-left text-xs font-medium"
                        >
                          {task.title}
                        </button>
                      )}
                      {task.blockedReason ? (
                        <span className={cn(PILL, 'shrink-0 border border-destructive/50 text-destructive')} title={task.blockedReason}>
                          blocked
                        </span>
                      ) : null}
                    </div>

                    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1">
                      {pending ? (
                        <span
                          className={cn(PILL, 'inline-flex shrink-0 items-center gap-1 border border-border text-muted-foreground')}
                          data-saving="true"
                        >
                          <Loader2 className="animate-spin" size={9} /> saving
                        </span>
                      ) : null}
                      {/* The run, first: on a `doing` card it is the only thing
                          that says whether the agent is still going. Not on a
                          `done` card — there the run is history, and "ended"
                          under finished work is noise. */}
                      {task.run && task.run.state !== 'none' && task.state !== 'done' ? (
                        <span
                          className={cn(PILL, 'shrink-0', runTone(task.run))}
                          title={task.run.detail ?? undefined}
                          data-run={task.run.state}
                        >
                          {runLabel(task.run)}
                        </span>
                      ) : null}
                      {/* A queued card is drawn in `doing` below the running ones,
                          and it is still stored in `ready` until the checkout
                          frees up — so this pill is the whole interface: the
                          wait, on hover, and the tap that takes the request
                          back. The pill itself says only `queued` — the sentence
                          naming the holder is longer than a 170px lane's pill
                          and is only wanted when someone stops to look. */}
                      {task.state === 'ready' && task.queue ? (
                        // The whole pill is the target, not just the 9px glyph: a
                        // pill is 14px tall at this type size, and a tap that misses
                        // by two pixels lands on the card behind it and opens the
                        // editor instead of taking the request back.
                        <button
                          type="button"
                          disabled={dequeue.isPending}
                          onClick={() => dequeue.mutate({ id: task.id })}
                          aria-label={`${queueTitle(task.queue)} — take this card out of the queue`}
                          title={`${queueTitle(task.queue)} — tap to take this card out`}
                          data-queue={task.queue.holder ? 'held' : 'free'}
                          className={cn(
                            PILL,
                            'inline-flex shrink-0 items-center gap-1 hover:border-foreground/40 disabled:opacity-50',
                            queueTone(task.queue),
                          )}
                        >
                          {queueLabel(task.queue)}
                          <X size={9} />
                        </button>
                      ) : null}
                      {queued && task.queue ? (
                        // The line is a person's to order, so the card carries the
                        // three ways to do it: up, down, and — the same write, from
                        // a gesture — a drag handle. 36px targets because that is
                        // the board's own hit size, and a 170px lane is a thumb on
                        // a phone; the ends of the line are disabled, so a control
                        // never looks available and does nothing.
                        //
                        // Up/down ask for the neighbouring rank rather than a new
                        // one: one tap, one place, and no way to skip the card in
                        // front of you. The handle is the no-library drag (see
                        // `SplitPane` for the pointer pattern): it captures the
                        // pointer and, on release, reads the rank of the card under
                        // the finger. Nothing live-reorders under the thumb.
                        <span className="inline-flex shrink-0 items-center gap-0.5" data-queue-order>
                          <button
                            type="button"
                            aria-label={`move earlier in the queue: ${task.title}`}
                            title={canMove.up ? 'this card goes up the line' : 'this card is already next'}
                            disabled={!canMove.up || reorder.isPending}
                            onClick={() => reorder.mutate({ id: task.id, index: (task.queue!.index ?? 1) - 1 })}
                            data-action="queue-up"
                            className="inline-flex h-9 w-9 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                          >
                            <ChevronUp size={12} />
                          </button>
                          <button
                            type="button"
                            aria-label={`move later in the queue: ${task.title}`}
                            title={canMove.down ? 'this card goes down the line' : 'this card is already last'}
                            disabled={!canMove.down || reorder.isPending}
                            onClick={() => reorder.mutate({ id: task.id, index: (task.queue!.index ?? 1) + 1 })}
                            data-action="queue-down"
                            className="inline-flex h-9 w-9 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                          >
                            <ChevronDown size={12} />
                          </button>
                          <button
                            type="button"
                            aria-label={`drag to reorder: ${task.title}`}
                            title="drag this card onto another in the line to take its place"
                            data-action="queue-drag"
                            // `touch-none`, or a drag on a phone scrolls the lane
                            // instead of moving the card (the `SplitPane` rule).
                            className={cn(
                              'inline-flex h-9 w-9 touch-none items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground',
                              dragging?.id === task.id ? 'cursor-grabbing bg-accent text-foreground' : 'cursor-grab',
                            )}
                            onPointerDown={(event) => {
                              try {
                                event.currentTarget.setPointerCapture(event.pointerId);
                              } catch {
                                /* no capture available; the drag still ends on the handle */
                              }
                              setDragging({ id: task.id, index: task.queue?.index ?? 1 });
                              event.preventDefault();
                            }}
                            onPointerUp={(event) => {
                              if (dragging?.id !== task.id) return;
                              try {
                                event.currentTarget.releasePointerCapture(event.pointerId);
                              } catch {
                                /* nothing captured */
                              }
                              setDragging(null);
                              // The card under the finger, whatever is drawn there:
                              // `data-queue-index` is the rank it would take.
                              const landed = document
                                .elementFromPoint(event.clientX, event.clientY)
                                ?.closest<HTMLElement>('[data-queue-index]');
                              const wanted = Number(landed?.dataset.queueIndex);
                              if (!Number.isFinite(wanted) || wanted === dragging.index) return;
                              reorder.mutate({ id: task.id, index: wanted });
                            }}
                            onPointerCancel={() => setDragging(null)}
                          >
                            <GripVertical size={12} />
                          </button>
                        </span>
                      ) : null}
                      {task.branch ? (
                        <span className={cn(PILL, 'min-w-0 truncate border border-border text-muted-foreground')}>{task.branch}</span>
                      ) : null}
                      {task.acceptance ? (
                        <span
                          className={cn(PILL, 'min-w-0 truncate bg-muted text-muted-foreground')}
                          title={`done when: ${task.acceptance}`}
                        >
                          {task.acceptance}
                        </span>
                      ) : (
                        <span className={cn(PILL, 'shrink-0 border border-dashed border-border text-muted-foreground')}>
                          no done test
                        </span>
                      )}
                      {task.machineId ? (
                        <span className={cn(PILL, 'inline-flex shrink-0 items-center gap-1 text-muted-foreground')}>
                          <MachineDot
                            color={colors.colorFor(task.machineId)}
                            label={machineLabels.get(task.machineId) ?? task.machineId}
                          />
                          {task.machineId}
                        </span>
                      ) : null}
                    </div>

                    <div className={cn('mt-1 flex items-center gap-0.5', pending && 'hidden')}>
                      <button
                        type="button"
                        aria-label="move back"
                        disabled={index <= 0 || move.isPending}
                        onClick={() => move.mutate({ id: task.id, state: LANES[index - 1]!.id })}
                        className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                      >
                        <ChevronLeft size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label="move forward"
                        disabled={index >= LANES.length - 1 || move.isPending}
                        onClick={() => move.mutate({ id: task.id, state: LANES[index + 1]!.id })}
                        className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                      >
                        <ChevronRight size={12} />
                      </button>

                      {/* Finished work is the one thing the board is not for: a
                          done card leaves by itself after a day (the store's
                          sweep), and this is the person who does not want to
                          wait. Flag only, so `/archive` is where it comes back
                          from — which is why it takes one tap and no dialog. */}
                      {task.state === 'done' ? (
                        <button
                          type="button"
                          disabled={archive.isPending && archive.variables?.id === task.id}
                          onClick={() => archive.mutate(task)}
                          aria-label={`archive this card: ${task.title}`}
                          title="take it off the board — it stays in the archive, and restoring it puts it back"
                          data-action="archive"
                          className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                        >
                          {archive.isPending && archive.variables?.id === task.id ? (
                            <Loader2 className="animate-spin" size={12} />
                          ) : (
                            <Archive size={12} />
                          )}
                        </button>
                      ) : null}

                      {/* The fallback for a run that never made the claim — an
                          agent that forgot, or one started before the brief said
                          so. The automatic move is the same from/to. Orange like
                          the `finished` pill it sits beside: it is that state's
                          one action, so it must not read as a queued card. */}
                      {task.state === 'doing' && task.run?.state === 'finished' ? (
                        <button
                          type="button"
                          disabled={move.isPending}
                          onClick={() => move.mutate({ id: task.id, state: 'review' })}
                          title="the run settled — send it to review"
                          data-action="review"
                          className="inline-flex h-6 items-center rounded px-1.5 text-[0.625rem] text-orange hover:bg-accent hover:text-foreground"
                        >
                          review
                        </button>
                      ) : null}

                      {task.sessionId ? (
                        <button
                          type="button"
                          onClick={() => onOpenSession(task.sessionId!)}
                          className="ml-auto inline-flex h-6 items-center rounded px-1.5 text-[0.625rem] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          session
                        </button>
                      ) : task.proposedBy ? (
                        // An agent asked for this card and nothing has run: the
                        // mark opens the session that asked, so "why is this
                        // here" is one tap rather than a hunt through a chat.
                        <button
                          type="button"
                          onClick={() => onOpenSession(task.proposedBy!)}
                          title="an agent proposed this card — open the session that asked for it"
                          className="ml-auto inline-flex h-6 items-center rounded px-1.5 text-[0.625rem] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          proposed
                        </button>
                      ) : null}

                      {offer === 'queue' ? (
                        // The checkout a start would use is already somebody's.
                        // The refusal `startTask` would answer is knowable now, so
                        // the button becomes the one thing that works: put this
                        // card in line, one tap, no form and no red line to read
                        // first. The row it writes is the same one the refusal
                        // offered, with the target the form would have proposed.
                        <button
                          type="button"
                          disabled={enqueue.isPending}
                          onClick={() =>
                            enqueue.mutate({
                              id: task.id,
                              machineId: targetFor(task.branch).machineId,
                              cwd: targetFor(task.branch).cwd,
                            })
                          }
                          data-action="queue-card"
                          aria-label={`add to queue: ${task.title}`}
                          className="ml-auto inline-flex h-6 items-center gap-1 rounded px-1.5 text-[0.625rem] text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                          title={`"${holder?.title ?? 'another run'}" holds ${suggested.cwd} — this card goes next; the gateway starts it when the checkout frees`}
                        >
                          {enqueue.isPending ? <Loader2 className="animate-spin" size={10} /> : <ListPlus size={10} />}{' '}
                          add to queue
                        </button>
                      ) : offer === null ? null : (
                        // Whitelisted, not "everything else": the previous shape
                        // was `queue ? … : start`, so a card that offers nothing
                        // (`offer === null` — doing, review, done, backlog, or
                        // queued) fell through to the start arm and offered to
                        // start a run that was already running or already over.
                        <button
                          type="button"
                          // `start` and `edit` are one button: without a done test
                          // the agent cannot know it finished, so the button's job
                          // is to open the place that fixes that, not to show a
                          // form whose submit is disabled.
                          onClick={() => {
                            if (offer === 'edit') return openEditor(task);
                            setStarting(starting === task.id ? null : task.id);
                            setTarget(targetFor(task.branch));
                          }}
                          data-action={offer}
                          className="ml-auto inline-flex h-6 items-center gap-1 rounded px-1.5 text-[0.625rem] text-muted-foreground hover:bg-accent hover:text-foreground"
                          title={
                            offer === 'start'
                              ? 'start an agent on this card'
                              : 'no done test yet — edit the card and add one'
                          }
                        >
                          <Play size={10} /> start
                        </button>
                      )}
                    </div>

                    {/* The start form is the `start` arm's continuation, so it
                        goes away with the button: a card that left `ready` (or
                        was queued from another tab) while the form was open has
                        nothing left to start. */}
                    {starting === task.id && offer === 'start' ? (
                      <form
                        className="mt-1.5 flex flex-col gap-1 rounded-md border border-border bg-background p-1.5"
                        onSubmit={(event) => {
                          event.preventDefault();
                          start.mutate({ id: task.id, target });
                        }}
                      >
                        <label className="flex items-center gap-1 text-[0.625rem] text-muted-foreground">
                          machine
                          <select
                            value={target.machineId}
                            onChange={(event) => setTarget((t) => ({ ...t, machineId: event.target.value }))}
                            className="min-w-0 flex-1 rounded border border-border bg-background px-1 py-0.5 font-mono text-[0.625rem] text-foreground"
                          >
                            {[...machineByStoreId.values()].map((machine) => (
                              <option key={machine.id} value={machine.id}>
                                {machineOptionLabel(machine.label, liveness, machine.id)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <input
                          value={target.cwd}
                          onChange={(event) => setTarget((t) => ({ ...t, cwd: event.target.value }))}
                          list={worktreePaths.length > 0 ? `start-worktrees-${task.id}` : undefined}
                          title={
                            worktreePaths.length > 0
                              ? 'pick one of this project’s worktrees, or type a path'
                              : undefined
                          }
                          placeholder="checkout path on that machine"
                          className="rounded border border-border bg-background px-1 py-0.5 font-mono text-[0.625rem]"
                        />
                        {worktreePaths.length > 0 ? (
                          <datalist id={`start-worktrees-${task.id}`}>
                            {worktreePaths.map((path) => (
                              <option key={path} value={path} />
                            ))}
                          </datalist>
                        ) : null}
                        <button
                          type="submit"
                          disabled={start.isPending || !target.cwd.trim() || !task.acceptance}
                          className="inline-flex min-h-6 items-center justify-center gap-1 rounded bg-primary px-2 text-[0.625rem] font-medium text-primary-foreground disabled:opacity-50"
                          title={task.acceptance ? 'send the brief and start pi' : 'add a done test first'}
                        >
                          {start.isPending ? <Loader2 className="animate-spin" size={10} /> : <Play size={10} />} start agent
                        </button>
                      </form>
                    ) : null}
                  </motion.div>
                );
              })}
              </AnimatePresence>
            </div>
          );
        })}
      </div>
      )}

      {/*
        The editor, as a sheet I lay out myself rather than the vendored drawer.
        The drawer's content column has no height and its children are wrapped in
        an unmounted-height `px-4` div, so capping it at `92dvh` clipped instead of
        scrolling: measured at 420x500 the fields' save button sat at y=632 inside
        a sheet ending at y=500 and could not be reached at all. A five-field form
        is exactly the case that needs `flex-col` + `min-h-0` + a scroll area, and
        those three have to be real ancestors of the fields.

        Bottom-anchored, not centred: at 160% type the phone keyboard takes the
        bottom half, and a sheet that grows from the bottom edge loses less than a
        box that has to shrink against both edges.
      */}
      {editing ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center">
          <div
            className="absolute inset-0 bg-black/70"
            onClick={closeEditor}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="edit card"
            className="relative flex max-h-[92dvh] w-full flex-col rounded-t-lg border border-border bg-background md:mb-6 md:max-w-2xl md:rounded-lg"
          >
            <div className="flex items-center gap-2 border-b border-border px-3 py-2">
              <span className="min-w-0 flex-1 text-xs text-muted-foreground">edit card</span>
              <button
                type="button"
                onClick={closeEditor}
                aria-label="close the editor"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X size={13} />
              </button>
            </div>

            {/* The only scrolling element: the fields. Header and footer are
                siblings, so neither can scroll away behind the keyboard. */}
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
              {/* The queue is the one thing about a card that is *not* one of its
                  fields: it is a request this cache owns, and the board shows it
                  as a one-word pill because a lane is 170px wide. Here there is
                  room for the sentence — how long it has waited and who it is
                  behind — and for the way out, which used to live only on that
                  14px pill. It stays above the fields, not in the footer: a
                  person opens this card to change it, and finding out it is in
                  line is the first thing they need to know. */}
              {editing.queue ? (
                <div className="mb-2 flex items-center gap-2 rounded-md border border-border bg-card px-2 py-1.5">
                  <p className="min-w-0 flex-1 text-[0.625rem] text-muted-foreground">
                    {queueTitle(editing.queue)}
                  </p>
                  <button
                    type="button"
                    disabled={dequeue.isPending}
                    onClick={() => {
                      setEditError(null);
                      dequeue.mutate({ id: editing.id });
                    }}
                    data-action="dequeue"
                    className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md border border-border px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                  >
                    {dequeue.isPending ? <Loader2 className="animate-spin" size={12} /> : <X size={12} />}
                    remove from queue
                  </button>
                </div>
              ) : null}
              <TaskForm
                // A new card in the sheet starts from that card's own values, so
                // the form must remount when the card changes.
                key={editing.id}
                id="task-edit-form"
                initial={draftOf(editing)}
                onSubmit={(draft) => edit.mutate({ task: editing, draft })}
                busy={edit.isPending}
                error={editError}
                showBlockedReason
                doneTests={doneTests}
                worktreeBranches={worktreeBranches}
                worktreePaths={worktreePathByBranch}
                dictationContext={{ project: project.name }}
                autoFocus
                hideActions
              />
            </div>

            <div className="flex items-center gap-2 border-t border-border px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
              {confirmDelete ? (
                <button
                  type="button"
                  onClick={() => remove.mutate(editing)}
                  disabled={remove.isPending}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md border border-destructive/60 px-2.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
                >
                  {remove.isPending ? <Loader2 className="animate-spin" size={12} /> : null}
                  delete card?
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (editing.run?.state === 'blocked') setAskBlocked(true);
                    else setConfirmDelete(true);
                  }}
                  aria-label="delete this card"
                  className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive"
                >
                  <Trash2 size={13} />
                </button>
              )}
              <p className="min-w-0 flex-1 text-[0.625rem] text-muted-foreground">
                {editing.acceptance
                  ? 'only changed fields are sent'
                  : 'no done test yet — this card cannot be started until it has one'}
              </p>
              <button
                type="button"
                onClick={closeEditor}
                className="inline-flex min-h-9 items-center rounded-md px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                cancel
              </button>
              <button
                type="submit"
                form="task-edit-form"
                disabled={edit.isPending}
                className="inline-flex min-h-9 items-center gap-1 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                {edit.isPending ? <Loader2 className="animate-spin" size={12} /> : null} save
              </button>
            </div>
          </div>

          {/*
            The one risk a delete cannot undo: a `blocked` run is an agent waiting
            on a person, so removing the card throws away a question nobody has
            answered yet. The store cannot see this (hc owns run state), so the
            gateway judges it — `deleteVerdict` in server/board.ts — and this is
            the "confirm" arm of that verdict. A live run never gets here: it is
            refused outright.
          */}
          {askBlocked && editing ? (
            <div className="absolute inset-0 z-10 flex items-center justify-center p-4">
              <div className="absolute inset-0 bg-black/60" onClick={() => setAskBlocked(false)} aria-hidden="true" />
              <div
                role="dialog"
                aria-modal="true"
                aria-label="delete a card whose agent is waiting"
                className="relative w-full max-w-sm rounded-lg border border-border bg-background p-4"
              >
                <p className="text-sm font-medium">this agent is waiting on you</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {editing.run?.detail ?? 'the run is blocked on an answer'}
                </p>
                <p className="mt-2 text-xs text-muted-foreground">
                  Deleting the card drops that question and its transcript is the only record left. The session stays.
                </p>
                <div className="mt-3 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    autoFocus
                    onClick={() => setAskBlocked(false)}
                    className="inline-flex min-h-9 items-center rounded-md px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    keep it
                  </button>
                  <button
                    type="button"
                    onClick={() => remove.mutate(editing)}
                    disabled={remove.isPending}
                    className="inline-flex min-h-9 items-center gap-1 rounded-md border border-destructive/60 px-2.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
                  >
                    {remove.isPending ? <Loader2 className="animate-spin" size={12} /> : null}
                    delete anyway
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

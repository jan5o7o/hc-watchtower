// Every prompt this gateway hands to a model, and the one place they are edited.
//
// The app has exactly two things that talk to pi with a prompt it composes:
//
//   * the **custodian** — a fixed system prompt plus the three preset questions;
//   * a **card's run** — the brief `POST /api/tasks/<id>/start` sends as the
//     session's first message.
//
// Both used to be `const` strings in the files that send them, which is why this
// module exists: the words are a choice ("propose at most three cards", "end with
// `HANDOFF: review`"), and a choice that can only be changed by a deploy is one
// nobody makes. The settings page (`/settings`) lists them, and the gateway reads
// them from here on every call — no restart, no rebuild.
//
// **The default lives in code, the override in the database.** A fresh install
// seeds nothing (`prompt` in `db.ts` is empty), so a new prompt costs no
// migration and cannot arrive half-populated; `promptBody()` falls back to the
// text below. Saving the default text back, or `DELETE /api/prompts/<id>`,
// deletes the row — "reset" is therefore not a second copy that can drift from
// the build.
//
// The brief is a **template** because it carries the run's own facts (title,
// scope, done test, branch). A line whose placeholder resolves to nothing is
// dropped whole, which is how an optional branch line disappears for a card
// started on its default branch — see `renderTemplate`.
import { deletePromptRow, listPromptRows, savePromptRow } from './db';

export type PromptGroup = 'custodian' | 'run';

export interface PromptDef {
  /** Stable key: `<group>.<name>`. It is what the API and the database speak. */
  id: string;
  group: PromptGroup;
  /** The prompt's name on the settings page. */
  title: string;
  /** One line saying what this prompt is for, in the words of the feature. */
  description: string;
  /** What this build uses when the database has no row for it. */
  defaultBody: string;
  /**
   * Tokens the body may interpolate, in the order a person should think of them.
   * Empty for a plain prompt — and then `{{…}}` is left alone rather than
   * checked, because a system prompt may legitimately contain braces.
   */
  placeholders: string[];
  /**
   * Tokens an edit must keep. A brief without the done test is a run that can
   * never claim it passed, so that is refused rather than discovered later.
   */
  required: string[];
  /** Refused above this: a prompt is instructions, not a document. */
  maxChars: number;
}

/**
 * The custodian's system prompt.
 *
 * Kept verbatim from where it lived (`server/custodian.ts`): the rules are what
 * makes an answer short, cited and honest about missing facts, and the shape of
 * a proposal is what the board's `HANDOFF` line depends on.
 */
const CUSTODIAN_SYSTEM = [
  'You are the custodian of one software project. You report; you do not act.',
  'You cannot edit files, run commands, or move cards — you have no tools.',
  'Answer from the facts below only. If a fact is missing, say it is missing.',
  '',
  'Rules:',
  '- at most 250 words, markdown, no preamble and no restating the question',
  '- cite card titles, terminal addresses and commit hashes exactly as given',
  '- when you propose work, write it as: - <title> — done when: <executable command>',
  '- never invent a commit, a card, or a file path',
].join('\n');

/**
 * The three preset questions.
 *
 * Their ids (`custodian.state`, …) are what `CUSTODIAN_PRESETS` in
 * `server/custodian.ts` resolves to, and what the custodian log records as
 * `preset` — so renaming the text never rewrites history.
 */
const CUSTODIAN_PRESETS: Array<{ id: string; title: string; description: string; body: string }> = [
  {
    id: 'custodian.state',
    title: 'state of play',
    description: 'the first preset: where the project stands right now',
    body: 'Where does this project stand right now? Summarise the board, the live runs and the recent commits.',
  },
  {
    id: 'custodian.stale',
    title: "what's stale",
    description: 'the second preset: what has stopped moving',
    body: 'What is stale or stuck here? Name cards that have not moved, terminals that are idle or blocked, and branches that look abandoned.',
  },
  {
    id: 'custodian.next',
    title: 'what next',
    description: 'the third preset: proposals, each with a done test',
    body: 'What should I do next on this project? Propose at most three cards, each with an executable done-test.',
  },
];

/**
 * The lines that let an agent ask for cards on the project's board.
 *
 * One block, rendered into both agent-facing prompts (`task.brief` and
 * `session.brief`), because a card's run and a project's session can both find
 * work worth filing — and two copies of a format the parser reads would be two
 * chances for the two to disagree with `proposalsOf` in `server/board.ts`. The
 * block is *text*, so an operator can reword it on `/settings`; the sentinel's
 * spelling (`CARD:`, `::`) is what the parser matches, which is why the default
 * is pinned by `prompts.test.ts`.
 *
 * "A person decides" is the load-bearing sentence: this is the one place an
 * agent is told it may touch the board at all, and it is told in the same breath
 * that it does not move anything.
 */
const PROPOSAL_BLOCK = [
  '',
  'This project has a board of cards: a title, a scope, and the command that proves the work is done.',
  'You may propose cards for work you find. A person decides what happens next — you never move,',
  'start or finish a card, and you never claim one is done.',
  'To propose one, put it on a line of its own in your final message, at most five:',
  'CARD: <title> :: <what the work is> :: <the command that proves it is done>',
  'Only your final message is read, and a line inside a code fence is ignored.',
];

/**
 * The brief a card's run is started with.
 *
 * A template, because the run's own facts are interpolated: the card's title and
 * scope, the done test it must report, and the branch it may not leave. The
 * `HANDOFF` line is the board's contract (`handoffOf` in `server/board.ts`) — an
 * edit here that removes it leaves every run's card in `doing` for a person to
 * drag, which is why the two tokens the run cannot work without are `required`.
 */
const TASK_BRIEF = [
  '{{title}}',
  '',
  '{{brief}}',
  '',
  'Done when this passes: `{{acceptance}}`',
  'Work on branch {{branch}}. Commit there; do not touch other branches.',
  // The run's own directory, and the reason it is said out loud: a project can
  // have several checkouts on one machine now (a worktree per card), so "the
  // repo" is no longer one directory and an agent that wanders into another one
  // is exactly the failure `checkout_busy` used to prevent by refusing the start.
  'Work only in `{{cwd}}` — the same repository may have other checkouts on this machine; do not edit or commit in them.',
  // Dropped when the checkout has no preview (`renderTemplate`'s rule), which is
  // most of the time: a card with no server has nowhere to look, and saying "the
  // preview is at " would be a sentence about nothing.
  'This change is served at {{preview}} — look at it there before you claim the done test passes.',
  '',
  'Finish with a short summary of what you changed and the exact output of the done test above.',
  'If you cannot proceed, say precisely what you are blocked on and stop — do not guess.',
  ...PROPOSAL_BLOCK,
  'End your final message with exactly one line of its own: `HANDOFF: review` once the done test',
  'passes and your work is committed, or `HANDOFF: blocked` if you need a decision from a person.',
  'The board reads that line and moves the card to review; it never moves it to done.',
].join('\n');

/**
 * The first message a session started from a project's page is sent.
 *
 * A card's run arrives with a brief because somebody wrote it for that card; a
 * session a person opens from a project page arrived with *nothing* — no project
 * name, no board, no rules — which is why "add this as tasks to our project" had
 * to be interpreted from scratch. This is that context, and the only place an
 * agent is told the board exists at all.
 *
 * `{{project}}` is the project's name as the session recorded it. It may be
 * missing (a session linked to a project id without a name); the intro line is
 * then dropped whole and the board rules still stand.
 */
const SESSION_BRIEF = [
  'You are working in the watchtower project "{{project}}".',
  'This session was started from that project\'s page, so the project — its code, its board,',
  'its cards — is the subject of the work.',
  ...PROPOSAL_BLOCK,
].join('\n');

/** The catalog, in the order the settings page lists it. */
export const PROMPTS: PromptDef[] = [
  {
    id: 'custodian.system',
    group: 'custodian',
    title: 'system prompt',
    description: 'sent with every custodian question: the role, the limits and the answer shape',
    defaultBody: CUSTODIAN_SYSTEM,
    placeholders: [],
    required: [],
    maxChars: 6_000,
  },
  ...CUSTODIAN_PRESETS.map(
    (preset): PromptDef => ({
      id: preset.id,
      group: 'custodian',
      title: preset.title,
      description: preset.description,
      defaultBody: preset.body,
      placeholders: [],
      required: [],
      maxChars: 2_000,
    }),
  ),
  {
    id: 'task.brief',
    group: 'run',
    title: 'card brief',
    description: 'the first message a started card sends — a template of the card and the run',
    defaultBody: TASK_BRIEF,
    placeholders: ['title', 'brief', 'acceptance', 'branch', 'cwd', 'preview'],
    // `cwd` is required, not optional: a line with an empty placeholder is
    // dropped, and a brief that quietly stopped naming the run's directory would
    // be a brief that reads fine and points at nothing.
    required: ['title', 'brief', 'acceptance', 'cwd'],
    maxChars: 6_000,
  },
  {
    id: 'session.brief',
    group: 'run',
    title: 'session brief',
    description: 'the first message a session started from a project page sends: which project, and what it may propose',
    defaultBody: SESSION_BRIEF,
    placeholders: ['project'],
    // The project is the whole point of the message: without its name the agent
    // is told about "this project" and cannot say which one it proposed work for.
    required: ['project'],
    maxChars: 4_000,
  },
];

export function promptDef(id: string): PromptDef | undefined {
  return PROMPTS.find((prompt) => prompt.id === id);
}

/** One prompt as the API serves it: the text in use, plus where it came from. */
export interface PromptView {
  id: string;
  group: PromptGroup;
  title: string;
  description: string;
  /** The body the next call will use. */
  body: string;
  /** This build's text — what a reset goes back to. */
  defaultBody: string;
  /** True when this instance's database holds an edit for it. */
  overridden: boolean;
  /** When the edit was saved; null for a prompt nobody has touched. */
  updatedAt: number | null;
  placeholders: string[];
  required: string[];
  maxChars: number;
}

function rowsById(): Map<string, { body: string; updated_at: number }> {
  return new Map(listPromptRows().map((row) => [row.id, { body: row.body, updated_at: row.updated_at }]));
}

function viewOf(def: PromptDef, row: { body: string; updated_at: number } | undefined): PromptView {
  return {
    id: def.id,
    group: def.group,
    title: def.title,
    description: def.description,
    body: row?.body ?? def.defaultBody,
    defaultBody: def.defaultBody,
    overridden: row !== undefined,
    updatedAt: row?.updated_at ?? null,
    placeholders: def.placeholders,
    required: def.required,
    maxChars: def.maxChars,
  };
}

/** Every prompt, with the edits this instance has made. */
export function listPrompts(): PromptView[] {
  const rows = rowsById();
  return PROMPTS.map((def) => viewOf(def, rows.get(def.id)));
}

/** One prompt, or null for an id this build does not know. */
export function promptView(id: string): PromptView | null {
  const def = promptDef(id);
  if (!def) return null;
  const row = listPromptRows().find((entry) => entry.id === id);
  return viewOf(def, row ? { body: row.body, updated_at: row.updated_at } : undefined);
}

/**
 * The text to send, right now.
 *
 * An unknown id answers an empty string rather than a guess: every caller here
 * passes an id from `PROMPTS`, and a lookup that silently invented text would be
 * a prompt nobody could find on the settings page.
 */
export function promptBody(id: string): string {
  const def = promptDef(id);
  if (!def) return '';
  const row = listPromptRows().find((entry) => entry.id === id);
  return row?.body ?? def.defaultBody;
}

/** The preset question for a custodian preset id (`state`, `stale`, `next`). */
export function presetQuestion(preset: string): string {
  return promptBody(`custodian.${preset}`).trim();
}

const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9]*)\s*\}\}/gi;

/** The placeholder names a template line uses, in order, without repeats. */
export function placeholdersIn(text: string): string[] {
  const seen: string[] = [];
  for (const match of text.matchAll(PLACEHOLDER)) {
    const name = match[1]!.toLowerCase();
    if (!seen.includes(name)) seen.push(name);
  }
  return seen;
}

/**
 * A template with the run's facts in it.
 *
 * Two rules, and the second is the reason this is a function instead of a
 * `replaceAll` chain:
 *
 *   * **A line whose placeholder is empty is dropped whole.** The brief's branch
 *     line is the only optional one — a card started on its default branch has
 *     no branch to name — and leaving `Work on branch .` behind would be an
 *     instruction about nothing. The default template is written so a dropped
 *     line costs no meaning: it is `Work on branch {{branch}}. …`, complete in
 *     itself.
 *   * **One pass.** Substitution is a single regex replace per line, so a value
 *     that happens to contain `{{title}}` (a card's own brief quoting the
 *     template) is not substituted again.
 */
export function renderTemplate(template: string, values: Record<string, string>): string {
  const lines = template.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const used = placeholdersIn(line);
    if (used.some((name) => !(values[name] ?? '').trim())) continue;
    kept.push(
      line.replace(PLACEHOLDER, (whole, name: string) => {
        const key = name.toLowerCase();
        return key in values ? values[key]! : whole;
      }),
    );
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * The brief a started card sends as its session's first message.
 *
 * The words are a prompt (`task.brief`, edited on `/settings`); this function only
 * fills in the run's own facts. It lives here rather than beside the route because
 * it is the prompt's renderer, and a rule that composes an agent's instructions is
 * worth testing without a gateway.
 *
 * `branch` may be empty: a card started on its default branch has no branch to
 * name, and `renderTemplate` drops the line that would otherwise say "work on
 * branch .".
 */
export function cardBrief(task: {
  title: string;
  brief: string;
  acceptance: string;
  /** The branch actually checked out for this run — the worktree's when the card
   *  does not name one, which is the normal case for a card started in one. */
  branch: string | null;
  /** The directory the agent is being started in. */
  cwd: string;
  /** Where that checkout is being served, when it is (a worktree's preview). */
  preview?: string | null;
}): string {
  return renderTemplate(promptBody('task.brief'), {
    title: task.title,
    brief: task.brief,
    acceptance: task.acceptance,
    branch: task.branch ?? '',
    cwd: task.cwd,
    preview: task.preview ?? '',
  });
}

/**
 * The first message a session started from a project page is sent.
 *
 * The words are a prompt (`session.brief`, edited on `/settings`); this fills in
 * the project. Same shape as `cardBrief`, for the same reason: a rule that
 * composes an agent's instructions should be testable without a gateway.
 */
export function sessionBrief(projectName: string | null): string {
  return renderTemplate(promptBody('session.brief'), { project: projectName ?? '' });
}

export interface PromptSaveFailure {
  ok: false;
  /** 400 for the edit's own shape, 404 for an id this build does not have. */
  status: 400 | 404 | 413;
  error: string;
  detail: string;
}

export type PromptSaveResult = { ok: true; prompt: PromptView } | PromptSaveFailure;

/**
 * What is wrong with a body, or null when it is sendable.
 *
 * Checked on the gateway rather than in the form, because the form is one client
 * of this and a curl is another: an empty prompt is a call pi cannot answer, and
 * a brief without its done test is a run that can never be reviewed.
 */
export function validatePromptBody(def: PromptDef, raw: string): PromptSaveFailure | null {
  const body = raw.replace(/\r\n/g, '\n').trim();
  if (!body) {
    return { ok: false, status: 400, error: 'prompt_required', detail: 'a prompt cannot be empty' };
  }
  if (body.length > def.maxChars) {
    return {
      ok: false,
      status: 413,
      error: 'prompt_too_long',
      detail: `${body.length} characters — ${def.title} is capped at ${def.maxChars}`,
    };
  }
  if (def.placeholders.length > 0) {
    const used = placeholdersIn(body);
    const unknown = used.filter((name) => !def.placeholders.includes(name));
    if (unknown.length > 0) {
      return {
        ok: false,
        status: 400,
        error: 'unknown_placeholder',
        detail: `${unknown.map((name) => `{{${name}}}`).join(', ')} is not one of ${
          def.placeholders.map((name) => `{{${name}}}`).join(', ')
        }`,
      };
    }
    const missing = def.required.filter((name) => !used.includes(name));
    if (missing.length > 0) {
      return {
        ok: false,
        status: 400,
        error: 'missing_placeholder',
        detail: `keep ${missing.map((name) => `{{${name}}}`).join(', ')} — a run cannot work without it`,
      };
    }
  }
  return null;
}

/**
 * Saves one prompt, or deletes the row when the text is the build's own.
 *
 * Storing the default as an override would be a row that says "edited" the day
 * after a deploy changed the default, and a reset that reset to a stale copy —
 * so equality is the reset.
 */
export function savePrompt(id: string, raw: string): PromptSaveResult {
  const def = promptDef(id);
  if (!def) {
    return { ok: false, status: 404, error: 'unknown_prompt', detail: `${id} is not a prompt this gateway sends` };
  }
  const invalid = validatePromptBody(def, raw);
  if (invalid) return invalid;
  const body = raw.replace(/\r\n/g, '\n').trim();
  if (body === def.defaultBody.trim()) {
    deletePromptRow(id);
  } else {
    savePromptRow(id, body);
  }
  return { ok: true, prompt: promptView(id)! };
}

/** Drops an edit, so the next call uses this build's text again. */
export function resetPrompt(id: string): PromptView | null {
  const def = promptDef(id);
  if (!def) return null;
  deletePromptRow(id);
  return promptView(id);
}

/** `custodian` / `run`, said the way a heading would. */
export function groupLabel(group: PromptGroup): string {
  return group === 'custodian' ? 'custodian' : 'card runs';
}

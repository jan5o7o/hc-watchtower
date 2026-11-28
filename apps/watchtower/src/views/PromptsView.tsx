// Prompt templates — the words this gateway hands to pi, editable in place.
// It is the first page of the rail's `settings` section (`/settings/prompts`).
//
// Two features compose a prompt: the **custodian** (a system prompt and its three
// preset questions) and a **task card's run** (the brief `start` sends as the
// session's first message). Both used to be constants in the files that send
// them, so the only way to change how the fleet's agents were asked to behave was
// a deploy. This page is the edit: the gateway reads each prompt from its own
// table at call time (`server/prompts.ts`), so a save is the next question's
// wording.
//
// Four things about the shape:
//
//   * **The two groups are tabs, not two headings stacked.** They are two
//     features a person edits one at a time ("how does the custodian answer" is a
//     different afternoon from "what is a card told"), and stacked, the second
//     group sat below 1 900 px of textareas — reachable only by scrolling past
//     work you were not doing. `TabBar` is the app's one tab row.
//   * **Both panels stay mounted, the inactive one `hidden`.** A draft is local
//     state: unmounting it on a tab switch would throw away a half-edited prompt,
//     which is the one thing a form must never do.
//   * **Each prompt is a `Collapsible` row, closed until asked.** Four open
//     textareas is the wall the tabs were meant to end — the *list* is what a
//     person scans ("which prompt do I want"), so the row carries the name, the
//     `edited`/`default` pill and when it was saved, and the box is one tap in.
//     Collapsing unmounts the body, so the drafts live in this view, not in the
//     row, and a saved/refused write is stated on the row (the `unsaved` pill) —
//     otherwise shutting a row would hide an edit that is not saved yet.
//   * **One card per group, rows separated by hairlines** — the app's list idiom.
//     A card per prompt would be five boxes to scan for the one you want.
//   * **The default is not a second copy.** `reset to default` deletes this
//     instance's edit and the build's text comes back, which is why the control is
//     drawn only when there is an edit to drop (the `edited` pill).
//   * **Save is disabled until the text changes**, and the counter says how much
//     room is left, because the gateway refuses an empty or oversized prompt and a
//     button that fails on tap taught nobody the rule.
import { useState } from 'react';
import { Loader2, RotateCcw, Save } from 'lucide-react';
import Collapsible from '../components/Collapsible';
import { PageHeader } from '../components/shell/PageHeader';
import TabBar, { type TabItem } from '../components/TabBar';
import { CardSkeleton } from '../components/Skeletons';
import { formatAgo, useNow } from '../hooks/useFleet';
import { usePrompts, useResetPrompt, useSavePrompt, type PromptEntry, type PromptGroup } from '../hooks/usePrompts';
import { cn } from '../lib/utils';

const PILL = 'rounded-full border px-2 py-0.5 text-[0.625rem] font-medium';

/** The two tabs, in the order a person meets the features. */
const GROUP_COPY: Record<PromptGroup, { tab: string; blurb: string }> = {
  custodian: {
    tab: 'custodian',
    blurb:
      'one question about one project, answered from its facts. Stateless and read-only: pi runs with no session and no tools, so the words are the whole of the instruction.',
  },
  run: {
    tab: 'agents',
    blurb:
      'what watchtower says to an agent it starts: a card\'s first message, filled in from the card and the run, and the context a project session is given. A line whose placeholder is empty is dropped, which is how the branch sentence disappears on the default branch.',
  },
};

/**
 * A template's placeholders, said as text: `{{title}} · {{brief}} · …`
 *
 * Rendered only for a template. A plain prompt has none, and four copies of "no
 * placeholders" under four prompts would be a line of noise on every box.
 */
function tokens(entry: PromptEntry): string {
  const required = new Set(entry.required);
  return entry.placeholders
    .map((name) => (required.has(name) ? `{{${name}}}` : `{{${name}}} (optional)`))
    .join(' · ');
}

/**
 * One prompt: its line, and — when the row is opened — its words.
 *
 * Nothing here holds state of its own. `Collapsible` unmounts its body when the
 * row shuts, so a draft kept here would die on the first collapse; the text, the
 * two writes and their outcome all live in the view and arrive as props. What
 * this draws is the row's own summary: the name, `edited`/`default`, `unsaved`
 * while the box differs from what the gateway sends, and when it was saved.
 */
function PromptRow({
  entry,
  draft,
  onChange,
  onSave,
  onReset,
  saving,
  resetting,
  error,
}: {
  entry: PromptEntry;
  draft: string;
  onChange: (text: string) => void;
  onSave: () => void;
  onReset: () => void;
  saving: boolean;
  resetting: boolean;
  error: Error | null;
}) {
  const now = useNow(30_000);
  const changed = draft.trim() !== entry.body.trim() && draft.trim().length > 0;
  const busy = saving || resetting;

  return (
    <Collapsible
      className="border-b border-border/60 last:border-b-0"
      // The house list row height. The default `py-1.5` inside `min-h-9` is
      // exactly 36 px; the extra 8 px I had here made it 37.
      rowClassName="min-h-9"
      label={
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-sm font-medium">{entry.title}</span>
          <span
            className={cn(
              PILL,
              entry.overridden
                ? 'border-brand/50 text-foreground'
                : 'border-border bg-muted/40 text-muted-foreground',
            )}
            title={
              entry.overridden
                ? 'this gateway sends an edited prompt, not the one the build ships'
                : 'the text compiled into this build'
            }
          >
            {entry.overridden ? 'edited' : 'default'}
          </span>
          {changed ? (
            <span
              className={cn(PILL, 'border-warning/50 state-ink-pending')}
              title="this box differs from what the gateway sends — it is not saved yet"
            >
              unsaved
            </span>
          ) : null}
          <span className="ml-auto shrink-0 font-mono text-[0.625rem] text-muted-foreground">
            {entry.updatedAt ? `saved ${formatAgo(entry.updatedAt, now)}` : entry.id}
          </span>
        </span>
      }
    >
      <div className="flex min-w-0 flex-col gap-1.5 px-3 pb-3 pt-1">
        <p className="text-xs text-muted-foreground">{entry.description}</p>

        <textarea
          value={draft}
          onChange={(event) => onChange(event.target.value)}
          aria-label={`${entry.title} prompt`}
          spellCheck
          rows={entry.maxChars > 3_000 ? 12 : 5}
          className="w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-xs leading-relaxed"
        />

        {entry.placeholders.length > 0 ? (
          <p className="break-words font-mono text-[0.625rem] text-muted-foreground">{tokens(entry)}</p>
        ) : null}

        {error ? (
          <p className="text-xs text-destructive">{error.message}</p>
        ) : entry.body !== entry.defaultBody && draft.trim() === entry.defaultBody.trim() ? (
          // Saving the build's own text is a reset, and the gateway does exactly
          // that — so say it rather than let a disappearing pill surprise anyone.
          <p className="text-xs text-muted-foreground">
            this is the default text — saving drops the edit instead
          </p>
        ) : null}

        <div className="mt-1 flex flex-wrap items-center gap-2">
          <span
            className={cn(
              'min-w-0 flex-1 font-mono text-[0.625rem] text-muted-foreground',
              draft.length > entry.maxChars && 'text-destructive',
            )}
          >
            {draft.length}/{entry.maxChars}
          </span>
          {entry.overridden ? (
            <button
              type="button"
              onClick={onReset}
              disabled={busy}
              title="drop this instance's edit — the build's text comes back"
              className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              {resetting ? <Loader2 className="animate-spin" size={12} /> : <RotateCcw size={12} />}
              reset to default
            </button>
          ) : null}
          <button
            type="button"
            onClick={onSave}
            disabled={busy || !changed || draft.length > entry.maxChars}
            className="inline-flex min-h-9 items-center gap-1 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            {saving ? <Loader2 className="animate-spin" size={12} /> : <Save size={12} />}
            save
          </button>
        </div>
      </div>
    </Collapsible>
  );
}

/**
 * One tab's panel: the blurb, then the card of rows.
 *
 * `hidden` rather than unmounted — see the note at the top of the file. The
 * section stays in the DOM so a draft survives a look at the other tab. The rows
 * are the view's (it owns their drafts), so this is only the frame.
 */
function Panel({
  group,
  hidden,
  children,
}: {
  group: PromptGroup;
  hidden: boolean;
  children: React.ReactNode;
}) {
  return (
    <section hidden={hidden} aria-label={GROUP_COPY[group].tab}>
      <p className="mb-1.5 max-w-prose text-xs text-muted-foreground">{GROUP_COPY[group].blurb}</p>
      <div className="rounded-lg border border-border bg-card">{children}</div>
    </section>
  );
}

export default function PromptsView() {
  const prompts = usePrompts();
  const rows = prompts.data ?? [];
  const custodian = rows.filter((row) => row.group === 'custodian');
  const runs = rows.filter((row) => row.group === 'run');

  // **The drafts live here, not in the rows.** A row is a `Collapsible`, so its
  // body is unmounted the moment it shuts — a textarea holding the draft would
  // take the edit with it. One id → text map, cleared on a write that landed so
  // the box follows what the gateway now sends.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftOf = (entry: PromptEntry): string => drafts[entry.id] ?? entry.body;
  const clearDraft = (id: string) =>
    setDrafts((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });

  // The two writes live here too, for the same reason: a mutation owned by a row
  // would lose its observer (and its cache patch) if the row were shut mid-save.
  const save = useSavePrompt();
  const reset = useResetPrompt();
  const rowFor = (entry: PromptEntry) => (
    <PromptRow
      key={entry.id}
      entry={entry}
      draft={draftOf(entry)}
      onChange={(text) => setDrafts((current) => ({ ...current, [entry.id]: text }))}
      onSave={() =>
        save.mutate({ id: entry.id, body: draftOf(entry) }, { onSuccess: () => clearDraft(entry.id) })
      }
      onReset={() => reset.mutate(entry.id, { onSuccess: () => clearDraft(entry.id) })}
      saving={save.isPending && save.variables?.id === entry.id}
      resetting={reset.isPending && reset.variables === entry.id}
      // The refusal belongs to the row that asked for it, not to the page.
      error={
        save.variables?.id === entry.id && save.error
          ? (save.error as Error)
          : reset.variables === entry.id && reset.error
            ? (reset.error as Error)
            : null
      }
    />
  );
  // Local state, like every other in-page tab in the app: which group you are
  // reading is a view of this page, not somewhere to link to. `run` for the
  // second tab because that is the contract's own word for a card's run.
  const [tab, setTab] = useState<PromptGroup>('custodian');
  const tabs: TabItem[] = [
    {
      id: 'custodian',
      label: GROUP_COPY.custodian.tab,
      title: 'the custodian: one system prompt and its three preset questions',
      count: custodian.length || null,
    },
    {
      id: 'run',
      label: GROUP_COPY.run.tab,
      title: "what an agent is told: a card's brief, and a session's context",
      count: runs.length || null,
    },
  ];

  return (
    <section>
      <PageHeader
        title="Prompt templates"
        subtitle="the words this gateway hands to pi — read at call time, so a save is the next question's"
      />

      {rows.length > 0 ? (
        <TabBar
          label="prompt groups"
          items={tabs}
          value={tab}
          onChange={(id) => setTab(id as PromptGroup)}
          className="mb-3"
        />
      ) : null}

      {prompts.isPending ? <CardSkeleton form /> : null}

      {prompts.isError ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2">
          <p className="text-xs font-medium text-destructive">the prompts could not be read</p>
          <p className="mt-1 break-words text-xs text-muted-foreground">
            {(prompts.error as Error).message}
          </p>
        </div>
      ) : null}

      {/* An older gateway answers the route as an unknown `/api/` path, which is
          a 404 — say that the build is behind rather than that the page is
          broken. */}
      {!prompts.isPending && !prompts.isError && rows.length === 0 ? (
        <div className="rounded-lg border border-border bg-card px-4 py-8 text-center">
          <p className="text-sm">This gateway does not serve prompts.</p>
          <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
            The page shipped with a UI build ahead of its server: restart the gateway
            on the new build and the list appears.
          </p>
        </div>
      ) : null}

      {rows.length > 0 ? (
        <>
          <Panel group="custodian" hidden={tab !== 'custodian'}>
            {custodian.map(rowFor)}
          </Panel>
          <Panel group="run" hidden={tab !== 'run'}>
            {runs.map(rowFor)}
          </Panel>
        </>
      ) : null}
    </section>
  );
}

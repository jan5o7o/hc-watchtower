# Worktrees — a card's own checkout

**Why this file exists.** Every card in a project used to run in that project's
one shared space, so a second start into the same directory was refused
(`checkout_busy`) and waited in a queue: two agents editing one tree is
unrecoverable, and no later step can untangle it. A **worktree** is the escape git
already provides — the same repository, a second checkout, its own branch and its
own `node_modules` — and it is what lets two cards be live at the same time.

This is the whole feature as built: the row, the rules, the tagging, the preview
address, what was measured, and what is deliberately **not** built.

| | |
|---|---|
| module | `apps/watchtower/server/worktrees.ts` |
| table | `worktree` in `server/db.ts` (additive; per gateway) |
| routes | `GET/POST /api/worktrees`, `PATCH/DELETE /api/worktrees/<id>` |
| UI | the board's third list (`tasks · archived · worktrees`); the card form's `worktree / branch` field; chips in both session forms; a `worktrees` card in the workspaces tab |
| brief | `task.brief` gained `{{cwd}}` (required) and `{{preview}}` (optional) |
| root | `WORKTREES_ROOT`, default `~/worktrees` (`~` expanded **on the target machine**) |

Established 2026-11-14, contract 4 unchanged (nothing new is in the store).

## The row

`worktree` is this gateway's own memory of a directory **it made**:
`id, project_id, machine_id, repo_path, path, branch, base_branch, title,
preview_url, created_at`. That is what makes a directory removable by us, and what
stops the same branch being cut twice. Like `queue`, `prompt` and `custodian_log`
it is not a cache of hc: git owns whether the directory exists, and every read
asks the machine.

Three answers, never collapsed (the app's rule for pi, applied to a directory):

- `exists: true` — the directory is there;
- `exists: false` — the machine said it is gone (removal then **prunes** the row and
  runs `git worktree prune`);
- `exists: null` — **the machine could not be asked.** Not gone. A removal on this
  answer refuses (`machine_unreachable`) rather than forgetting a live checkout.

## Cutting one

```
git worktree add <WORKTREES_ROOT>/<project slug>/<branch slug> -b <branch> <base>
```

- **Everything is remote.** The repo may be on another machine, so every call is
  `hc exec --on <machine> --cwd <repo> -- env PATH=<login PATH> git …`, the shape
  `custodian.ts` uses. Cutting a worktree for `my-app` on a second machine and
  removing it again is the smoke test that proves it.
- **The repo is the project's space on that machine** (its default space first). A
  project with no space there is refused with `no_checkout`, and the refusal
  **names the machines that do have one**. A project with no repo at all is
  refused with `not_a_repo` (its checkout is the only copy — and the workspaces tab
  says so and hides the form, rather than offering an action that can only fail).
- **The base** is what the caller names, else the project's `defaultBranch` when it
  resolves on that machine, else the checkout's HEAD. Inheriting "whatever a person
  last had checked out there" is not a base a card should get.
- **A new branch starts clean; an existing one is checked out instead** (a refused
  `-b` is not an error). `validateBranch` refuses what git refuses — in a sentence,
  before anything is created: spaces, `..`, `//`, a leading `-` or `/`, a trailing
  `/` or `.`, anything outside `[A-Za-z0-9._/-]`, over 100 characters.
- **A branch is not deleted with the worktree.** Removing a checkout and throwing
  away a branch are different decisions.

## Removing one

Two refusals, both deliberate:

- **not ours** — a directory under the root that no row names is somebody else's
  checkout (a `git worktree add` from a session): listed read-only, never removed;
- **dirty** — `git status --porcelain` is not empty, so the 409 names the files
  (`notes/`, `src/App.tsx`, …) and `?force=1` is a *second press* after reading
  them. A worktree can hold a run's only copy of its work.

The UI is the same rule: the bin asks once; a dirty answer puts `discard those
files` (36 px, destructive tone) inside the row, under a sentence naming the files.

## Tagging: where a card runs

- **A card's `branch` is the tag, and it decides the run.** The card form's field is
  labelled `worktree / branch` (`aria-label` "worktree or branch") and lists the
  project's worktree branches as a native `<datalist>`; while a branch is typed
  that names a checkout the field says `→ runs in …/<project>/<branch>` under
  itself. Every path that starts a card resolves the branch to its worktree and
  only falls back to the project's default space when there is none: the footer's
  `start`, `add and start`, `add to queue`, and the re-opened form after a refusal
  (`targetFor` in `ProjectBoard.tsx`).
- **A branch with no worktree runs in the shared checkout** — exactly where such a
  card always ran. Nothing cuts a worktree behind the user's back.
- **A session is tagged with the checkout it was created in.** The gateway resolves
  `worktree_id` and a `worktree_branch` snapshot from the cwd **at create**, so
  every creator is tagged — the compose form, a bookmark, a script — and the chip
  survives the worktree row being removed (the same reason `project_name` is a
  snapshot). Both session forms offer the project's worktrees as chips; a chip sets
  machine **and** cwd together, because a worktree is a (machine, path) pair and
  half of it is a session in the wrong place.

## The preview address

**The app does not host the preview.** A dev server or a built instance does — the
hand-made one (a second instance from a git worktree, on its own port, sharing
the host's store) is the worked
example (`https://watchtower-eval.example.com:8444`, a second instance on the same host).
What the app owns is the **address**:

- `preview_url` on the row: set at create or later with the pencil
  (`PATCH /api/worktrees/<id> {previewUrl}`), cleared by an empty field.
  `normalisePreviewUrl` accepts only `http`/`https` — a `javascript:` URL is a
  script somebody else wrote — takes a bare `host:port` as `https`, and strips a
  trailing slash. A `host:port` is **not** a scheme: the rule tells them apart by
  what follows the colon (a port is digits) and only `x://` is handed to `new URL`.
- **A dot says whether anything answers.** `probePreview` does a `HEAD` with a
  2.5 s timeout, follows redirects, and counts **any** answer as up — a 401/403/404
  still proves a listener; that is all it can establish. Cached 30 s per URL so a
  board render is not a request per row. Down reads *"nothing is answering right
  now (a stopped server or a closed port)"* — never "the preview is broken".
- **The agent is told the same address.** `task.brief` carries
  `This change is served at {{preview}} — look at it there before you claim the
  done test passes.` The line is dropped when there is no URL, which is most of the
  time (a card with no server has nowhere to look).

## The board

The strip is `tasks · archived · worktrees`, three labels in one row, each drawn at
every count and each the control for the list it names (local state, like the
archive swap — a view of the board, not somewhere to link to). The `worktrees`
count is every checkout the panel will list: ours plus git's, each once.

A row says: branch (truncating), `on disk` / `missing` / `unreachable`, `N cards`
(cards of this project whose `cwd` is that directory), `N sess` (sessions created
in it), machine · path · base, then the preview line (dot + link + pencil) and the
two acts — a session in it (the compose form aimed at that folder through
`ctxMachine` + `cwd`) and remove. `git worktree list` rows we did not cut are listed
read-only underneath, which is how "somebody made this by hand" stays visible.

The empty state is a claim and waits for the read: with a repo, *"no worktrees —
this project has one checkout, so cards take turns"*; without one, the no-repo
sentence. **A fresh worktree has no `node_modules`**, so a real done test fails
until something installs — the known gap, see below.

## Measured (built SPA, 420 / 840 / 1280)

- strip: `tasks 11 · archived 64 · worktrees 3` at 36 px; `new task` ends at x 404
  in a 420 viewport; no horizontal scroll;
- a worktree row: 69 px without a preview, 101 px with one; branch truncates with a
  `title`; `on disk` pill 60 px; both actions 36 × 36;
- the create form: `worktree / branch` lists the project's branches, and
  `→ runs in …/<project>/<branch>` appears only once the branch names a checkout;
- cross-machine: cut + remove for a project on a second machine verified with
  `hc exec --on machine-a -hc … git worktree list` on both ends;
- parallel: two cards `working` at the same moment in two worktrees, while a third
  aimed at a held checkout was refused `checkout_busy` naming the holder;
- the preview probe: live `:8444` → dot-up, a closed port → dot-down, no URL →
  no dot;
- a real run's brief was read back out of the transcript and contains
  `Work only in …` + `This change is served at …`.

## Deliberately not built (the pause)

The vocabulary is frozen at **project · card · worktree · session · preview**. The
following were designed and then held back, on purpose — each is a new noun for an
annoyance that has not bitten twice yet:

| idea | why not yet |
|---|---|
| `setup` command per project, run in a fresh worktree | the *one* gap that is a correctness trap (a done test that cannot run). It is "install", not a new concept, so it is the first thing to build when someone hits it. |
| allocated ports + a preview slot pool (`WATCHTOWER_INSTANCE=worktree:<branch>`) | removes one act (typing a URL); needs host-side slot units + one nginx block on a port range. Build it when a second worktree makes the typing annoying. |
| a per-project prompt / preview recipe | prose cannot be executed and already reaches the agent; a command field is the honest half. |
| a "change" unit above cards, merge/PR cards, preview builds per change | a real design (see the TypeSafe judgments in the session that produced this), and a bigger one than the board needs today. |

## Checking it

```bash
# the API (any instance; rows are per gateway)
curl -s http://127.0.0.1:5270/api/worktrees?project=13 | python3 -m json.tool

# what git thinks, on the machine that owns the repo
~/.local/bin/hc exec --cwd /home/you/apps/hc-watchtower-dev -- git worktree list
~/.local/bin/hc exec --on machine-a-hc --cwd ~/projects/my-app -- git worktree list

# the preview address, from the host that can reach it
curl -sI -m 3 https://watchtower-eval.example.com:8444 | head -1
```

When a worktree misbehaves the order is: does the machine answer (`exists`), is the
directory clean (`git status`), is the branch still checked out (`git worktree
list`), and only then the row (remove it — the row is a record, git is the truth).

## Known limits

- **Rows are per gateway** (like `prompt`). A worktree cut on stage does not appear
  in prod's panel, though the directory and branch are shared and a card can start
  in it from either. The panel still lists what git has, so it is visible — as
  read-only, "not created here". A shared table would be a store change.
- **No automatic cleanup.** A worktree lives until someone removes it; the archive
  sweep does not touch worktrees. Removal is a person's act (§ "Removing one").
- **`pgrep -af "[s]sh.*-R"` must stay empty** for anything here: a worktree is a
  directory, not a forward. If a preview instance is started by hand, it is that
  instance's business, not the worktree's.

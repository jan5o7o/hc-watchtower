# Public release checklist

Work top to bottom. Every phase ends in a state that is defensible **if you stop
there**, so an abandoned attempt leaves the repo better than it found it.

Rationale, measurements and the full review: [`open-source-release.md`](./open-source-release.md).
Nothing here is a spike; the estimates are the realistic ones.

**Today's repo state:** private · `main` · 334 commits · no tags · typecheck and
tests green · no CI · `LICENSE` all-rights-reserved.

---

## Phase 0 — Decisions — **made 2026-11-21**

- [x] **Licence: Apache-2.0.** The patent grant, and it matches herdr-core. The
      one choice here that is hard to reverse once the repo is public.
- [x] **Name: `hc-watchtower`.** The product name is what every env var, data dir,
      unit and package already says; renaming the *repo* costs nothing and
      renaming the *product* breaks deployments. Topics do the discovery work.
- [x] **Vehicle: the repository, for v0.1.** The Herdr plugin stays a documented
      option in [`PLUGIN.md`](../PLUGIN.md) with its own unresolved question (a
      plugin runs on one machine; this app's value is a fleet) — and its
      `min_herdr_version` is the Herdr **app's**, not `hc`'s.
- [x] **Scope sentence: in the README, above the fold.** Supported, not supported,
      and not yet — the answer to the first issue anybody opens.
- [x] **Lab notes: a private repo.** A private repository holds the one-tenant
      deploy tree, the six lab notes and the host runbooks.
- [ ] **Who maintains it, and are issues open on day one.** Still open, and the
      only decision left that a stranger will feel: an open tracker with nobody
      reading it is worse than a closed one with a Discussions tab.

## Phase 1 — Legal — **DONE 2026-11-21**

All four vendored assets are resolved with evidence, and the files exist.

- [x] **`LICENSE`** — Apache-2.0, unmodified upstream text; the only delta is the
      appendix's copyright line (`Copyright 2026 hc-watchtower contributors`).
- [x] **`NOTICE`** — Apache copyright line, the same attributions in plain text,
      and the full MIT permission notice.
- [x] **`license` field** in all four `package.json` files. `"private": true`
      stays, and the position is "we do not publish to npm".
- [x] **`ATTRIBUTIONS.md`** — the five verified blocks (icon, palettes,
      wallpapers, typefaces, vendored components) plus upstream copyright lines.
- [x] **Fonts** — `public/fonts/OFL.txt` is byte-identical to SIL's canonical
      text and is copied into `dist/client/fonts/` by the build, so it ships
      beside the woff2 files.
- [x] **Icon** — `game-icons.net`, **CC BY 3.0**, author **Delapouite**.
      *Decided: keep the tower, attribute it, change nothing else*
      ([`design/mark.md`](./design/mark.md)). A CC BY icon cannot be an exclusive
      mark — fine for a tool, a decision to revisit if this ever becomes a brand.
- [x] **Wallpapers** — from the MIT `basecamp/omarchy` repo, public-domain
      subjects, downscaled by us. Per-file hashes still not compared upstream;
      only matters if they ever become more than decoration.
- [x] **smoothui** — **MIT**, `github.com/educlopez/smoothui`. Notice carried in
      `NOTICE`/`ATTRIBUTIONS.md`.
- [x] **`apps/watchtower/vendor/smoothui-pending/` deleted** — a parked copy of
      someone else's code served nothing. `SOURCES.md` now records *why* those two
      components are not vendored instead of pointing at a directory that is gone.
- [x] **`README.md` § *What is deliberately not here*** — the two false bullets
      ("a LICENSE, but not an open one", "no public release decision") are one
      true bullet about publication, pointing at this checklist.

## Phase 2 — Repository hygiene — **DONE 2026-11-21**

Everything that made the tree one person's is out of it.

- [x] **No built-in fleet.** `DEFAULT_MACHINES` is gone. With no registry the
      gateway derives exactly one machine — this host, `os.hostname()`, `hc: null`,
      `store_id: null`, no target, **no stream path**. No personal hostnames and no
      users' home-directory paths are reachable from a default any more.
- [x] **An empty registry is a boot failure**, not a fallback: a one-line
      `console.error` naming the file and `exit 1`. A missing file derives this
      host and says so once. An existing-but-unparseable file is refused too.
- [x] **No reverse forward at all.** The stream extension and its `ssh -R`
      machinery are retired, so a fresh boot spawns no ssh forward and writes no
      socket into anyone's home directory.
- [x] **`.env.example`** — every name, grouped, commented, no values.
- [x] **Test fixtures keep real host names** — a user's home and machine names in
      `*.test.ts` stay. Say so in `CONTRIBUTING.md` so nobody "fixes" 40 files.
- [x] **Domains, addresses and identity are out of every shipping file** —
      `scripts/check-public-scrub.sh` (`bun run check:public`) fails on a
      deployment domain, a tailnet address, a personal username or a home
      directory, and reports the tolerated set separately (test fixtures, by
      decision). It also reports the files that must *move*, and that count is
      the "not ready to publish" signal: currently **159 lines in 23 files**,
      all lab notes, host runbooks and the one-tenant deploy tree.
      `docs/deployment.md` was written from scratch with placeholders.
- [x] **`deploy/` is templates now.** The one-tenant tree (stage, prod, session,
      retired, `rename-host.sh`, `network-repair.sh`, the store installer with a
      home path) moved to the private deploy repo. What ships is a template set:
      two systemd units with `<user>`/`<dir>` placeholders, an nginx vhost with the
      four load-bearing lines and the tailnet allow-list commented in, a store
      installer that reads `PREFIX`/`BUN` instead of hardcoding them, and
      `machines.example.json`.
- [x] **Host runbooks moved out:** `docs/tailnet-only.md` (who may reach the
      deployment), `docs/rename-sweep.md` (a one-off migration),
      `docs/refactor-monorepo.md` (the internal plan), `docs/worktree-session.md`
      (one host's evaluation instance — the generic case is §D of
      `deployment.md`).
- [x] **Dangling links repaired** — README's layout and "where to work" tables,
      the app READMEs, the store's `deploy/README.md`, and four source comments
      that pointed at the moved directories.
- [x] **Lab notes moved.** `AGENTS.md`, `HANDOFF.md`, `MACBOOK.md`, `Plan.md`,
      `UI-REVIEW.md` and `.impeccable/` are out of the tree and in the private
      notes repo. Ten source comments and two READMEs pointed at `AGENTS.md` as
      the design record; they now say what they mean without the dangling path,
      and the mark's comment carries the real licence (`CC BY 3.0`) instead of
      "unconfirmed".
      **Consequence for agents:** the operating manual that used to load
      automatically is private now. The public repo's rules live in
      `CONTRIBUTING.md` (Phase 5) and `docs/`; a session in this checkout no longer
      gets the fleet table or the measured footguns.
      **Backlog:** extract the reusable design writing into
      `docs/design/decisions.md` — the sections are good, they are just buried in
      208 KB of one operator's diary.
- [x] **`docs/worktree-session.md`** moved too — one host's evaluation instance.
      The generic case (a second gateway on one host, sharing the store) is §D of
      `docs/deployment.md`.
- [x] **`tools/`** — the personal defaults are gone (`--match` reads
      `watchtower.example.com`). `cdp-probe`, `shot`, `cdp-chrome` and `audit-ui`
      stay: they are the verification story, and the only way anybody has ever
      caught a layout regression here.
- [x] **History audit — done, and clean.** `git log -p --all` for key-shaped
      strings, private keys and `ghp_` tokens: **zero hits in 355 commits**. The
      45 "secret-shaped" matches are CSS class prefixes (`sk-position`,
      `sk-list-item`) and installer placeholders (`BASIC_AUTH_PASS=%s`).
      What it did find is a *tidiness* problem, not a security one: **82 commit
      messages name a host**, and the 355 commits were authored under four
      identities — two personal addresses, one service account, and a GitHub
      noreply. Hence Phase 7's fresh-repo rule: those are visible forever the
      moment the history is public, and a squashed first commit shows none.
- [ ] **Delete or redirect `jan5o7o/pi-herdr-watchtower`** — confirmed **public
      and empty**. Blocked on one interactive step, not on work:
      `gh auth refresh -h github.com -s delete_repo`, then `gh repo delete`. An
      attempt from here answered `403 … needs the "delete_repo" scope`.

> **Measured, not asserted.** `dev/fleet/scenarios/01-fresh-boot.sh` is the
> negative control: against the old `config.ts` it fails 5 of 10 checks and prints
> the boot's own output — three invented machines, four ssh invocations, and two
> live `-R` forwards into users' home directories.
> Against this tree it passes 10/10 with one machine and zero ssh spawns.

## Phase 3 — Security — **DONE 2026-11-21**

- [x] **The gateway refuses a reachable bind without credentials.** `isLoopbackHost`
      (`127.0.0.1`, `::1`, `localhost`, and their brackets) decides; anything else
      with auth off exits 1 with the one-line fix. The single named exception is
      `WATCHTOWER_ALLOW_INSECURE_BIND=1`, and it prints its own boot line — a
      bypass nobody can see is a bypass that becomes the deployment. The container
      fixture uses it, with the reason written next to it.
- [x] **The store is gated by where it binds.** Loopback: no credential, as before.
      Non-loopback: `WATCHTOWER_STORE_TOKEN` is required or the process exits, and
      every request must carry `Authorization: Bearer …` — checked **first**, in
      constant time, before a route is chosen or a body is read. `/health` is
      behind it too: an unauthenticated probe should not even learn the contract.
- [x] **The gateway sends it.** `server/store.ts` is now the one place the upstream
      is called — sixteen call sites across five files became `storeFetch(path)`,
      which reads the base per request and attaches the token when set.
- [x] **`SECURITY.md`** (reporting, scope, the one sentence about what the password
      grants) and **`docs/security.md`** (assets, actors, the boundary table, and
      what is deliberately not defended against — including that an agent is not
      sandboxed).
- [x] **`.env.example`** gained the bind section and the store token.
- [x] **Tests:** `isLoopbackHost` (six spellings that are loopback, six that are
      not, including `0.0.0.0`), and six store-gate tests — no token configured,
      missing credential, wrong token, a bare secret with no `Bearer`, `/health`
      gated, a write gated before its body is read, JSON on the 401.
- [x] **The fixture still proves a clean install** end to end: 22 checks.

## Phase 4 — Install and update — **partial, deliberately**

`./install.sh` and `./doctor.sh` are written, and the installer is **proved in a
container** (`dev/fleet/scenarios/03-install.sh`: dry run writes nothing, a real
run builds and writes a registry, a second run leaves the registry byte-identical,
and the gateway it tells you to run answers `/api/health`). What remains — the
per-machine extension installer and the `HC_TESTED`/`PI_TESTED` version gates — is
**v0.1 → v0.2** work, not a blocker: `compatibility.md` states that there is no
gate.

Stop here and a stranger can install it in ten minutes and upgrade it without
guessing.

- [x] **`install.sh`** at the repo root: `--dry-run`, `--no-systemd`,
      `--store-only`, `--gateway-only`, `--prefix`, `--data`, `--port`. It is
      idempotent, refuses to add a second store, never overwrites a registry, an
      env file or a database, generates the password only when there is no env
      file, and ends by running the doctor. Proved by
      `dev/fleet/scenarios/03-install.sh` (13 checks).
- [x] **`doctor.sh`** (`bun run doctor`) — nine checks in the order that names the
      fault, each ✗ carrying the command that fixes it: tools and versions → `hc`
      and its machine list → the registry → **the gateway's own ssh link per
      machine** → `python3` → `pi` in the login shell → bind/auth/data dir → store
      health and contract → the port → reverse-forward ownership.
      It keeps the three `pi` answers apart (*not installed* / **there but does not
      run** / running), because that distinction is the difference between a
      five-minute fix and a week of wrong guesses. It reads the registry and never
      opens a database, so it is safe against a live host.
      **It lied first, and that is the story worth keeping.** Its first version
      asked each machine with `<shell> -lc`, while the app asks `-lic` then `-ic`
      (`LOGIN_PATH_FN`): nvm and pyenv add their `bin` from an *interactive*
      profile, so the doctor reported two perfectly working machines as broken —
      `pi` present but "does not run", and `pi` "not installed" — while the
      gateway's own `/api/pi/audit` had both fine. The ladder is now the app's,
      with a comment saying so, and a script that duplicates a rule needs a line
      naming where the rule lives.
- [ ] **`HC_TESTED` / `PI_TESTED`** ranges in `server/config.ts`; probe at boot;
      warn outside the range, refuse below the floor; expose on `/api/health` and
      extend `/api/pi/audit` with `outdated`.
- [ ] **`pi_flag_unsupported`** — when a create fails with
      `unknown option|unrecognized|invalid option`, say so and name the tested
      range instead of leaving an empty chat.
- [ ] **Reconcile the two `contract.ts` copies** — identical types, different
      comments today. Either let the store `import type` from
      `@watchtower/contract`, or add a CI diff that ignores comments.
- [ ] **`uninstall.sh`** — stop/disable units, leave data, print the paths.
- [ ] **Know this trap before writing install docs:** `bun run build` fails in a
      default Docker container with `fetch failed … ECONNREFUSED 127.0.0.1:<port>`
      after `Prerendered 0 pages`. Docker writes `::1 localhost`, glibc prefers it,
      so TanStack Start's prerender binds `::1` while undici fetches `127.0.0.1`.
      Any host whose `localhost` resolves to IPv6 first hits the same wall — that
      is a build-robustness question, not a container quirk.
- [x] **Release build target** — `bun run release` / `scripts/release.sh`
      stages `dist.new`, `server.new` and `package.json.new`, then swaps them with
      `renameat2(RENAME_EXCHANGE)` (never `rm -rf dist` first). It carries the
      previous release's hashed chunks forward and prunes them on a timer;
      `bun run test:release` proves a watched index never disappears and an old
      chunk still answers 200.
- [ ] **`CHANGELOG.md`**, a real version in three `package.json` files, and the
      tag convention. `/api/health` currently hardcodes `0.1.0`.
- [ ] **Write the upgrade rules down:** both SQLite files migrate forward-only;
      back up both before any upgrade; `dist` is per-request so a UI-only release
      needs no restart.

---

## Phase 5 — Documentation — **DONE 2026-11-21**

Six pages, written against the code rather than from memory, every command
executed or quoted from a script that executes it:

| page | what it answers |
|---|---|
| `getting-started.md` | bare box to one chat session: four binaries, the store, the gateway, the doctor, the provider login |
| `configuration.md` | every variable with its real default and what breaks when it is wrong; the registry's five rules; the prompts table; what is deliberately not configurable |
| `operations.md` | start/stop, **backup and restore of the store DB**, upgrading both shapes, credential rotation, two instances on one host, what grows and what must not be deleted |
| `troubleshooting.md` | symptom → meaning → the command that confirms it → the fix, for the failures this code actually has |
| `architecture.md` | why two processes, truth vs cache, the contract's three copies, the session lifecycle |
| `compatibility.md` | tested versions, how each is reported, and **the honest gap: there is no hard version gate on `hc` or `pi`** |

Plus `deployment.md`, `machine-access.md`, `security.md` + `SECURITY.md`,
`CONTRIBUTING.md`, and the nine protocol docs that were already good.

Deliberate omissions, recorded by the writers: bun's installer URL is the only
command not in this repo (it is bun's own), no node install command (platform
dependent), and no invented monitoring, logrotate or `sqlite3` assumptions.

## Phase 6 — CI — **DONE 2026-11-21**

- [x] **`.github/workflows/ci.yml`** — job `gates`: `bun install --frozen-lockfile`
      → `typecheck` → `test` → `check:hc` → `check:public` → `build`, on Bun
      **1.4.5** and Node **22**, Ubuntu. ~40 s. Uploads `dist` as an artifact.
- [x] **Calls the explicit suite list, never `bun test`** — discovery truncates on
      the three `*.check.ts` harnesses.
- [x] **The container fixture is `workflow_dispatch` only** (job `fleet`): it
      proves a clean install but builds three images, so it is not on every push.
- [x] **Both branches protected** and `gates` required: `main` (strict) and `dev`.
      PRs required, `enforce_admins` on, force-push and deletion off. Verified by
      attempting a direct push to `dev`: `GH006: Protected branch update failed`.
- [x] **The branch model is written down** in `CONTRIBUTING.md`:
      `feat/* → dev → main`, `dev` is what a staging deployment builds, `main` is
      what a release is tagged from.

**CI earned its keep on the first run.** `tests/dirCache.test.ts` replaced
`globalThis.fetch` at module scope and never restored it; `bun test` loads every
file into one process, so `boardLive.test.ts` (real HTTP against a spawned store)
got the stub and died with `res.text is not a function`. It passed locally —
different directory order. Fixed, and the rule is in `CONTRIBUTING.md`.

- [ ] **Deliberately not required for v0.1** (both below): the gate is green without
      them, and each is a half-day of its own.
- [ ] **Smoke test** (still open): boot the gateway against a scratch store and a
      stub `hc`, assert `/api/health`, `/api/machines/live`, `/api/projects`. The
      fixture covers the container path; this one is the cheap unit-level version.
- [ ] **Contract diff** job — the two `contract.ts` copies have already drifted in
      comments. Compare ignoring comment lines, or let the store `import type` from
      the package.

## Phase 7 — Publish (~0.5 day)

Promote first, so the public repo starts at a commit CI has just checked.

- [ ] `dev` → `main` by PR (`9e7fc31` or later), so `main` is the release branch
      and `dev` the integration one. `main` is currently four merges behind.
- [ ] **Rename this repo** to `hc-watchtower-archive` (keeps the 355-commit
      history for bisect and archaeology, and frees the name):
      `gh repo rename hc-watchtower-archive`.
- [ ] **Create the public repo** `jan5o7o/hc-watchtower`, and push **one** commit
      from this tree — no history. Three reasons, all in
      [`open-source-release.md` §B5](./open-source-release.md): 82 messages name a
      host, four identities commit, and nothing migrates (no issues, PRs, forks,
      releases, wiki).
- [ ] **Re-point the checkouts** after the rename. This is the sharp edge: three
      clones share `origin = …/hc-watchtower.git`, so the new repo owns that URL
      and the old clones would fetch a history with no ancestors. `-dev` and
      `-stage` get the new remote and a verification (`git ls-remote`, head hash);
      prod is a tarball and is unaffected.
- [ ] **Tag `v0.1.0`** on the public repo with release notes that restate the
      README's status block, and attach the release tarball
      (`server/ dist/ package.json`) — it is the only artefact prod has, and the
      private repo's `STATE.md` names the version.
- [ ] **Topics**: `herdr-core`, `pi-coding-agent`, `coding-agents`,
      `agent-fleet`, `self-hosted`, `dashboard`, `bun`, `tanstack-start`.
- [ ] **A screenshot** in the README. There is still no image in the repo that is
      not a theme asset.
- [ ] **If also a Herdr plugin**: `plugin/herdr-plugin.toml` with the four
      required fields (`id`, `name`, `version`, `min_herdr_version` — the Herdr
      **app's** version, not `hc`'s), tag the repo `herdr-plugin`, verify
      `herdr plugin link ./plugin` reports no warnings, and wait for the 30-minute
      index refresh. Separately: the plugin runs on one machine and this app's
      value is a fleet, so the federation question in `PLUGIN.md` still stands.

## Phase 8 — After publication (first week)

- [ ] **Install on a genuinely clean machine.** Not this one. This is the only
      test that proves the checklist.
- [ ] Run `doctor.sh` on that machine and fix whatever it cannot name.
- [ ] Watch the first issues; every one becomes a `doctor` check or a
      troubleshooting row.
- [ ] `v0.1.0` once that week is quiet.

---

## Not in v0.1 — say so, in the README

Windows · multiple users or roles · multi-tenancy · a hosted service · a sandbox
· a scheduler or quotas · credential management for the machines · a Docker image
· npm packages · an upgrade path from this deployment's data.

---

## The two things that must not be skipped

1. **Phase 1 and Phase 2.** Publishing an all-rights-reserved repo whose seed
   fleet points at someone else's home directory is the kind of first impression
   that cannot be undone.
2. **Phase 4's `doctor.sh`.** Everything else in this list is paperwork; that
   script is the difference between a project people can use and a project that
   needs you in the loop.

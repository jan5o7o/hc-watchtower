# Open-source release review

**Status on 2026-11-21: ten of the eleven blockers are closed and the library is
written. What is left is the publish itself — and it is tracked in exactly one
place, [`public-release-checklist.md`](./public-release-checklist.md).**

This document is the **review and the decision record**, written on 2026-11-18
against `main` at `4ff9f1a` (334 commits, no tags). It is a snapshot: the facts
were measured on that day and the recommendations were made then. Each blocker
below now carries what happened to it, because a review that quietly goes stale is
worse than no review — but the *live* list is the checklist, not this file.

Two later changes are not reflected in the entries below: the lens became the store
(`apps/watchtower-lens/` → `packages/store/`, `WATCHTOWER_LENS_*` →
`WATCHTOWER_STORE_*`), and the board moved into the gateway's process by default.
Both changed names and process shape, not the findings.

| | blocker | outcome |
|---|---|---|
| B1 | `LICENSE` was proprietary | **closed** — Apache-2.0, `NOTICE`, `ATTRIBUTIONS.md`, OFL text |
| B2 | a built-in fleet shipped in `config.ts` | **closed** — derived host, empty registry fatal, no undeclared forward; proved by `dev/fleet` |
| B3 | every installer and unit was one tenant | **closed** — the one-tenant tree moved to a private repo; `deploy/` is templates |
| B4 | the repository held a private diary | **closed** — lab notes and host runbooks moved out |
| B5 | history was never audited | **closed** — audited: **zero secrets ever committed**; identity question answered by publishing from a fresh repo |
| B6 | the lens had no authentication | **closed** — loopback enforced, `WATCHTOWER_LENS_TOKEN` for anything else |
| B7 | auth off was only a warning | **closed** — the boot refuses a reachable bind without credentials |
| B8 | release identity undecided | **partly** — name kept (`hc-watchtower`), version untouched, no tag yet |
| B9 | no CI | **closed** — `gates` on every PR, required on both branches |
| B10 | brand strings in product code | **closed** — `STT_REFERER` is configuration; `check:public` enforces the rest |
| B11 | no stated support surface | **closed** — `compatibility.md`, and the README says it above the fold |

Companion documents: [`machine-access.md`](./machine-access.md) (the ssh
requirement, which is the single biggest first-run failure),
[`worktrees.md`](./worktrees.md), [`live-terminal.md`](./live-terminal.md),
[`session-identity.md`](./session-identity.md), [`themes.md`](./themes.md),
[`speech-to-text.md`](./speech-to-text.md).

---

## 0. The verdict in six lines

1. **The software is in good shape.** Typecheck green, 644 gateway tests and 153
   lens tests green *on that day* (the counts are 718 + 163 now), zero runtime npm
   dependencies in the gateway, zero in the lens, ~61k lines of TypeScript with no
   `TODO`/`FIXME` in source.
2. **The repository is not.** It is a one-tenant deployment repo: `LICENSE` is
   "all rights reserved", the built-in weather is one person's fleet, and every
   installer hardcodes the operator's home directory and domain.
3. **The dependency risk is real but manageable.** `hc` and `pi` both move
   independently of us and both have already broken us once (hc 0.1.14 → 0.1.17
   changed `status` from an object to a string; pi's footer changed in 1.2). What
   is missing is not care, it is a *version gate* — a machine-readable statement
   of what we were tested against.
4. **The honest scope of a public release** is: "a dashboard for a fleet of `hc`
   machines running `pi`, for one operator, on Linux or macOS, where you already
   have ssh keys to those machines." Everything outside that is unsupported.
5. **The one thing that will make people bounce** is that a session can exist and
   show an empty transcript, because the gateway's own ssh path is missing. That
   must be a *checked prerequisite with a specific error*, not a doc paragraph.
6. **Estimated effort to a defensible v0.1**: ~5 focused days of the owner's
   time (the breakdown is in §11), assuming no surprises in the license audit.

---

## 1. What would actually be released

| artifact | path | what it is | runtime deps |
|---|---|---|---|
| the gateway + SPA | `apps/watchtower/` | one Bun process: API, auth, static, websocket, session lifecycle, ~2.5k-line `server/main.ts` + React 19 SPA | **none** (`package.json` deps are all frontend, bundled at build) |
| the lens | `apps/watchtower-lens/` | a second Bun process on `:5281`: projects, spaces, cards, runs, its own SQLite | **none** (`bun:sqlite`, `Bun.serve`) |
| the contract | `packages/contract/` | types only, version 4, `import type` | none |
| the deploy tree | `deploy/` | systemd units, nginx vhosts, installers — **currently one tenant's** | — |

Size: 371 tracked files, 6.0 MB, of which 1.8 MB is the vendored Omarchy
wallpapers and 208 KB is `AGENTS.md`.

**A public release must name which of these it supports.** Publishing "the
watchtower" while shipping four installable things and no statement of what a
`v0.x` means is how a project gets issues nobody signed up for.

### 1.1 Prior art — there are four fragments of a plan, and no plan

Re-checked 2026-11-18. This is everything in the repo that already speaks about
publishing, so nobody writes it twice and nothing is silently contradicted.

| where | what it says | status |
|---|---|---|
| `README.md` § *What is deliberately not here* | *"A LICENSE, but not an open one… **No public release decision.** There is no published package, no versioning policy and no stability promise."* | **accurate today — and the sentence to delete in Phase 1** |
| `PLUGIN.md` (155 lines) | a real research + 6-step plan for publishing **as a Herdr plugin**: `herdr-plugin.toml`, the `herdr-plugin` marketplace topic, the unresolved federation question, and a `doctor` step | "not built"; quoted from herdr **v0.9.3** |
| `HANDOFF.md` open item 1 · `MACBOOK.md` §7.8 | "Publishing" reduced to two facts: the repo is `hc-watchtower`, and `apps/watchtower/public/watchtower.svg` (SVG Repo id **323619**) has an **unconfirmed licence** | open, never verified |
| `docs/refactor-monorepo.md` §W9 | GitHub identity is settled (`jan5o7o/hc-watchtower`, old names redirect); one leftover — a **public, empty** stub repo `jan5o7o/pi-herdr-watchtower` that should be *deleted*, blocked on `gh auth refresh -s delete_repo` | open |

So the answer is **no**: there was a *publishing* TODO of two and a half items,
split across three lab notes — not a licence, install, documentation or update
plan. Three things this document changes about that prior art:

- **The favicon is a real blocker, and it was already known.**
  `WatchtowerMark.tsx:26` records that the SVG Repo licence page "would not load
  here". Unlike the other assets it is not a file swap: `WatchtowerMark.test.ts`
  pins the inlined `d` to `public/watchtower.svg` **byte-identically**, and the
  wordmark's light is a `clip-path` measured against that glyph (15 px word, 2 px
  of geometry — `AGENTS.md`, "The wordmark's light"). Cheapest resolution is to
  confirm the licence; the alternative is a new mark plus a re-measured light.
- **`PLUGIN.md` is a second release *vehicle*, not a plan for this one.** A plugin
  is installed *into Herdr* (`herdr plugin install owner/repo[/subdir]`) and its
  `min_herdr_version` is the **Herdr app's** version — not `hc`'s. This app's
  fleet layer is `herdr-core`. Publishing a plugin and publishing the repo are
  two decisions, and the plugin one still has its own unresolved question: a
  plugin runs **on one machine**, while this app's whole value is several.
- **`README.md` will start lying the moment this document is committed**, because
  it states there is no public-release decision. That is a Phase-1 checkbox.

Also: `PLUGIN.md` step 4 ("Add the `doctor`") and §7.1's `doctor.sh` are the same
artifact. Build it once, call it from both.

---

## 2. Blockers — must be fixed before the repo is public

Nothing here is architectural. All of it is hygiene, and all of it is in files a
stranger reads first.

### B1. ~~`LICENSE` says the opposite of open source~~ — **fixed 2026-11-21** (Apache-2.0)

`LICENSE` is "Copyright (c) 2026 hc-watchtower contributors. All rights
reserved… nothing here is an offer of a licence."

- [ ] **Pick a licence.** Recommendation: **Apache-2.0**, because (a) `herdr-core`
      is Apache-2.0 and a matching licence removes one question, (b) the patent
      grant matters in a project whose whole job is executing other people's
      agents, (c) it is the norm for infrastructure. MIT is the alternative and is
      simpler; either is defensible. AGPL-3.0 is a deliberate non-choice here —
      it would kill the "run it inside a company" use case that this app is
      actually good at.
- [ ] **Ship a `NOTICE`** if Apache-2.0 (required) listing vendored third-party
      material (§3).
- [ ] Decide whether the lens, the contract and the extension are under the same
      licence. Simplest: one licence, stated once at the root.
- [ ] Add the licence to `package.json` (`"license": "Apache-2.0"`) in all three
      packages, and drop `"private": true` where it is only there to stop an
      accidental publish — or keep it and say npm publishing is not supported.

### B2. ~~The built-in fleet is one person's fleet — and it is *dangerous*~~ — **fixed 2026-11-21**

**Fixed, and proved.** `DEFAULT_MACHINES` is gone; with no registry the gateway
derives exactly one machine (this host); an empty or unparseable registry is a boot
failure. The reverse-forward machinery went with the stream extension, so there is
no longer a path this process could write into somebody else's home directory.
`dev/fleet/scenarios/01-fresh-boot.sh` is the regression test: it fails 5/10
against the old config (three invented machines, four ssh spawns, two live `-R`
forwards into two users' home directories) and passes 10/10 here.

`apps/watchtower/server/config.ts` used to hold `DEFAULT_MACHINES`: `local`
(named after the operator's host), two more machines, complete with
two `stream_remote_path` values pointing into users' home directories.
`seedMachines()` (`db.ts`) wrote those rows into every fresh cache.

A stranger's first boot therefore showed three machines they did not have, and —
because `ForwardSupervisor` published a reverse ssh forward for any machine with a
`stream_remote_path` — it tried to create a socket at **someone else's home
directory path** on hosts that refused. The ugly failure mode was not the
refusal; it was on a fleet where that path *did* resolve.

- [ ] Replace `DEFAULT_MACHINES` with a single derived entry: the host the
      gateway is on, named from `os.hostname()`, `hc: null`, `lens_id: null`,
      with no ssh target and no stream path. Everything else must come from
      `machines.json` or from `hc machine ls` at boot.
- [ ] Prefer **discovery** over a seed at all: `hc machine ls` already answers
      "which machines exist", and the machines page already registers a
      core-only machine from its card. A fresh install with a core and no
      registry should list the core's machines as `register me`, not invent three.
- [ ] Delete the "empty `machines.json` falls back to the seed" behaviour, or make
      it fail loudly. Today an empty file is *ignored* (`loadMachineOverride`,
      `config.ts:245`), which is how the seed keeps coming back.
### B3. ~~Every installer and unit is one tenant~~ — **closed 2026-11-21** (the tree moved out; `deploy/` is templates)

| file | line | what |
|---|---|---|
| `deploy/lens/install.sh` | 28 | `LENS_DIR=/home/you/apps/hc-watchtower-lens` |
| `deploy/lens/watchtower-lens.service` | 18 | `User=earl`, paths under `/home/you` |
| `deploy/hc-watchtower-stage/install.sh` | 22, 24, 32 | checkout path, `REPO=https://github.com/jan5o7o/…`, `BUN=/home/you/.bun/bin/bun` |
| `deploy/hc-watchtower-prod/install.sh` | 26–35 | release dir, build source, data dir, bun, the deployment's `HOST` |
| `deploy/hc-watchtower-prod/hc-watchtower.service` | 14 | `User=earl` |
| `deploy/hc-watchtower-session/*` | — | a worktree-evaluation instance; **not for public consumption** |

- [ ] Rewrite the installers with `${USER}`/`${HOME}`/`${HOST}`/`${DOMAIN}`/
      `${PORT}`/`${BUN}`/`${HC_BIN}` and a `--prefix`, or (better) replace them
      with one generic installer (§7). Keep the one-tenant scripts as
      `deploy/one-tenant/` or delete them.
- [ ] Keep `deploy/hc-watchtower-session/` and `deploy/retired/` **out of the
      public tree**. They document a specific host's history and mean nothing
      to a reader.
- [ ] `deploy/rename-host.sh` and `deploy/fleet/network-repair.sh` are likewise
      host-specific (§4).

### B4. ~~The repository contains a private diary~~ — **closed 2026-11-21** (notes and runbooks moved to a private repo)

| file | why it must not ship as-is |
|---|---|
| `AGENTS.md` (208 KB) | internal handoff notes: fleet table, hostnames, tailnet addressing, a "standing instruction" about deploying without asking, incident postmortems naming hosts |
| `HANDOFF.md`, `MACBOOK.md`, `Plan.md`, `UI-REVIEW.md` | session notes for this project's own continuation |
| `.impeccable/critique/…` | assistant tooling scaffolding |
| `docs/rename-sweep.md` | a one-off host migration; names a private GitHub repo and `/etc` paths |
| `docs/refactor-monorepo.md` | the plan that produced this layout; names branches and a private stub repo |
| `docs/tailnet-only.md` | **a specific host's** nginx/dnsmasq/cert setup, with the tailnet IP |

- [ ] Decide the split: **`docs/` is the product** (architecture, operations,
      the protocol docs), **everything else is lab notes**. Move lab notes to a
      separate repo or a `notes/` directory excluded from the public mirror.
- [ ] `AGENTS.md` is the interesting one. It contains the only written record of
      *why* half the app behaves as it does, and several sections ("A move is a
      gesture", "What a run cost", "A card that has just been listed says so
      once") are genuinely good design writing. Recommendation: **extract** those
      into `docs/design/decisions.md` and publish that; keep the operational
      footguns in a private `NOTES.md`.
- [ ] `docs/tailnet-only.md` and `docs/rename-sweep.md` become *examples*
      (`docs/examples/`) with the host-specific values replaced, or are dropped.

### B5. ~~Prove the history is clean, not just the working tree~~ — **closed 2026-11-21** (zero secrets; identity handled by publishing fresh)

The working tree is clean — the only `sk-or-…` string is a test fixture
(`stt.test.ts:27`), no `.env` is tracked, and `auth-secret` is generated into the
data dir at boot. The *history* has never been audited.

- [ ] `git log -p --all | grep -nE 'sk-[A-Za-z0-9]{20,}|BEGIN (RSA|OPENSSH) PRIVATE|BASIC_AUTH_PASS=.+'`
- [ ] Check for personal email addresses in `git log --format='%ae'` and decide
      whether they are acceptable (they are public the moment the repo is).
- [ ] If anything is found: rotate the credential first, then decide between
      rewriting history and starting the public repo from a squashed initial
      commit. **A fresh repo is the cheaper option** for a project with no
      external contributors yet.
- [ ] Add `.env.example` — there is none today, and the README's configuration
      table is the only list of variables in existence.

### B6. ~~The lens has no authentication~~ — **closed 2026-11-21** (loopback enforced, token for the split case)

`apps/watchtower-lens/src/main.ts` binds `127.0.0.1:5281` and the design records
it as "a tailnet boundary, not a security model" (`DESIGN.md`, open question 5).
That is a defensible choice *if it is enforced*. Today it is a default.

Anyone who can reach `:5281` can create, move, archive and delete every card, and
each card's `sessionId` is a lever on a live agent.

- [ ] Make loopback **enforced**: refuse to bind a non-loopback `WATCHTOWER_LENS_HOST`
      unless `WATCHTOWER_LENS_TOKEN` is set, and refuse a non-loopback
      `WATCHTOWER_LENS_URL` in the gateway unless that token is configured.
- [ ] Or add a shared-secret header (`Authorization: Bearer`) between gateway and
      lens — small, and it makes the split-host topology safe.
- [ ] Document the threat model (`docs/security.md`, §5.7).

### B7. ~~Auth is off by default, and binding is the only guard~~ — **closed 2026-11-21** (the boot refuses)

`AUTH_ENABLED` is false when `BASIC_AUTH_USER`/`BASIC_AUTH_PASS` are unset, with a
loud boot warning (`config.ts:96`). The default `HOST` is `127.0.0.1`, so a
default boot is safe. But nothing *stops* `HOST=0.0.0.0` with auth off.

- [ ] Refuse to start when `HOST` is not loopback and auth is off. A warning is
      not a control; this app starts terminals that run arbitrary code.
- [ ] Keep the dev-on-loopback convenience — the check is on `HOST`, not on auth.

### B8. Release identity — **partly closed 2026-11-21** (name kept; no tag yet)

- [ ] Name and scope: `github.com/jan5o7o/hc-watchtower` (current), or an org. The
      installers assume `REPO=…` (B3), so this is one line, but decide before the
      first tag.
- [ ] **Trademark note (opinion, not legal advice):** "Watchtower" is heavily
      associated with two large organisations (DC Comics / the Watch Tower Bible
      and Tract Society). A small open-source tool is unlikely to be challenged,
      but if there is ever an intent to build a product on it, the name is the
      cheapest thing to change *now* and the most expensive to change later.
      Alternatives that describe the app: `hc-fleet`, `hc-deck`, `fleetwatch`.
- [ ] npm names: `watchtower` and `hc-watchtower` are already taken/ambiguous.
      Since nothing is published today (all three packages are `private: true`),
      the decision is "we do not publish to npm", stated once.
- [ ] Set a real version. `0.1.0` in three package.json files, no tags, and
      `server/main.ts:2193` reports `version: '0.1.0'` from `/api/health`. Nothing
      increments it.
- [ ] **Delete the leftover public stub repo** `jan5o7o/pi-herdr-watchtower`
      (public and empty since 2026-10-13). It is the old name, it will attract the
      wrong visitors, and `gh repo delete` needs
      `gh auth refresh -h github.com -s delete_repo` once. Decide: delete, or make
      it a redirect README that points at the real repo.
- [ ] Add a `CHANGELOG.md` and a tag-per-release convention.

### B9. ~~No CI~~ — **closed 2026-11-21** (`gates`, required on `main` and `dev`)

There is no `.github/`. The gate exists and passes — it just runs only on one
person's phone and one server.

- [ ] GitHub Actions: `bun install` → `typecheck` → `test` → `check:hc` → `build`,
      on Linux (the Mac job too, if `MACBOOK.md` is to stay true).
- [ ] **The trap this must encode:** `bun test` discovery silently *truncates* on
      the three `*.check.ts` harnesses (`AGENTS.md`, "Why three suites are
      `*.check.ts`" — measured: one file ran, nine were skipped, and the gate was
      green). CI must call the same explicit list `package.json` does, not
      `bun test`.
- [ ] Node on CI must be ≥ 22.19 (pi's floor) and bun ≥ 1.4 (`bunfig.toml` linker).
- [ ] Cache `~/.bun/install/cache`; the build is ~300 ms, so a cold run is
      dominated by `bun install`.

### B10. ~~The brand-specific bits inside the product~~ — **closed 2026-11-21** (`STT_REFERER`; `check:public`)

Small, but each is a file a reader opens.

- `server/stt.ts` sent a hardcoded `http-referer` (this deployment's URL) to
  OpenRouter. Make it `STT_REFERER`, defaulting to unset.
- `tools/cdp-chrome.mjs` documented a `--match` for a retired host.
- `MACBOOK.md` and `AGENTS.md` reference `~/ideas/projects/2026-10-12-herdr-fleet-app.md`
  (a file that does not exist in the repo).
- Test fixtures used the operator's home and machine names. **Leave
  these** — they are fixtures, they are harmless, and renaming them would touch
  40 files for no benefit. Say so in `CONTRIBUTING.md` so nobody "fixes" them.

### B11. ~~Support surface is undefined~~ — **closed 2026-11-21** (`compatibility.md`)

A public repo means issues. Today nothing states what "works" means.

- [ ] A **compatibility matrix** (`docs/compatibility.md`): hc version range tested,
      pi version range tested, OS, Node, Bun, contract version. See §6.
- [ ] A statement that the app supports **one operator and one password**; there
      are no accounts, no tenancy, no audit log.
- [ ] A statement that a card's run started by *another* gateway instance is
      visible but cannot be handed off (`AGENTS.md`, "A run started by another
      instance still shows its state, but is not moved").

---

## 3. Licence and asset audit (do this with B1)

Everything vendored must be redistributable, and each needs a line in `NOTICE`.

| asset | where | upstream terms | action |
|---|---|---|---|
| smoothui components | `apps/watchtower/src/components/ui/*` (19 files) | **MIT** — `smoothui.dev` is `github.com/educlopez/smoothui` (verified 2026-11-21) | fine. MIT requires the notice to travel with copies, so keep the copyright line in `NOTICE`/`THIRD-PARTY.md`. |
| **the mark / favicon** | `public/watchtower.svg` (SVG Repo id 323619) + `public/favicon.svg` (derived) + the inlined `d` in `components/WatchtowerMark.tsx` | **unconfirmed** — `WatchtowerMark.tsx:26` says the licence page would not load | **Confirm, or replace.** Already flagged in `HANDOFF.md` #1 and `MACBOOK.md` §7.8. Replacing is a code change: `WatchtowerMark.test.ts` pins the glyph byte-identically to the asset, and the wordmark's light is measured against its geometry. |
| Radix / vaul | `ui/smoothui-drawer.tsx`, `animated-tabs.tsx` | MIT | fine; they are dependencies, not copies |
| xterm | `@xterm/xterm`, `@xterm/addon-fit` | MIT | fine |
| Omarchy palettes | `src/lib/omarchy.ts` | Omarchy (MIT) per `docs/themes.md` | keep attribution |
| Omarchy wallpapers | `public/omarchy/*.jpg` (23 files, 1.8 MB) | **unevidenced** — they are photographs/artwork of unknown provenance | **This is the most likely licence problem in the repo.** Either attribute each, drop them, or replace with generated gradients. |
| Base24 palettes | `src/lib/themes.ts` | `tinted-theming/schemes` (MIT) + this project's own theme engine | attribute |
| fonts | `public/fonts/*.woff2` (8 files) | OFL-1.1 | **Ship the OFL text** next to them or in `NOTICE`. OFL requires the licence accompany the font. |
| JetBrains Mono | `public/fonts/jetbrains-mono-latin.woff2` | OFL-1.1 | same |
| ~~`vendor/smoothui-pending/*`~~ | deleted 2026-11-21 | smoothui (MIT) | done — a parked copy of someone else's code served nothing |
| `AGENTS.md` prose | — | ours | fine once scrubbed |

- [ ] Record, for **each** vendored file, `SPDX` id + source URL + retrieval date.
      `SOURCES.md` already has the shape; extend the table.
- [ ] Add `NOTICE` (Apache-2.0) and `THIRD-PARTY.md`.

---

## 4. Prerequisites the user must have (the real list)

Measured on this host: `hc 0.1.21`, `pi 1.5.2`.

### 4.1 Required

| thing | version | why | who installs it |
|---|---|---|---|
| **Bun** | ≥ 1.4 (`bunfig.toml` pins `linker = "hoisted"`) | runs both processes; `bun:sqlite` is the gateway cache and the lens's truth | user |
| **Node.js** | ≥ 22.19 | build only (`tsc`, `vite`), **and** `pi`'s own floor on every machine a session can start on | user |
| **herdr-core (`hc`)** | tested up to 0.1.21; code comments cite 0.1.14 and 0.1.17 behaviour | the entire fleet layer: machines, terminals, attach, exec, events | user, from [releases.herdr.dev](https://herdr.dev/core/) or its own package; `hc update` |
| **pi** (`@earendil-works/pi-coding-agent`) | 1.5.x verified | the agents | user, `npm i -g --ignore-scripts @earendil-works/pi-coding-agent` or [pi.dev/install.sh](https://pi.dev) |
| **ssh** client + a key authorised on every machine | — | the gateway's **own** path to a machine for files, transcripts, folder picker, model list — separate from hc's link. Without it: a live terminal and an empty chat | user |
| **python3** on every remote machine | 3.x | the gateway's file/dir/path reads need it (`docs/machine-access.md`) | user |
| **git** | — | worktrees, `git log` for the custodian, repo reads | user |
| **`~/.pi/agent/settings.json` readable per machine** | — | the custodian resolves the default provider from it, and models are listed from it | falls out of pi being configured |

### 4.2 Optional, but the app degrades visibly without them

| thing | lost if absent |
|---|---|
| `pi-agents` extension per machine (~19 s of pi load, enables `agent_spawn`) | a card that asks for sub-agents does nothing on that machine; `/api/pi/audit` says `absent` |
| a model provider login on each machine | pi sits at a login prompt; the transcript stays empty |
| `OPENROUTER_API_KEY` | dictation disappears (`/api/stt` answers `stt_disabled`) |
| systemd | the installer story; you can run both processes by hand |
| nginx + TLS | the login form's `Secure` cookie; the app itself speaks plain HTTP |

### 4.3 Things the user must understand before the first boot

- **The lens is a second process and it owns the truth.** Without it the gateway
  starts and every project route answers `502 lens_unreachable`.
- **`hc machine add` is step one, the ssh key is step two.** Neither implies the
  other; `hc machine add` may have been authenticated with a typed password, and
  the gateway cannot type.
- **A machine needs a `lens_id`** — this gateway's name for it in the lens — or
  no project can be placed on it.
- **An empty `machines.json` is ignored, not obeyed** (B2). Do not ship that.

---

## 5. Documentation that must exist

The current README is a *deployment diary for one host*: two named instances, a
tailnet, three retired units. That is the single biggest readability problem.

### 5.1 Rewrite

| doc | what it is | notes |
|---|---|---|
| `README.md` | what it is, one diagram, 5-minute quick start, screenshot, link table | Lead with a picture. The current first paragraph is a licence disclaimer about which tools are supported. |
| `docs/getting-started.md` | one host, one machine, from zero to a chat session | The 10-minute path; everything else hangs off it |
| `docs/deployment.md` | **written** — requirements, the three links per machine, four exposure topologies, ssh and TLS done properly | This is the doc a stranger needs before they expose anything |
| `docs/configuration.md` | every env var, every default, what happens if it is wrong | Lift the README table, add the *failure* column |
| `docs/machines.md` | `hc machine add` → ssh key → `Host` block → `lens_id` → verify | This is the highest-value doc in the project; today it is `machine-access.md` (good, but written for the author) |
| `docs/architecture.md` | two processes, the contract, why the lens exists, where truth lives | `refactor-monorepo.md` has the material; the public version has no history in it |
| `docs/operations.md` | start/stop, logs, **backup (two SQLite files)**, restore, upgrade, rotate the password | None of this exists publicly |
| `docs/security.md` | threat model (§9) | Must be explicit about what a gateway password grants |
| `docs/compatibility.md` | hc/pi/Bun/Node/contract ranges + how each is verified | Ties to §6 |
| `docs/troubleshooting.md` | symptom → cause table | `AGENTS.md` has 20 of these; they are the docs' best material |

### 5.2 Add

- [ ] `CONTRIBUTING.md` — dev loop, the Termux footguns (only if the phone stays a
      supported dev host), the `*.check.ts` rule, the "fixtures keep real host
      names" note, the `typeScale`/UI-house-style rules, and: *no dependency with a
      runtime install step*.
- [ ] `SECURITY.md` — how to report, what is in scope (this is remote code
      execution as a feature), an explicit "a compromised gateway is a compromised
      fleet".
- [ ] `CODE_OF_CONDUCT.md` — Contributor Covenant, if there is any intent to take
      contributions.
- [ ] `CHANGELOG.md` — keep-a-changelog, starting at v0.1.
- [ ] `docs/examples/` — the tailnet-only nginx vhost, the systemd units, the
      `machines.json` shape, with every host value replaced.
- [ ] Issue templates: bug (with `GET /api/health` + `hc --version` + `pi --version`
      required), feature, question.

### 5.3 Keep, as-is (they are genuinely good and were written for a stranger)

`docs/live-terminal.md`, `docs/session-identity.md`, `docs/worktrees.md`,
`docs/worktree-session.md`, `docs/agent-proposals.md`, `docs/speech-to-text.md`,
`docs/machine-access.md`, `docs/themes.md`. Four of these encode protocol details
that took real incidents to learn; they are the project's best argument for being
taken seriously.

---

## 6. Dependency and update strategy (the part with teeth)

Three things move without asking: `hc`, `pi`, and our own per-machine extension.
A fourth moves with us: the gateway↔lens contract.

### 6.1 The rule to adopt

> **Nothing in this repo may depend on an undocumented behaviour of `hc` or `pi`
> without (a) a recorded version range, (b) one reader function that encapsulates
> the assumption, and (c) a fixture test of the wire shape.**

The project already does (b) and (c) well — `statusOf`/`statusReport`
(`fleet/hc.ts`) exist *precisely because* 0.1.14 → 0.1.17 turned `status` from an
object into a string and the fleet's pills went blank while every type still
checked. What is missing is (a).

### 6.2 `hc` (herdr-core) — Apache-2.0, public, self-updating

- Install: `curl -fsSL https://releases.herdr.dev/core/install.sh | sh`; Windows
  via `winget`; package managers for distros/Homebrew. `hc update` for its own
  installs — **[managed installs must be updated by their package manager](https://herdr.dev/core/)**.
- Versioning reality: it is `0.1.x`, and a *minor* changed a documented field's
  type. Treat every bump as potentially breaking.
- [ ] **Add a boot probe**: `hc --version` → parse → compare against
      `HC_TESTED = { min: '0.1.17', max: '0.1.21' }`. Out of range = a loud
      warning naming the range, a `health.hc.versionWarning` field, and a row on
      `/gateway`. **Do not refuse to boot** — a *newer* hc is usually fine, and
      refusing turns a warning into an outage. Refuse only below `min`.
- [ ] Serve the version on `/api/health` (currently health carries gateway, cache
      and pi-on-this-host; hc's own version is absent).
- [ ] The adapter seams already exist: `runHc`, `statusOf`, `statusReport`,
      `attachParams`. Every new `hc` call must go through `fleet/hc.ts` — not a
      bare `spawn('hc', …)` in a route. Add that to `CONTRIBUTING.md`.
- [ ] Subscribe to herdr-core's own release notes; `hc --skill` is the manual for
      the *installed* binary, so a re-read is a two-second compat check.
- [ ] **Do not vendor `hc`.** Prerequisite, not dependency. Say this in the
      README's prerequisites table.

### 6.3 `pi` — npm / pi.dev installer, per-machine

- Install: `npm i -g --ignore-scripts @earendil-works/pi-coding-agent` (Node ≥
  22.19), or `curl -fsSL https://pi.dev/install.sh | sh`, or brew/mise/bun.
  `pi update` for its own installs.
- The flags this gateway depends on are a small, mostly stable set:
  `--session-id`, `--session <path>`, `--append-system-prompt`, `--mode json`,
  `--no-session`, `--no-tools`, `--no-extensions`, `--thinking <level>`, `-e <path>`.
  Each is a contract with a moving target.
- [ ] **Probe and record**: `probePi` already returns `{ok, path, version}` per
      machine for `/api/health`. Add the same `PI_TESTED` range check and surface
      it on `/api/pi/audit` (which already distinguishes `present` / `absent` /
      `missing` / `unreachable` — add `outdated`).
- [ ] **Fail loudly on an unknown flag.** If pi rejects `--append-system-prompt`
      (a removed flag), the session is created and dies with exit 1 and the user
      sees an empty chat. Add: on a create failure whose stderr contains
      `unknown option|unrecognized|invalid option`, answer `pi_flag_unsupported`
      naming the tested range.
- [ ] **Never pin `--provider`/`--model`** in code (already the rule; the custodian
      reads the machine's own `settings.json`). Keep it.
- [ ] **Provider-as-extension is a real failure mode**: with `--no-extensions`,
      pi does not error on an unknown provider — it silently falls back to a
      built-in model with a similar name (`AGENTS.md`, custodian). Our mitigation
      (`defaultProviderArgs` reading `settings.json` and passing `-e <path>`) is
      clever and fragile. Document it, test it, and expect it to break.

### 6.4 The stream extension — retired

The extension that tapped pi's token deltas over a unix socket was removed,
together with the gateway's listener and its reverse `ssh -R` forwards. Chats read
the transcript pi writes per finished message, and the live terminal is the
real-time view. There is no artifact to install on a machine and no socket for two
gateways to fight over; a copy of the old extension still sitting in
`~/.pi/agent/extensions/` dials a socket nobody listens on and can be deleted.

### 6.5 The gateway ↔ lens contract

Already well handled: `CONTRACT_VERSION = 4` (`server/main.ts:322`), checked at
boot (line 324) and re-checked per request (`contractMismatchResponse` → `502`).
The rule is additive-only.

- [ ] Write the rule down publicly (`docs/contract.md`): a field may be added,
      never removed or retyped without a bump; the gateway answers
      `502 contract_mismatch` rather than guessing.
- [ ] There are **two copies** of `contract.ts` (`packages/contract/src/` and
      `apps/watchtower-lens/contract.ts`) and the gateway holds a *third*,
      hand-maintained `CONTRACT_VERSION` constant because it ships flat with no
      `node_modules`. That is correct but must be documented.
- [ ] **They have already drifted** — measured 2026-11-18: identical *types*,
      different comments (589 vs 586 lines; the header prose and one doc comment
      on `proposedBy`). Today that is harmless; tomorrow it is how a field gets
      added on one side. Either let the lens `import type` from
      `@watchtower/contract` (it is a monorepo package, and type-only imports
      cost nothing at runtime), or add a CI check that compares the two files
      **ignoring comment lines** (a plain `diff` fails today).

### 6.6 The app itself

- [ ] **Semver from v0.1.0, tagged.** `CHANGELOG.md` with a "breaking" section.
- [ ] **Two install shapes, and say which is supported:**
      - *checkout*: `git clone` + `bun install` + `bun run build` + run
        (`bun run serve`, or the systemd unit). Update = `git pull && bun run build
        && systemctl restart`. `dist` is read per request, so a UI-only change
        needs no restart.
      - *flat tarball*: `server/ dist/ package.json` (2.6 MB, no `node_modules`, no
        install step). Update = `scripts/release.sh --from DIR`, which stages
        `dist.new` and swaps it in with `renameat2(RENAME_EXCHANGE)` (never
        `rm -rf dist` first — the window is a "dist has not been built" page for
        anyone who reloads in it). It carries the old hashed chunks forward for
        stale tabs and a systemd timer prunes them.
- [ ] **Never break the two SQLite files.** The lens migrates on open
      (`migrate()`, schema v10 today) and the gateway cache migrates on boot;
      migrations are forward-only. `docs/operations.md` must say: **back up both
      files before any upgrade**, and give the one-line backup.
- [ ] The stale-tab recovery (`lib/preloadRecovery.ts`) already handles a release
      mid-session. It is a nice touch worth a sentence in `operations.md`.

---

## 7. Install and auto-install scripts

Today: four installers, each for one host, each already idempotent and honest
about what it does not do (never starts a lens, never invents a password,
never deletes data). That is a good foundation — it just needs the tenant
parameterised out.

### 7.1 What to build

- [ ] **`./install.sh` at the repo root**, one entry point, flags rather than
      four scripts:
      ```
      ./install.sh [--lens-only | --gateway] [--systemd|--no-systemd]
                   [--prefix DIR] [--port N] [--data DIR]
                   [--user U] [--host H] [--domain D] [--from-checkout|--from-release]
                   [--dry-run]
      ```
- [ ] **`./doctor.sh` — the highest-value script in this list.** It checks, in the
      order that names the fault:
      1. `bun`, `node`, `git`, `ssh` present, with versions vs the matrix
      2. `hc` present, **and** `hc --version` in range
      3. `hc machine ls --json` answers, and names each configured machine
      4. for each machine: `ssh -o BatchMode=yes <target> 'command -v python3'`
         — the *gateway's* path, which is the failure nobody diagnoses
      5. for each machine: `pi --version` **in the shape the gateway launches it**
         (login PATH + absolute path — `probePi` already does exactly this, and it
         is where "pi is there but does not run" comes from)
      6. `pi` provider login present per machine (`pi auth check`, or the settings
         file)
      7. data dir writable, ports free, `auth-secret` presence
      8. lens healthy, and contract version equal
      9. **`pgrep -af "[s]sh.*-R"` and warn if another process owns a stream
         socket** (this is the one rule that has bitten twice)
      Output: a table with ✓ / ✗ / ? and one line of *what to do* per ✗. This
      alone would remove most first-run issues.
- [ ] **Uninstall**: stop/disable units, leave data on disk, print the paths.
- [ ] **`--dry-run` on everything.** These scripts are run by strangers.
- [ ] **No `curl | sh` in *our* installers.** We can't demand it of others and
      then do it. Keep the scripts in-tree so they can be read.

### 7.2 Docker (decision, not necessarily work)

Feasible — the gateway is stateless apart from the data dir — but note:

- It needs **ssh** to reach machines and **`hc`** to be reachable. `hc` is a
  daemon with its own per-user state (`HC_SESSION`, XDG paths), so a container
  either (a) mounts the host's hc socket/config, (b) runs hc inside the container
  (which then must own the terminals — a real design decision), or (c) is not
  offered.
- Recommendation for v0.1: **do not ship a Dockerfile.** Offer `--no-systemd` and
  a `docker-compose` example *after* someone asks. Say in the README that the
  supported path is a systemd user/host unit.

### 7.3 What a fresh install must produce

- [ ] A data dir with `machines.json` (explicit, **not empty**), `auth-secret`
      (mode 600), and the cache file created on first boot.
- [ ] Exactly one lens per host — the installers already assert `:5281/health` and
      never start one. Keep that guard and make its error message *the* doc link.

---

## 8. Testing and quality

Already strong: 644 tests / 55 files (gateway), 153 / 7 (lens), typecheck clean in
both packages, `check:hc` as a forbidden-pattern scan, and a `typeScale` test that
pins rem-vs-px. That is better than most projects at this age.

- [ ] **CI** (B9).
- [ ] **A headless smoke test**: boot the gateway against a scratch lens + a stub
      `hc` on `PATH`, hit `/api/health`, `/api/machines/live`, `/api/projects`, and
      assert 200. Nothing today proves the two processes talk to each other
      outside a real fleet.
- [ ] **Recorded `hc` fixtures per version.** The lens already has a real
      `herdr-core.test.ts` with a fake core. Copy that pattern into the gateway:
      a captured `hc ls --json` / `hc get --json` / `hc machine ls --json` per
      supported version, so a status-shape change fails a test instead of
      blanking a pill.
- [ ] **Keep the 420 / 840 / 1280 geometry discipline** — it is unusual and it is
      the reason the UI does not fall apart on a phone. Put it in
      `CONTRIBUTING.md`, and note that `tools/cdp-probe.mjs` needs its own
      Chromium.
- [ ] Consider a screenshot in the README (one exists in spirit in `shot.mjs`; no
      image is committed).

---

## 9. Security review checklist

The product *is* remote code execution, so the review is about boundaries, not
about avoiding execution.

- [x] **Cookie session auth** with HS256 JWT, `HttpOnly`, `SameSite=Lax`, `Secure`
      when forwarded over https; revocable (`session_revoked`); rotating the
      credential invalidates every token via a `ver` tag; login brake per
      *forwarded* client (8/10min). 40 tests. This is genuinely careful work.
- [x] **CSRF**: `crossSiteWrite` on cookie-authenticated writes + JSON-only login
      + `SameSite`. Note the `Host $http_host` requirement in nginx — the port
      alias at `:8443` is why (`docs/tailnet-only.md`).
- [x] **File browser confinement**: `realpath` on both the request and the root,
      refusal before any byte is read, no path ever reaches a shell (argv only).
- [x] **Only one install is allowed** (`npm:pi-agents`, allowlisted, 400
      otherwise), and its output is shown verbatim.
- [ ] **Lens auth** (B6) and **non-loopback refusal** (B7).
- [ ] **Document the blast radius**: a person with the gateway password can start
      an agent in any checkout on any machine the fleet reaches, read any file in
      those checkouts, and type into any terminal. There is no per-user account,
      no audit log of who did what, and no confirmation on destructive acts.
      `docs/security.md` must say this in the first paragraph, not the last.
- [ ] **Reverse-forward ownership**: two instances, one remote socket path → the
      newer steals it. Detect and warn (`doctor.sh`), and consider per-instance
      socket names.
- [ ] **STT sends audio to a third party** (`openrouter.ai`). It is opt-in via
      `OPENROUTER_API_KEY` and `GET /api/stt` reports whether it is configured —
      good. Document that `STT_ENDPOINT` is the way to keep voice local.
- [ ] **Card `sessionId` as a lever**: a lens writer can point a card at a session
      id. With B6 fixed (loopback + secret), the lens's trust model is the host's.
      Say so.
- [ ] **`-e <path>` provider loading**: the gateway loads a package path from the
      *machine's* settings file. That is the machine's own configuration, not
      attacker input — but note it.
- [ ] Dependency surface: **there are no runtime npm dependencies in either
      process**, which removes the entire supply-chain class from the server. The
      SPA's deps are bundled at build and never run on the server. This is worth
      saying in the README; it is a real security property.

---

## 10. What the project is *not* (say it before someone assumes)

- Not multi-user. One credential, no accounts, no roles.
- Not multi-tenant. One lens, one board, shared by every instance on the host —
  which is why "stage writes real cards".
- Not a sandbox. Agents run with the user's permissions on the machine.
- Not a scheduler. There is a queue per checkout, appended FIFO and reordered
  only by a person, with no cron and no quotas.
- Not a pi replacement, not a terminal multiplexer, not a CI system.
- **No Windows server support** stated. `hc` has Windows builds; the gateway is
  Unix-shaped (ssh, sockets, `~`, systemd in the docs). Decide explicitly: "the
  gateway runs on Linux and macOS; Windows is untested."

---

## 11. Is it worth releasing? (the decision, with effort)

### What it has going for it

- It does something real that people are starting to want: **one place to see and
  drive agents on several machines**, with a board, worktrees, run cost, and a
  live terminal on a phone.
- **No runtime dependencies** in either process, and a flat 2.6 MB release.
- Tests that pass, and design docs that explain *why* (`live-terminal.md`,
  `session-identity.md`, `worktrees.md` are better than most "docs" folders).
- A genuinely unusual amount of hard-won operational knowledge (empty
  `machines.json`, socket ownership, `--no-extensions` provider fallback, the
  login-PATH pi probe). That is the content that makes a project worth reading.

### What makes it hard to support

- **Two external fast-moving dependencies**, one of which is `0.1.x`. Every hc or
  pi release can generate issues that are not our bug.
- **A two-process install** with an ssh prerequisite per machine. The first-run
  support cost is high and it is where every user will land.
- Single-password auth limits the audience to "one person's fleet" — which is
  fine, but caps interest.
- The design is opinionated (project → card → worktree → session). Readers will
  ask for Jira/GitHub integration and for multi-user.

### Effort estimate to a defensible public v0.1

| work | estimate |
|---|---|
| B1 licence + §3 asset audit (incl. the wallpapers) | 0.5 day |
| B2 default fleet + boot guard | 0.5 day |
| B3/B4 scrub + split docs from notes | 1 day |
| B5 history audit | 0.5 day |
| B6/B7 lens auth path or hard loopback enforcement | 0.5 day |
| §5 docs: getting-started, machines, configuration, operations, security, compatibility, troubleshooting | 2 days |
| §7 `install.sh` + `doctor.sh` | 1 day |
| §6 version gates (hc, pi, extension) + health surface | 1 day |
| B9 CI + smoke test + contract-diff check | 0.5 day |
| **total** | **~7.5 days**, and the docs are the bulk of it |

That is not a spike; it is a week. The question is whether a week plus an ongoing
support tail is worth it.

### Two vehicles, and they are separate decisions

- **A public repo** (this document): the whole app, installed by an operator, on
  their own machines. Measured in this doc's effort estimate.
- **A Herdr plugin** (`PLUGIN.md`): discoverable at `herdr.dev/plugins`, installed
  with `herdr plugin install owner/repo`, `min_herdr_version` against the **Herdr
  app**. Unresolved: a plugin runs on one machine, and the app's value is a fleet.

They are not alternatives — a repo can be both — but the plugin has its own
manifest, its own process model (pane-supervised vs service-managed) and its own
open question. **Do not let the plugin plan gate the repo release**, and do not
assume the repo release makes the plugin ready.

### Three release options

1. **Full release, Apache-2.0, "supported: hc + pi, Linux/macOS, one operator"**
   — all of §2 + §5 + §6 + §7. ~7.5 days, then a maintenance tail. Best outcome
   if the goal is adoption or a public artifact for a résumé/portfolio.
2. **Source-available reference release** — publish the code with the docs it
   already has, state "no support, no promises, forks welcome", fix only B1–B4
   (~2.5 days). Cheaper; the repo still reads as one tenant's deployment, so
   expect "how do I install this" issues to go unanswered.
3. **Publish the lens only** — it is the more generally interesting piece (a
   durable board over a fleet), has a clean contract, and carries none of the
   frontend's branding or the deployment's history. ~3 days, smaller surface,
   but it is useless without the gateway, so adoption would be near zero.

**Recommendation: option 1, but staged.** Do B1–B4 and CI first (that is the
"safe to be public" line, ~2.5 days), publish the repo with a `v0.1.0-alpha.1`
tag and a README that says *exactly* what is and is not supported, and then do
`doctor.sh` + version gates + the operations docs as `v0.1.0`. The alpha period
is where the missing prerequisites will show up — and the `doctor` script you
write from those issues will be the best document in the repo.

**Do not release before B1 and B2.** Shipping an all-rights-reserved file and a
seed fleet pointing at someone's home directory is the kind of first impression
that cannot be undone.

---

## 12. The checklist lives somewhere else

It used to be here, in seven phases. Two lists of the same work is how both go
stale: this one said "Phase 1 — done" above eleven unticked boxes.

[`public-release-checklist.md`](./public-release-checklist.md) is the live list,
with the evidence for each tick. This document keeps only what a checklist cannot:
the *reasoning* — why the seed fleet was dangerous, what the licence audit found,
what a compatible version actually means.

## 13. Open questions for the owner

1. Is the goal **adoption**, a **portfolio artifact**, or **"here is my setup,
   fork it"**? The answer changes how much of §5 is worth writing.
2. Does the phone (Termux) stay a supported dev target? It doubles the
   documentation burden (`AGENTS.md` footguns: no `node_modules/.bin`, no `/tmp`,
   `bun x` crashing) for an audience of one. **Recommendation: document it as
   "it happens to work", not as supported.**
3. Can the lens ever be folded into the gateway (one process, one port)? That
   would remove the biggest install problem — but it was a deliberate split, and
   folding it back is a different project.
4. Is a **single-user multi-account** future plausible (one project per person)?
   If yes, the auth model should grow before the public release, not after.
5. Does `hc` have a stable release channel we can name in `HC_TESTED`? A `0.1.x`
   dependency that changes field types in a minor is the project's largest
   external risk, and the honest mitigation is a version range plus a fixture
   test, not more defensive parsing.

---

## Appendix A — measured state of the tree (2026-11-18)

```
git:        334 commits, branch main, no tags, origin github.com/jan5o7o/hc-watchtower
files:      371 tracked, 6.0 MB
lines:      ~60.8k .ts/.tsx across apps/ (server, src, lens)
typecheck:  PASS (gateway + lens)
tests:      PASS — 644 (gateway, 55 files) + 153 (lens, 7 files)
TODO/FIXME: 0 in *.ts/*.tsx
runtime deps: gateway 0 · lens 0 (devDeps only)
env vars:   26 read by the server, documented in README only, no .env.example
installed:  hc 0.1.21 · pi 1.5.2 · bun (this host) · node (for build)
absent:     .github/ · CI · tags · CHANGELOG · CONTRIBUTING · SECURITY · .env.example
prior art:  none — four fragments (README's "no public release decision",
            PLUGIN.md, HANDOFF #1 / MACBOOK §7.8, refactor-monorepo §W9); see §1.1
```

## Appendix B — external sources consulted

- herdr-core (`hc`): <https://herdr.dev/core/> and
  <https://github.com/herdrdev/herdr-core> — Apache-2.0, install via
  `https://releases.herdr.dev/core/install.sh`, updates via `hc update` (managed
  installs via their package manager).
- pi: <https://pi.dev> and
  <https://www.npmjs.com/package/@earendil-works/pi-coding-agent> — install via
  `npm i -g --ignore-scripts @earendil-works/pi-coding-agent` (Node ≥ 22.19) or
  `https://pi.dev/install.sh`.

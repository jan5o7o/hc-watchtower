# Configuration

Every environment variable this process reads, with its default, what it does,
and what breaks when it is wrong — then the two things that are *not* environment
variables and never will be: the machine registry file and the prompts table. The
gateway and the store are separate processes with separate variables, and the two
`WATCHTOWER_STORE_*` groups below are the seam between them. Nothing here is
required: a gateway with an empty environment starts, on loopback, with auth off,
with one machine — the host it runs on — and every project route answering
`502 store_unreachable` until a store exists.

Related: [`getting-started.md`](./getting-started.md) is the first install;
[`deployment.md`](./deployment.md) is requirements, topologies and exposure.

---

## How the values reach a process

| shape | how |
|---|---|
| a systemd unit | `EnvironmentFile=/etc/hc-watchtower.env`, mode 600, never in the repo ([`deploy/systemd/`](../deploy/systemd/)) |
| a shell | `export`, then `bun run serve` |
| the list itself | [`.env.example`](../.env.example) — every name, its default, and a one-line reason |

Two variables are read as the ordinary environment and are not this app's:
`HOME` (every default path is derived from it) and `PATH` (resolved to absolute
paths where a service has no login shell). There are no aliases: the names below
are the only strings the code reads.

> One gap, recorded rather than hidden: `STT_REFERER` is read by
> `server/stt.ts` and is not listed in `.env.example`. Everything else the code
> reads is in both places.

---

## The gateway — `apps/watchtower`

### Process

| variable | default | what it does | when it is wrong |
|---|---|---|---|
| `HOST` | `127.0.0.1` | the interface the gateway binds | a non-loopback value with no credential is a **boot refusal** — the guard, not a fault |
| `PORT` | `5270` | the HTTP port; the only port a browser needs | a proxy pointed at the old port answers 502 on every route |
| `WATCHTOWER_DATA` | `~/.local/share/watchtower` | one directory per instance: cache SQLite, machine registry, generated auth key | two instances sharing it share a cache and an auth key — separate them |
| `BOARD_TICK_MS` | `60000` | how often the gateway acts with nobody watching: hand-offs, stalled runs, queued starts, session settlement. `0` turns it off | a queued card starts only when someone opens the board; a run that died stays `running` until a restart |

### Auth

The credential is one pair, and auth is **disabled unless both halves are set**.

| variable | default | what it does | when it is wrong |
|---|---|---|---|
| `BASIC_AUTH_USER` | unset | half of the credential; the login form's username | one half set is the same as neither: auth off, and a loud boot warning |
| `BASIC_AUTH_PASS` | unset | the other half; also the HTTP Basic password for scripts | changing it ends **every** issued session — the cookie carries a tag of the password it was issued under, which is what makes rotation real |
| `AUTH_SECRET` | generated once at `<data>/auth-secret`, mode 600 | the HS256 key that signs session cookies | shorter than 32 characters is a **boot failure**, not a weak key; changing it logs everyone out |
| `AUTH_SESSION_HOURS` | `12` | login lifetime, clamped to 1 hour … 30 days | a value that is not a positive number means 12, silently |
| `AUTH_ALLOW_BASIC` | unset = on | `0` accepts session cookies only, dropping the Basic header path | `0` while `deploy/*.sh` or `curl -u` still uses Basic: every write answers 401 |
| `AUTH_TRUST_LOCALHOST` | unset = on | a direct loopback request (no `X-Forwarded-For`, no `X-Real-IP`) counts as signed in, which is what makes a dev gateway usable | `0` means a browser *on the gateway host* has to log in as well; leaving it on behind a proxy is fine, because the proxy's request carries the forwarded headers |
| `WATCHTOWER_ALLOW_INSECURE_BIND` | unset | exactly `1` permits a non-loopback bind with auth off, and prints that it did | any other value, `true` included, is not a permission: the gateway still refuses |

What the credential grants, stated plainly: start an agent in any checkout on any
machine in the fleet, read any file inside those checkouts, type into any
terminal, and edit the prompts sent to those agents. Treat it like an ssh key.

### Store — the gateway's side

| variable | default | what it does | when it is wrong |
|---|---|---|---|
| `WATCHTOWER_STORE` | `embedded` | where the board lives: `embedded` in this process, or `standalone` in a service of its own | `standalone` without a reachable store answers `502 store_unreachable` on every project route; the rest of the app keeps working |
| `WATCHTOWER_STORE_URL` | `http://127.0.0.1:5281` | where the standalone store is. Ignored when embedded | only read in `standalone` mode |
| `WATCHTOWER_STORE_OWN` | unset | `1` says this embedded board is deliberately its own, so a store already answering on `:5281` is not an error | without it, an embedded gateway that finds `:5281` busy **refuses to boot** rather than risk two writers on one board. That refusal is upgrade protection, not a bug |
| `WATCHTOWER_STORE_TOKEN` | unset | bearer token attached to every forward — the shared secret of a split-host install | required on both sides when the store is not on loopback, or the store refuses to start |

A contract mismatch is a third answer, not a broken store:
`502 {error: "contract_mismatch", expected, got}`. The gateway is written against
**contract 4**.

### Fleet and the registry

| variable | default | what it does | when it is wrong |
|---|---|---|---|
| `HC_BIN` | `~/.local/bin/hc` | the herdr-core CLI — the only fleet backend | `/api/health` says `hc.ok: false`, and the app lists no machines and no terminals |
| `WATCHTOWER_MACHINES` | unset → `<data>/machines.json` | the machine registry: the rows as a JSON array, **or** a path to a file holding them | a value that starts with `[` or `{` is read as JSON and is **read-only** — registering a discovered machine from its card, or editing a row's ssh target and board id, is refused, because that value is the environment's, not a file this process owns |

The registry's rules are a section of their own below.

### Paths on the machines

Both are expanded on the **target machine**, not here, so one default works for a
remote host.

| variable | default | what it does | when it is wrong |
|---|---|---|---|
| `PROJECTS_ROOT` | `~/projects` | where a repo-less project's anchor directory is created — the one path that holds the only copy of that work | the project ships to a folder nobody looks in, or creation fails where the directory cannot be made |
| `WORKTREES_ROOT` | `~/worktrees` | where a card's worktree is cut: `<root>/<project slug>/<branch slug>` | with no worktrees, a second card in the same checkout waits behind `checkout_busy` |

### Optional — dictation

Without a key (and with the hosted endpoint) the microphone is not offered at
all, so these are safe to leave empty.

| variable | default | what it does | when it is wrong |
|---|---|---|---|
| `OPENROUTER_API_KEY` | unset | credential for the hosted transcriber | with the hosted endpoint and no key, dictation is off and no microphone is drawn |
| `STT_MODEL` | `openai/whisper-large-v3-turbo` | the transcription model | a model the endpoint does not serve fails every clip |
| `STT_LANGUAGE` | `en` | decoder language hint | another language is transcribed as English |
| `STT_ENDPOINT` | `https://openrouter.ai/api/v1/audio/transcriptions` | any OpenAI-compatible transcription endpoint; a local `whisper-server` keeps voice off the internet | a wrong URL fails every clip; a local endpoint needs no key |
| `STT_REFERER` | unset | the referer header OpenRouter asks for — *this deployment's* URL, which is why it is configuration and not a constant | unset sends no header, which OpenRouter accepts |

Caps that are not variables: 8 MB and 60 s per clip, one clip in flight per
session, and a 30-a-minute burst budget per session.

### Optional — naming, debugging

| variable | default | what it does | when it is wrong |
|---|---|---|---|
| `WATCHTOWER_INSTANCE` | unset | `kind` or `kind:detail` (`stage`, `worktree:session/eval`), drawn as the header's instance badge and as a row on `/gateway` | unset draws nothing, which is right for a single deployment; two instances on one host both drawing nothing are indistinguishable |
| `XDG_CONFIG_HOME` | `$HOME/.config` | used for one thing: finding `herdr-core/config.toml` to warn about hc's `notes` setting | the boot warning reads nothing and stays silent |
| `PREFIX` | unset | a Termux/add-on prefix; one extra place the `ssh` binary may live | unset is correct everywhere else |

hc's own `notes = false` is not this app's variable — it lives in
`~/.config/herdr-core/config.toml`, and the boot warning names the file and the
line when it is missing.

---

## The store — `packages/store`

The store has no user model. On loopback it is trusted because nothing but this
host can reach it; anywhere else it needs a shared secret, because the thing
behind the port is every project, every card, and each card's `sessionId` — a
lever on a live agent.

| variable | default | what it does | when it is wrong |
|---|---|---|---|
| `WATCHTOWER_STORE_HOST` | `127.0.0.1` | the store's bind address | a non-loopback value with no `WATCHTOWER_STORE_TOKEN` is a **refusal to start**, with the reason printed |
| `WATCHTOWER_STORE_DB` | `$WATCHTOWER_DATA/store.sqlite` | the board's own SQLite file, when embedded | the store never writes outside it |
| `WATCHTOWER_STORE_PORT` | `5281` | the standalone store's port | anything but an integer 0–65535 throws at boot; a different port means the gateway's `WATCHTOWER_STORE_URL` no longer matches |
| `WATCHTOWER_STORE_DB` | `./data/watchtower.sqlite`, relative to `packages/store` | the board's SQLite: projects, spaces, cards, runs. **The only copy of the truth** | pointing it at a new path boots an empty board and orphans the old file — back this up before any upgrade |
| `WATCHTOWER_STORE_TOKEN` | unset | the shared secret, compared in constant time; the gateway sends it as `Authorization: Bearer …` | set on one process only: every forward answers 401 |

Migrations run on open and are forward-only. The store sweeps `done` cards older
than 24 hours into the archive once a minute; neither number is configurable (see
the last section).

---

## The machine registry file

The fleet is data, not code: a stranger's first boot must not display machines
they do not have, and must not publish a socket into a path that belongs to
someone else's home directory. So the gateway seeds what it is told and nothing
else.

Shape — the rows are an array, and [`deploy/machines.example.json`](../deploy/machines.example.json)
is the copyable form:

```json
[
  {
    "id": "local",
    "label": "this host",
    "target": null,
    "host_kind": "hc",
    "hc": null,
    "store_id": "local",
    "session": null,
    "notes": "the hc core runs here; every other machine is dialed from this one"
  },
  {
    "id": "machine-a",
    "label": "machine-a",
    "target": "machine-a",
    "host_kind": "hc",
    "hc": "machine-a",
    "store_id": "machine-a",
    "session": null,
    "notes": "added with: hc machine add machine-a --install"
  }
]
```

| key | what it is |
|---|---|
| `id` | this gateway's own key for the machine — what sessions, worktrees and the machines page join on |
| `label` | what the card draws |
| `target` | the **gateway's** ssh spelling (`machine-a`, `deploy@machine-a`); `null` for the core's own host |
| `hc` | the machine's name in the core, the string `--on` takes; `null` for the core's own machine, whose terminals carry no prefix |
| `store_id` | this machine's id **in the store** (the board's machine id) — the only key read for it, with no fallback |
| `host_kind` | `"hc"`: the fleet backend is herdr-core |
| `session` | carried into the machine row; no feature reads it today |
| `notes` | free text, shown in that machine's `details` tab |

The rules, all of which are enforced rather than documented-and-hoped:

- **No registry at all derives this host and nothing else** — one row, id `local`,
  named from the hostname, no ssh target (`null`) and no store id. The core's own
  machines still appear
  in the machines view, flagged `register me`, and a machine is registered from its
  own card.
- **An empty registry is a boot failure.** An array of zero machines says "no
  machines", and the one thing a boot must not do is answer it by inventing a
  different world. The process exits naming the file and what to do instead.
- **An unreadable registry is the same kind of answer**: invalid JSON, or JSON
  that is not an array, is a refusal, not a silent fallback.
- **A missing file is ordinary** — a fresh install, or `WATCHTOWER_MACHINES`
  naming `machines.json` before the machines page has written one. It derives
  this host and says so.
- **A row with no `store_id` is warned about at boot**, by machine id, because a
  project cannot be placed on a machine the board has no id for. There is no
  fallback to another key: a registry written under an older name yields no store
  id at all rather than a second name for one machine.
- **Rows are added and updated, never removed.** Taking a machine out of the file
  leaves its row in the cache; delete the row, or the cache.
- **The `target` is written once.** There is no edit form — the register form
  writes it, and changing it later is one line of this file plus a gateway
  restart. The recipe for making that target work is
  [`machine-access.md`](./machine-access.md).

---

## The prompts

Every word this gateway puts in front of a model as *instructions* is one
editable prompt. They are
**not** environment variables: the default is code, an edit is a row in the
gateway's own `prompt` table, and the callers read the table on every use — so an
edit is live with no restart and no deploy.

| id | what it is | read by | must keep |
|---|---|---|---|
| `custodian.system` | the custodian's `--system-prompt` | `askCustodian` | — (6 000 chars) |
| `custodian.state` | the preset question "state of play" | `askCustodian` | — (2 000) |
| `custodian.stale` | the preset question "what's stale" | `askCustodian` | — (2 000) |
| `custodian.next` | the preset question "what next" | `askCustodian` | — (2 000) |
| `task.brief` | the first message a started card sends — a template | `cardBrief` → `startTask` | `{{title}}`, `{{brief}}`, `{{acceptance}}`, `{{cwd}}` (6 000) |
| `session.brief` | `pi --append-system-prompt` for a session started from a project | `sessionBrief` → `createSession` | `{{project}}` (4 000) |

- **Edited at `/settings/prompts`**, two tabs (`custodian`, `task card`), one
  disclosure row per prompt. A fresh install seeds nothing, so adding a prompt
  costs no migration.
- **Reset is a delete.** `DELETE /api/prompts/<id>` drops the override; saving
  the default text back also drops it, so a deploy that changes a default never
  leaves a stale "edited" copy behind.
- **Routes**: `GET /api/prompts`, `PUT /api/prompts/<id> {body}`, `DELETE
  /api/prompts/<id>`, all behind the same cookie gate as every other `/api/`
  route, all answered with the whole prompt back (`body`, `defaultBody`,
  `overridden`, `updatedAt`, `placeholders`, `required`, `maxChars`).
- **Refusals are the gateway's own words**: `prompt_required` (empty),
  `prompt_too_long` (413, over `maxChars`), `unknown_placeholder`, and
  `missing_placeholder` — a template that dropped a required placeholder, because
  a brief without a done test is a run that can never be reviewed.
- **A template drops a line whose placeholder is empty** and substitutes in one
  pass, so a value that itself contains `{{title}}` is not expanded again. That is
  how the branch sentence disappears for a card started on its default branch.
- **Each gateway has its own prompts**, under its own `WATCHTOWER_DATA`. Nothing
  outside that process knows the app has prompts.

The card sentinel a brief teaches (`CARD: title :: scope :: done test`) and the
hand-off line (`HANDOFF: review`) are read by the board, so the *format* is not a
free choice even though the words are. Those two are covered in
[`agent-proposals.md`](./agent-proposals.md).

---

## What is deliberately not configurable

- **The terminal name of a session** — `wt-<rowid>-<tag>`, assigned. A name
  computed from a title is unique in no sense that matters, and `hc run` answers a
  taken name with `name_taken`. The phrase a person typed is the row's `title`
  and reaches hc as a label.
- **The one install this gateway will run** — `pi install npm:pi-agents`, an
  allowlist of one (`ALLOWED_EXTENSION_SOURCES`). It writes a settings file on
  someone's machine and slows every future pi there by about 19 s, so it happens
  on an explicit press and never on its own.
- **The caps** — 12 spaces per project, 200 custodian logs per project, 50 links,
  200 notes, 24 images and 24 described entries per project, 4 MB per image, 8 MB
  and 60 s per dictation clip, and each prompt's own `maxChars`. They are the
  shape of a page that has to stay usable, not preferences.
- **The archive clock** — a card in `done` for 24 hours leaves the board by
  itself, swept once a minute in the store, because the store is the single writer.
  Restoring a card counts as a touch, so it gets another full day. Note that
  `BOARD_TICK_MS=0` switches off the *gateway's* sweep (hand-offs, queues,
  settlement) and not this one.
- **The custodian's model** — pi's own settings default, deliberately not pinned
  here. The answer comes back with `provider/model` and is shown, because a
  pinned id would stop following the machine the moment the default changed. Its
  tools are disabled (`--no-tools`) so it cannot move a card or touch git.
- **The dictation vocabulary** — a Whisper decoder hint, capped by the model's
  context rather than by taste, and not instructions to an agent. It is not a
  prompt and does not live in the prompts table.
- **The accounts** — one credential, one operator. No users, no roles, no audit
  log, no per-project permissions.
- **The palettes and fonts** — a client preference per browser, stored locally
  and applied before first paint. They never reach the server.
- **A fixed process count** — one process by default; two when a host shares one
  board across gateways. Which shape it is, is `WATCHTOWER_STORE`, not the
  deployment.
- **Migrations** — forward-only, in both SQLite files. There is no downgrade
  path; back up the store before an upgrade.

---

## What next

- **[`getting-started.md`](./getting-started.md)** — the install these variables
  belong to, and the order that names a fault.
- **[`deployment.md`](./deployment.md)** — which of these matter when the gateway
  leaves loopback: TLS, the proxy's four load-bearing lines, and the topology
  table.
- **[`machine-access.md`](./machine-access.md)** — the per-machine ssh link that
  `target` names, and the failure it prevents.
- **[`troubleshooting.md`](./troubleshooting.md)** — the same facts as a symptom
  table.

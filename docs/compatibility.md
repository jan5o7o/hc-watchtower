# Compatibility

What this app is tested against, what it actually depends on, and how you can tell
where you stand. Two of these dependencies move on their own schedule — `hc` and
`pi` are installed and updated by you, per machine, and neither one asks this
project first. This file exists because that has already broken the app once.

## The matrix

| dependency | tested against | what the code depends on |
|---|---|---|
| **hc** (herdr-core) | **0.1.21** | the fleet layer: `ls --all --json`, `get`, `run --bg --json --no-parent`, `exec`, `connect` (attach), `events`, `machine ls`, and the handful of wire shapes behind the readers below |
| **pi** | **1.5.x and 1.6.x** | the flags listed below, the JSONL session file, `--mode json` output, and the footer the model picker reads |
| **Bun** | **1.4.5** (CI and the authoring host); `doctor.sh` warns below 1.4.0 | runs both processes; `bun:sqlite` is both databases; `bunfig.toml` pins `linker = "hoisted"` |
| **Node** | **22** (CI) | the build (`tsc`, `vite`) — and it is `pi`'s own floor at **22.19** on every machine that runs agents |
| **contract** | **4** | the gateway↔store seam; see [`architecture.md`](./architecture.md) |
| **OS** | Linux and macOS | Windows is untested: the gateway is Unix-shaped (ssh, unix sockets, `~`, systemd in the templates) |

### hc

0.1.21 is the version the last release review measured, and it is what the
authoring host runs. The code does not require it, because **there is no version
gate** — nothing in the gateway reads `hc --version` and compares it to anything.

What it does require is one shape that changed under it. In 0.1.17, `status` is a
bare string in `hc ls` and an object in `hc get`, and `status_ms` and `created_ms`
exist only on `hc get`. The fleet's status pills went blank for a while because a
reader assumed the object everywhere — silently, since every type still checked.
`statusOf` and `statusReport` (`apps/watchtower/server/fleet/hc.ts`) are the one
reader that handles both, and every caller goes through them.

The other shapes in the same file are a subset of `hc schema`, and file comments
record which version each was verified against: some say 0.1.14, the `status`
split says 0.1.17. Treat any hc bump as potentially breaking — the field's type
changed between 0.1.14 and 0.1.17, which is a patch-level difference in this
versioning scheme.

### pi

The flags, and who passes them:

| flag | caller | why |
|---|---|---|
| `--session-id <uuid>` | session create | the session's own uuid is pi's session id, which is how its JSONL is identified rather than guessed |
| `--session <path>` | resume | continues the same file, so a resumed chat is the same conversation |
| `--append-system-prompt <text>` | session create | the project brief, as context: a first user message would spend a turn and a model call saying "understood" |
| `-p` | custodian | one-shot prompt, no terminal |
| `--mode json` | custodian | the answer arrives with the `provider/model` that produced it |
| `--no-session`, `--no-tools` | custodian | the call is stateless and cannot write anything |
| `--no-extensions` | custodian | keeps the call at seconds: extension discovery costs ~19 s per launch on the machines this was measured on |
| `--thinking <level>` | custodian | `off`, because a summary that takes a minute is one nobody asks for twice |
| `--system-prompt <text>` | custodian | the editable `custodian.system` prompt |
| `-e <path>` | custodian | loads the default provider *as an extension* when discovery is off — without it pi silently falls back to a built-in provider with a similar model name |

1.5.2 is the version transcript identity was measured on (`--session-id` exists
there, checked on two machines); 1.6.0 is what the authoring host runs. The older
breakage in the same family: pi 1.2.0 changed its footer, and the model picker's
regex matched **nothing** — a panel that renders empty rather than wrong.

## How each is reported

| what | where | what it says |
|---|---|---|
| the gateway itself | `GET /api/health` | `version`, `build` (`commit` and `releasedAt`, from the prefix's `.release-id`; `null` in a checkout), `store` (`mode` + `port` in standalone), `uptimeSec`, the machine count, the cache path **only on a direct request**, `instance` when `WATCHTOWER_INSTANCE` was set |
| hc | `GET /api/health` → `hc` | `{ok, version, status}` from `hc server status --json`, where `status` is one line of pid and live/finished counts. **Reported, never compared** |
| pi, this host | `GET /api/health` → `pi` | `{ok, path, version, error, reason, machine}`, with three reasons kept apart: `missing`, `broken` (the file is there and does not run — the `#!/usr/bin/env node` shim with no node on the login PATH), `unreachable` (could not ask, which is not the same fact) |
| pi, every machine | `GET /api/pi/audit` | per machine: `piPath`, `version`, and the `pi-agents` extension, as `present` / `absent` / `missing` / `unreachable` |
| the store | the gateway's boot log (`store    embedded at …`), or `GET /health` on `:5281` in standalone mode | `contract`, project and run counts. The gateway logs `contract 4` or a `CONTRACT MISMATCH` line; every card read validates shape and answers `502 contract_mismatch` with `expected`/`got` |
| everything at once | `./doctor.sh` | Bun and Node versions, `hc --version`, each machine's core state, its ssh link, its `python3`, its `pi` through the login shell, the bind, the data dir, the store's contract and the port |

Two honest gaps in the reporting: there is no Bun or Node version anywhere in the
HTTP surface (they are facts about the host you installed on, and `doctor.sh` is
where they are read), and a remote machine's pi is reported by the audit only —
`/api/health`'s `pi` is this gateway's own host.

## What happens on drift today

There is no hard gate. What exists is readers and fixtures:

- **one reader per shape assumption** — `statusOf`/`statusReport` for hc's
  `status`, `probePi`/`PI_PROBE_SCRIPT` and `parsePiAudit` for pi's answers on a
  machine, `readPiReply` for `--mode json`, and the JSONL readers for a
  transcript and its usage;
- **pure rules with fixtures either side of the readers** — `deriveRun`
  (`server/board.test.ts`), `parsePiAudit` (`server/piAudit.test.ts`),
  `readPiReply` (`server/custodian.test.ts`), `usageFromTranscript`
  (`sessions/usage.test.ts`), and a live board test (`tests/boardLive.test.ts`)
  that drives the card↔session↔terminal join with terminal-shaped input. A shape
  change fails a test once somebody records the new shape.

That catches a change *after* it is noticed. It does not stop a peer that moved
first, and the failure modes are worth naming plainly:

| drift | what you see |
|---|---|
| hc renames a field | status pills blank, or a terminal missing from the snapshot; nothing refuses, and hc itself reports no error |
| hc changes an address or an envelope | a snapshot the code cannot read leaves rows `running` and terminals that will not attach, because settling reads that snapshot for the answer |
| pi removes a flag | the session is created and dies immediately: the row goes `failed` with an exit code, the chat stays empty. The banner does **not** fire — `probePi` only checks that `--version` runs |
| pi changes its JSONL or footer | usage and cost read as "not recorded", or the model picker shows nothing |
| the provider is an extension and `-e` is wrong | with `--no-extensions`, pi does not error on an unknown provider; it silently uses a built-in one with a similar name. The only visible trace is the model in the custodian's log row |
| the store is on another contract | card reads answer `502 contract_mismatch` with the fields it expected and the shape it got; projects and sessions keep working |

None of these is a crash, which is the problem: each one degrades a panel rather
than stopping a process.

## The policy going forward

Recorded, warned, and only then refused:

1. **A range, in code.** `HC_TESTED = { min: '0.1.17', max: '0.1.21' }` and a
   `PI_TESTED` range, next to the readers they describe. Two numbers age better
   than a sentence in a document.
2. **A warning at boot and on `/api/health`**, naming the range when the installed
   version is outside it, drawn as a row on the gateway page. Not fatal: a newer
   hc is usually fine, and refusing to boot turns a warning into an outage.
3. **Refuse only below the floor** — a version that predates a shape the code
   cannot read without is a real failure, and failing once at boot with the
   range in the message beats a fleet view that is quietly empty.
4. **A loud answer for a rejected flag.** When a create fails and pi's stderr says
   `unknown option`, `unrecognized` or `invalid option`, answer
   `pi_flag_unsupported` naming the tested range, instead of a `failed` row whose
   only trace is an empty chat.
5. **The rule that makes all of the above hold:** nothing depends on an
   undocumented `hc` or `pi` behaviour without a recorded range, one reader
   function that encapsulates the assumption, and a fixture of the wire shape.
   `hc --skill` prints the manual for the *installed* binary, which is why it is
   the first thing to run when a version moves.

Until 1–4 exist, the answer to "will this work with my hc" is: it is tested
against 0.1.21, older than 0.1.17 is known to be wrong, and `doctor.sh` will say
so — but nothing will stop you, and nothing will tell you afterwards.

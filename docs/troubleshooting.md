# Troubleshooting

Symptom to cause, for the failures this app actually produces. Each entry says
what it means, the command that confirms it, and the fix.

Two things to read first:

- **`./doctor.sh`** (`bun run doctor`) is the mechanical half of this document.
  Eight checks in the order that names the fault: tools and versions, `hc` and its
  machine list, the gateway's **own** ssh link per machine, `python3`, `pi` in the
  login shell, the bind and the data dir, the store, and the port. It reads the
  registry and never opens a database, so it is safe against a live host.
- **Three reasons, never collapsed.** A failed read can mean "nobody configured
  it", "it is configured and wrong", or "the tool is missing on that machine".
  They have three different fixes, so the app words them separately and so does
  this file.

Placeholders: `you`, `/home/you`, `machine-a`, `gateway.example.com`.

---

## The table

| symptom | most likely cause | first command |
|---|---|---|
| the page loads, nothing answers | the shell is static and public; `/api` is gated and downstream of `hc`/the store | `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5270/api/health` |
| login submits, login comes back | password refused, brake hit, or no cookie kept | `curl -i -u you:pass http://127.0.0.1:5270/api/auth` |
| `429 too_many_attempts` | login brake: 8 failures / 10 min per client | `sudo journalctl -u hc-watchtower \| grep 'failed login'` |
| every write answers `403 cross_origin_write` | the proxy sends `Host $host`, which drops the port | the failing write's response body (§1.3) |
| logged in, then logged out again | the cookie is `Secure` and the browser is on plain http | the same `curl -sI` |
| the event stream stops after exactly 60 s | proxy default `proxy_read_timeout`, and buffering | the proxy config (§1.4) |
| there is no microphone in the composer or on a card field | dictation is not configured, or the browser cannot record: the control is drawn only when **both** are true | `curl -s http://127.0.0.1:5270/api/stt` → `enabled`; the browser half needs https or `localhost` (a secure context) |
| a microphone appears, and every clip says `stt_disabled` | a gateway that answered `enabled: true` and then lost its key — the config is read per request, the button per page load | `journalctl -u hc-watchtower` and re-check `GET /api/stt` |
| a live terminal with an empty transcript | the gateway's own ssh link to that machine | `ssh -o BatchMode=yes machine-a 'echo ok; python3 -V'` |
| `/api/health` `pi.reason: "broken"` | pi is there but `node` is not on the login PATH | `ssh machine-a 'command -v pi && pi --version'` |
| `/api/health` `pi.reason: "missing"` | pi is not installed on that machine | `ssh machine-a 'command -v pi'` |
| `/api/health` `pi.reason: "unreachable"` | `hc` could not ask the machine — a different fact | `hc machine ls --json` |
| session create answers `spawn_failed` | pi absent, or the cwd does not exist there | `hc ls --all --json` |
| start a card: `409 checkout_busy` | another run holds that directory | the card's own message names the holder |
| `/api/projects` `502 store_unreachable` | `WATCHTOWER_STORE=standalone` and the store service is down, or `WATCHTOWER_STORE_URL` is wrong | `curl -fsS http://127.0.0.1:5281/health`, or run embedded |
| card reads `502 contract_mismatch` | standalone mode, gateway and store from different builds | `curl -fsS http://127.0.0.1:5281/health` |
| status pills blank, `finished 24m` never appears | `hc` older than 0.1.17, or its `status` shape changed again | `hc --version` |
| a machine lists terminals but cannot be started on | it is dialed by `hc` and absent from `machines.json` | the machine card says `register me` |
| the process exits at boot | empty registry, auth off on a reachable bind, short `AUTH_SECRET` | `sudo journalctl -u hc-watchtower -n 20` |

---

## 1. Reaching the app

### 1.1 The page loads but nothing answers

**What it means.** The shell is static and served per request, and static files
are public on purpose: the login form has to load before there is a session, and
the shell carries no data. So a browser can render the app while `/api/health`
answers 401, and while every project and card read answers 502. "The page loads"
is evidence about one file, not about the system.

**Confirm.**

```bash
curl -s -o /dev/null -w 'shell %{http_code}\n' http://127.0.0.1:5270/
curl -s -o /dev/null -w 'api   %{http_code}\n' http://127.0.0.1:5270/api/health
curl -s http://127.0.0.1:5270/api/health | head -c 400
```

`/api/health` is the one route that answers without `hc` or the store being up. It
reports the gateway, `hc`, the cache path and machine count, `pi` on this host,
and the uptime.

**Fix.** Follow the code: 401 is §1.2, 502 is §3.1 or §3.2, and a 200 whose `hc`
says `ok: false` is §4.1. If the shell is the gateway's own placeholder page —
"The API is up, but `dist/` has not been built" — then `dist` is missing: rebuild
(`bun run build`) or extract a release over it
([`operations.md`](./operations.md) §4). That page answers **200**, so a status
code alone will not find it.

### 1.2 The login screen comes back

**What it means.** Three different things, and the body says which:

| body | meaning |
|---|---|
| `401 {"error":"unauthorized"}` from `/api/auth` | no valid session: wrong password, an expired token, or a token issued under a credential that has since been rotated |
| `429 {"error":"too_many_attempts","retryAfterMs":…}` | the brake: 8 failures in 10 minutes, keyed by the forwarded client |
| the form never appears again, and `/api/auth` fails | the gateway is not answering at all; `AuthGate` says "cannot reach the gateway" instead of inviting a password |

**Confirm.** The login route takes JSON (`{"username":…,"password":…}`) and
answers a `Set-Cookie`; Basic with the same pair reads the current session:

```bash
curl -s -u you:yourpass http://127.0.0.1:5270/api/auth
sudo journalctl -u hc-watchtower -n 40 | grep -E 'auth    (failed login|login)'
```

**Fix.** A wrong password is a wrong password. A `429` clears itself in `retryAfterMs`.
A token that stopped verifying means the credential or `AUTH_SECRET` changed since
it was issued — changing either invalidates **every** token by design, because a
token carries a `ver` tag of the password it was issued under; log in again
([`operations.md`](./operations.md) §5). If the cookie is never stored at all,
that is §1.3.

### 1.3 The cookie is not kept, or writes are refused as cross-site

**What it means.** Three proxy mistakes, and they do not look alike. The gateway
speaks plain HTTP behind a proxy, so the browser's scheme reaches it only as
`X-Forwarded-Proto` (`secureRequest` in `apps/watchtower/server/auth.ts`).

- **`X-Forwarded-Proto` missing.** The cookie is issued without `Secure` even
  over TLS. It works — and it will also travel over plain http, which is the
  hardening that header exists for.
- **`Secure` while the browser is on plain http** — a proxy that sends
  `X-Forwarded-Proto: https` for a listener that is actually http, or a bookmark
  to `http://` on a TLS host. The browser stores nothing and reports nothing, so
  a correct password lands back on the login form: the loop in §1.2.
- **`Host $host` instead of `$http_host`.** nginx strips the port from `Host`, the
  browser's `Origin` on a write still carries it, and every cookie-authenticated
  write is refused as cross-site: `403 {"error":"cross_origin_write"}`. Reads
  keep working, which is what makes it look like a permissions bug.

**Confirm.**

```bash
curl -sI https://gateway.example.com/ | grep -i set-cookie
# Set-Cookie: watchtower_session=…; Path=/; HttpOnly; SameSite=Lax; Secure
```

`Secure` present proves `X-Forwarded-Proto` arrived. For the write path the 403
body is the answer, and devtools shows an `Origin` carrying a port the request's
`Host` header does not.

**Fix.** The four load-bearing lines, as in
[`deploy/nginx/hc-watchtower.conf`](../deploy/nginx/hc-watchtower.conf):

```nginx
proxy_set_header Host $http_host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_buffering off;
proxy_read_timeout 3600s;
```

### 1.4 The event stream dies at exactly 60 s

**What it means.** `/ws` and `/ws/terminal` are long-lived upgrades. nginx
defaults to `proxy_read_timeout 60s` and buffers by default, so the stream clumps
and then closes on a schedule — sessions stop updating in the browser while they
keep running in `hc`, which reads as "the app froze".

**Confirm.** The symptom is the interval: it dies at 60 s, every time, and the
browser console shows a closed websocket rather than an error. `curl
http://127.0.0.1:5270/api/health` still answers, so the process is fine.

**Fix.** The two lines above, plus the upgrade pair:

```nginx
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
```

Caddy's equivalent is `reverse_proxy 127.0.0.1:5270` with `flush_interval -1`.

---

## 2. Reading a session

### 2.1 A live terminal with an empty transcript

**What it means.** This is the most common first-run failure, and it is not a bug.
A machine has two independent ssh links: `hc` keeps one master connection
(authenticated once, possibly with a typed password), and the gateway spawns its
own `ssh -o BatchMode=yes <target>` per read. The transcript, the file drawer, the
folder picker and the model list all use the **second** one. `hc machine add` gives
you the first and nothing else.

So the session is real, the terminal attaches, `hc` reports its turns — and there
is no way to read the file pi wrote, because that file lives on the machine.

**Confirm.**

```bash
./doctor.sh --machine machine-a
ssh -o BatchMode=yes machine-a 'echo ok; python3 -V'
```

Three answers, three fixes:

| what you see | meaning | fix |
|---|---|---|
| `machine has no ssh target` in the chat | the registry row's `target` is null | set it in the machine's `settings` tab (or one line in `machines.json`, then restart) |
| `Permission denied (publickey…)`, `Connection timed out`, `Host key verification failed` | a target exists and is wrong | authorise one key, add a `Host` block |
| `python3: not found` (the doctor says "ssh ok but python3 is missing") | the link works, the userland lacks a reader | install `python3` (and `tail`) there |

The recipe — one authorised key, one `Host` block, the three verify commands — is
[`machine-access.md`](./machine-access.md).

**A second, narrower cause:** the machine has a working ssh link but the transcript
read still fails, and the chat shows its empty state — the one that means "nothing
written yet". A brand-new session has no JSONL until pi answers its first message,
and `transcriptFor` answers `not_written_yet` for exactly that. `log_gone` is
different and means the file was there and has been removed — a cleaned `~/.pi`, a
deleted checkout.

### 2.2 `pi` is there but does not run

**What it means.** `pi` is a `#!/usr/bin/env node` shim, and `node` normally comes
from a version manager in an *interactive* profile. A machine can have `pi` on
`PATH` and still fail every session at launch, and the failure is 32 ms after the
start with `/usr/bin/env: node: No such file or directory` (exit 127).

That is why the app has three reasons rather than two, and why it asks **the
machine's own login shell** (`$SHELL`, then zsh, bash, `/usr/bin/bash`, sh; each as
`-lic`) rather than `bash -ic`: on a Mac the login shell is zsh and nvm's `node` is
added by `.zshrc`/`.zprofile`, so a bash answer is a PATH with no node in it.

**Confirm.**

```bash
curl -s http://127.0.0.1:5270/api/health | grep -o '"pi":{[^}]*}'
ssh -o BatchMode=yes machine-a 'command -v pi && pi --version'
ssh -o BatchMode=yes machine-a 'echo $SHELL'   # then ask that shell, with -lic
```

`"reason":"broken"` with an `error` beginning `does not run:` is this case; the
doctor prints the same fact as `pi is there (/path/to/pi) but does not run`.

**Fix.** Put `node` on a PATH a login shell reads on that machine, or reinstall
pi against a node the shim can find. Nothing on the gateway needs restarting: a
failed probe is re-tried every 30 s, so the banner clears by itself.

### 2.3 pi is missing

**What it means.** No `pi` on `PATH`, in `~/.local/bin` or in `~/.bun/bin` on that
machine. `hc` reports programs that are *running*, not what is installed, so no
fleet view can say "install it" — this is the one check that can.

**Confirm.**

```bash
curl -s http://127.0.0.1:5270/api/health | grep -o '"pi":{[^}]*}'    # reason: missing
ssh -o BatchMode=yes machine-a 'command -v pi'
./doctor.sh --machine machine-a          # "pi is not installed — sessions fail spawn_failed"
```

**Fix.** Install it for that user, with node ≥ 22.19 on the machine:

```bash
npm i -g --ignore-scripts @earendil-works/pi-coding-agent
```

The app's own read per machine is `GET /api/pi/audit`, which also reports whether
the `pi-agents` extension is present — a machine can have a working pi and still
not spawn sub-agents, because `agent_spawn` is an extension pi loads from that
machine's own `settings.json`.

### 2.4 `pi.reason: "unreachable"`

**What it means.** `hc` could not ask the machine, so the answer is "I do not
know" — **not** "there is no pi". Kept apart because it is a different afternoon:
the fix is in `hc`'s link, not in the machine's install.

**Confirm.**

```bash
curl -s http://127.0.0.1:5270/api/health | grep -o '"pi":{[^}]*}'
hc machine ls --json
hc server status
```

**Fix.** §4.1. Once `hc` reaches the machine the probe answers properly on its own.

### 2.5 `spawn_failed`

**What it means.** `hc run` could not start the program. Three causes, in order of
likelihood: pi is not installed there (§2.3), the cwd does not exist on that
machine, or the machine is not the one you think. The session row is written
`failed` with the error (`hc run failed: …`) rather than pretending a run began —
a failed row has no transcript and no process to resume, so its one control is a
delete, not a close.

**Confirm.**

```bash
hc ls --all --json | head -c 600
sudo journalctl -u hc-watchtower -n 50 | grep -i 'spawn_failed\|failed'
```

**Fix.** Whatever the error names. A missing cwd is usually a project whose space
was never created on that machine, or a worktree the machine no longer has.

### 2.6 The terminal panel says the attach failed

**What it means.** Two failures with one panel. Before the upgrade, `/ws/terminal`
resolves the session and answers ordinary JSON when it cannot: `404
unknown_session`, `409 session_has_no_terminal`, or `409 session_is_<state>`. After
it, a bridge error sends the reason to the panel and closes with `attach failed`,
so the sentence on screen is the fact and the close reason is not a second one.
A row still saying `running` for a terminal that is gone is the interesting case:
`hc ls` (without `--all`) omits finished terminals, so a settlement has to ask for
`--all`. Reconcile does exactly that, once a minute on the board tick and once at
boot.

**Confirm.**

```bash
hc ls --all --json | head -c 600      # is the terminal there, and in which state
curl -s -u you:pass http://127.0.0.1:5270/api/sessions | head -c 600
```

**Fix.** Wait for the next tick (60 s), or restart the gateway to settle at boot.
A finished agent with a non-zero exit or a signal becomes `failed` with its code —
"exited with code 127 before its first turn" is §2.2 and §2.3, and it is the row
that says so.

---

## 3. The board and the store

### 3.1 `502 store_unreachable`

**What it means.** `WATCHTOWER_STORE=standalone` and the store service is not up, or
`WATCHTOWER_STORE_URL` points somewhere with nothing behind it. The gateway starts
anyway, and this is a per-request 502 rather than a boot failure: every route that
does not read a card works without the store. Sessions, terminals, chat and the
fleet are unaffected.

**The simpler answer:** drop `WATCHTOWER_STORE=standalone` from the env file and
restart. The board is then embedded in the gateway, and there is no service to be
down.

**Confirm.**

```bash
curl -fsS http://127.0.0.1:5281/health
sudo systemctl status @watchtower/store
sudo journalctl -u @watchtower/store -n 60 --no-pager
./doctor.sh                    # "store not answering at …"
```

**Fix.** `./deploy/store/install.sh` installs or repairs the store in one pass —
rsync, unit, restart, then a health check that prints the answer or dies with the
journal. If the store exits at boot, the journal holds one of two refusals: a bind
that is not loopback without `WATCHTOWER_STORE_TOKEN`, or a database it cannot
migrate. Never start a second store to "work around" the first: a second writer for
the same board is worse than none.

### 3.2 `502 contract_mismatch`

**What it means.** The gateway and the store are different builds. The body carries
`expected` and `got`, and the boot line says it in words:

```
  store    CONTRACT MISMATCH — this gateway expects 4, the store at … reports …
```

The contract version is the shape of the card and project reads; it is compared
against the store's `GET /health` at boot and per card read.

**Confirm.**

```bash
curl -fsS http://127.0.0.1:5281/health      # {"ok":true,"contract":4,…}
sudo journalctl -u hc-watchtower | grep -i contract
```

**Fix.** Deploy the gateway and the store together. A gateway from a newer release
against an older store (or the reverse) is the only cause; there is no
compatibility mode, deliberately, because a half-understood card is a card that
moves wrongly.

### 3.3 `409 checkout_busy`

**What it means.** One run per directory. Two agents in one checkout edit the same
files and no later step can untangle it, so a second start is refused and the
refusal names the card holding it: `<cwd> is already being worked in by "<title>" —
one run per checkout`.

**Confirm.** The message is the confirmation; the board's `doing` lane shows the
holder, and the footer of a `ready` card whose checkout is taken offers
`add to queue` instead of `start`.

**Fix.** Wait, queue (`POST /api/tasks/<id>/queue`; a new row appends, and
`PATCH` moves it up the line), or give the card its own **worktree** — the same
repository, a second checkout, its own branch. The board's `worktrees` list cuts
one per card and lists the ones already there.

### 3.4 A machine lists terminals but cannot be started on

**What it means.** `hc` dials a machine that `machines.json` has no row for. The
two facts are different: `hc machine add` makes a machine exist, the registry makes
it one this app can name, start a session on and place a project on. The card is
flagged `register me` and sorted above the machines the core dials, and it draws
no shell button, because a create would resolve the id through the registry and
answer `400 machine_unknown`.

**Confirm.** The machine card's own pill, and:

```bash
curl -s -u you:pass http://127.0.0.1:5270/api/machines/core | head -c 400
```

**Fix.** Register it from that card's `settings` tab: the form is prefilled from
the core (label, the ssh target *this gateway* uses, the board's machine id), and
one write does three things — the registry file, the cache row, then the store's
machine row. A refusal from the board undoes the first two on purpose, because a
machine the board cannot place work on is a half-registration.

---

## 4. The fleet

### 4.1 `hc` answers nothing, or the fleet is empty

**What it means.** No core, a core that is not running, or a binary this process
cannot find. `/api/health` reports `hc.ok: false`; the machines page lists nothing.

**Confirm.**

```bash
hc --version
hc server status
hc machine ls --json
hc ls --all --json | head -c 400
./doctor.sh --verbose          # prints the command behind every check
```

A machine that is not `connected` is listed by the doctor by name, and a registry
row whose `hc` name the core does not dial gets its own line with the
`hc machine add` that would fix it.

**Fix.** Start the core (`hc server start`). Never stop a core to "reset" it: that
ends every terminal on the machine, which includes every running agent. Point
`HC_BIN` at the binary when it is not at `~/.local/bin/hc` — a unit's PATH is not
your login shell's, which is why the units name an absolute path.

### 4.2 Status pills blank, or `finished 24m` never appears

**What it means.** `hc`'s `status` field changed shape. In 0.1.14 it was an object
in `hc ls`; in 0.1.17 it is a bare string there and still an object from `hc get`.
A reader that assumed one shape produced blank pills with no error anywhere, which
is why every reader now goes through `statusOf` / `statusReport`
(`apps/watchtower/server/fleet/hc.ts`) instead of touching the field.

A second, separate fact: `status_ms` and `created_ms` exist **only** on
`hc get`. "Finished 24m" therefore costs one extra call per settled run (cached
15 s), and `hc ls --all` cannot answer "when".

**Confirm.**

```bash
hc --version                                   # want 0.1.17 or newer
hc ls --json | head -c 300                     # status as a string
hc get <terminal> --json | head -c 300         # status as an object, with status_ms
./doctor.sh                                    # warns below 0.1.17: run `hc update`
```

**Fix.** `hc update`. If a newer hc changes the shape again, `statusReport` is the
single place that translates it; nothing else in the app should read the field.

## 5. The process exits at boot

Three refusals, all deliberate, all with a sentence rather than a stack trace. Each
is in the journal because the unit logs to it.

### 5.1 `… is an empty array of machines`

```
watchtower: /home/you/.local/share/watchtower/machines.json is an empty array of machines — name the machines you own, or remove the registry so this gateway derives this host as its only machine
```

An empty registry is an instruction this process will not obey by inventing a
fleet. Either name every machine (`deploy/machines.example.json` is the shape) or
delete the file, and a gateway with no registry derives exactly one machine — this
host. An *unparseable* file is refused for the same reason, and a *missing* one is
ordinary.

### 5.2 `refusing to bind … without credentials`

```
watchtower: refusing to bind 0.0.0.0 without credentials — anyone who can reach this port could start a session on your machines.
```

A warning is not a control. Set `BASIC_AUTH_USER` / `BASIC_AUTH_PASS`, bind
`127.0.0.1`, or — for a genuinely private interface — set
`WATCHTOWER_ALLOW_INSECURE_BIND=1`, which binds and says so loudly at boot. The
store has the mirror of this rule: a non-loopback bind needs
`WATCHTOWER_STORE_TOKEN` on both sides.

### 5.3 `AUTH_SECRET must be at least 32 characters`

A short signing key is a password, so it stops the process instead of signing
weak tokens. Set a longer one, or unset it and let a key be generated at
`<data>/auth-secret` (mode 600) on the next boot. A key file that is too short is
refused the same way, and the fix is to delete it so a new one is generated —
which invalidates every session, like any rotation.

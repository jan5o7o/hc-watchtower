# Operating it

Running it after it is installed: start, stop, logs, backup,
restore, upgrade, credential rotation, and what to do with the disk after a year.

Installation, exposure topologies and the ssh prerequisites are in
[`deployment.md`](./deployment.md); the per-machine ssh recipe is
[`machine-access.md`](./machine-access.md); failure modes are
[`troubleshooting.md`](./troubleshooting.md).

Every example uses placeholders: `you`, `/home/you`, `machine-a`,
`gateway.example.com`.

---

## 0. Which instance am I looking at

One host runs several gateways that serve the same page, so each one can say what
it is. Three things answer it, cheapest first:

| you want | ask |
|---|---|
| which *deployment* is this | the badge in the header — `WATCHTOWER_INSTANCE=stage`, `worktree:<branch>`, `demo`. **No badge means the fleet's own**, which is the one that does not need naming |
| which *build* | `GET /api/health` → `build: { commit, releasedAt }`, or `cat <prefix>/.release-id`. `version` cannot tell two builds of one release apart; the commit can |
| which *board* | `GET /api/health` → `store: { mode, port }`. `embedded` is this process; `standalone` is a service, and the port says which one |

```bash
curl -s http://127.0.0.1:8076/api/health | grep -A2 '"store"'
```

The cache path rides on `/api/health` only for a **direct** request: a request that
came through a proxy gets `db.path: null`, because a path is a deployment detail and
the public demo serves the same route.

## 1. The process, and the board inside it

```
browser ──HTTPS──►  gateway  (Bun, :5270)  ──►  hc      (machines, terminals)
                       │                    └─►  ssh    (its own link, for reads)
                       └── store    packages/store        (projects, cards, runs)
```

| | gateway | store |
|---|---|---|
| unit (template) | `hc-watchtower.service` | `@watchtower/store.service` |
| code | `apps/watchtower/` | `packages/store/` |
| bind | `127.0.0.1:5270` behind a proxy | nothing, unless `WATCHTOWER_STORE=standalone`, then `127.0.0.1:5281` |
| installed by | [`deploy/README.md`](../deploy/README.md) | `deploy/store/install.sh` |
| per host | one or more | exactly one |

The store comes up first and goes down last. A gateway started without a store is
not broken — it serves every page and every terminal — but the project, card and
board reads answer `502 store_unreachable` until the store is there. A second store
is a second writer for the same cards and is never correct.

```bash
sudo systemctl status  hc-watchtower
sudo systemctl restart hc-watchtower
sudo systemctl stop    hc-watchtower

sudo systemctl status  @watchtower/store
sudo systemctl restart @watchtower/store
```

| task | command | note |
|---|---|---|
| start at boot | `sudo systemctl enable --now @watchtower/store`, then the same for `hc-watchtower` | a reboot is not a start unless the unit is enabled, and the store goes first |
| restart the gateway | `sudo systemctl restart hc-watchtower` | closes every live attach; sessions keep running in `hc` |
| new UI build | nothing | `dist` is read per request |
| new server code | `sudo systemctl restart hc-watchtower` | `server/**` is loaded once |
| new store code | `./deploy/store/install.sh` | rsync, unit, restart, health check |

Both units set `KillMode=control-group`: a restart takes every child with it,
which includes the reverse `ssh -R` forwards. That is deliberate — a forward
that outlived its gateway would hold a socket another instance is about to want,
and ssh's `StreamLocalBindUnlink=yes` lets the newest connection take it either
way, so the loser never sees an error.

`Type=simple` plus `Restart=always` means a crash is a three-second gap and a new
line in the journal, not a dead host.

---

## 2. The two SQLite files

| | gateway | store |
|---|---|---|
| path | `$WATCHTOWER_DATA/watchtower.sqlite`, default `~/.local/share/watchtower/` | `$WATCHTOWER_STORE_DB`, and the store installer sets `<prefix>/data/watchtower.sqlite` |
| what it is | a **cache** of what `hc` reports, plus this gateway's own memory | **the truth**: projects, spaces, cards, runs, meta |
| if it is lost | re-derived: machines from the registry, terminals from `hc ls --all` | the board is gone |
| safe to delete | yes, as a reset (§9) | never |

The gateway's file is a cache in the sense that nothing in it can contradict
`hc` for long, and it is not *only* a cache: it also holds the things no other
process knows — the start queue, the custodian log, prompt edits, the worktree
rows, session rows and their recorded usage. Deleting it is a reset, not a
cleanup.

The store runs `journal_mode = WAL` (`packages/store/src/registry.ts`), so
the file you see is not the whole database while the service is up: recent
commits are in `watchtower.sqlite-wal` until a checkpoint. That one fact decides
how to copy it.

Both migrate in place, and migrations are **forward-only**: the store on open
(`migrate()`), the gateway on boot (additive `ensureColumn` plus one legacy drop).
A newer binary can open an older file; an older binary cannot open a newer one.
Back up before any upgrade for that reason alone.

---

## 3. Backup

Back up the store every day you care about the board, and both files before every
upgrade.

### The store — the one that matters

`.backup` is SQLite's own consistent copy; it reads through the WAL and needs no
downtime:

```bash
STORE_DB=/home/you/.local/share/hc-@watchtower/store/data/watchtower.sqlite
mkdir -p /home/you/backups
sqlite3 "$STORE_DB" ".backup '/home/you/backups/store-$(date +%F).sqlite'"
```

A plain `cp` of a running store is not a backup: it takes the `.sqlite` file and
leaves the `-wal` behind, which loses everything committed since the last
checkpoint. If you would rather copy files than use `sqlite3`, stop the store
first:

```bash
sudo systemctl stop @watchtower/store
cp /home/you/.local/share/hc-@watchtower/store/data/watchtower.sqlite* /home/you/backups/
sudo systemctl start @watchtower/store
```

While the store is stopped the gateways still serve: sessions, terminals, chat and
the fleet are unaffected, and only the project/card/board reads answer
`502 store_unreachable`. Keep it to seconds. The `-wal` and `-shm` files belong
with a stopped copy; a backup is the set, or one `.backup` file, never the bare
`.sqlite` on its own.

### The gateway cache and the registry

```bash
WT_DATA=/home/you/.local/share/watchtower
sqlite3 "$WT_DATA/watchtower.sqlite" ".backup '/home/you/backups/gateway-$(date +%F).sqlite'"
cp "$WT_DATA/machines.json" /home/you/backups/
```

`machines.json` is small, hand-editable, and not reproducible: it is the only
record of each machine's ssh target, `store_id` and `hc` name.

### The credential

`/etc/hc-watchtower.env` (mode 600) holds `BASIC_AUTH_USER` / `BASIC_AUTH_PASS`
and possibly `AUTH_SECRET`. Copy it with the same permissions, and keep it out of
whatever archive the database copies go into:

```bash
sudo install -m 600 /etc/hc-watchtower.env /home/you/backups/hc-watchtower.env
```

### Restore

The store:

```bash
sudo systemctl stop @watchtower/store
rm -f /home/you/.local/share/hc-@watchtower/store/data/watchtower.sqlite-wal \
      /home/you/.local/share/hc-@watchtower/store/data/watchtower.sqlite-shm
cp /home/you/backups/store-2026-01-14.sqlite \
   /home/you/.local/share/hc-@watchtower/store/data/watchtower.sqlite
sudo systemctl start @watchtower/store
curl -fsS http://127.0.0.1:5281/health   # only in standalone mode
```

Nothing on the gateway side needs restarting: it reads the store per request, and
its `contract` check runs again on the next boot. The stale `-wal`/`-shm` must go
with the old file, or SQLite replays a journal that belongs to a database the
restored one replaced.

The gateway cache:

```bash
sudo systemctl stop hc-watchtower
cp /home/you/backups/gateway-2026-01-14.sqlite \
   /home/you/.local/share/watchtower/watchtower.sqlite
sudo systemctl start hc-watchtower
```

A restored cache is safe but stale: boot re-seeds the machine rows from the
registry and the first board tick settles sessions from `hc ls --all`. Old
`session_path` binds in a restored cache are re-checked rather than trusted —
`discoverSessionPath` refuses a file another row already owns, which is the check
that exists for exactly this case.

---

## 4. Upgrading

Back up both databases first (§3): the store migrates on open and the gateway on
boot, and both are forward-only.

### Checkout

A git clone with `bun install` run in place:

```bash
cd /home/you/apps/hc-watchtower
git pull
bun install
bun run build
sudo systemctl restart hc-watchtower
```

`bun install` is needed only when `package.json` or the lockfile moved; running it
anyway is harmless, because an install of an unchanged lockfile is a no-op.

### Release

A flat tarball — `server/`, `dist/`, `package.json`, no git and no `node_modules`:

From a checkout on the host that owns the live tree:

```bash
./scripts/release.sh --build           # build, carry the old chunks, exchange
./scripts/release.sh --from DIR        # or a flat release: server/ dist/ package.json
```

`release.sh` stages every entry as `dist.new`, `server.new` and
`package.json.new`, then swaps each into place with
`renameat2(RENAME_EXCHANGE)` — one syscall per entry, so there is no moment when
`dist/` (or its `index.html`) is absent. Before the exchange it hard-links every
hashed asset from the live tree and the retained releases into the new `dist`,
which is what keeps a tab that outlived the deploy loading its own chunks.
`rm -rf dist` followed by an extract is the shape this replaces: for the length
of the copy, every request for the shell, and every lazy route a tab opens,
answers "dist has not been built".

The previous release is kept whole under `<prefix>/.releases/<id>/`. Retention is
`--keep` releases (default 3, including the live one) and `--asset-ttl` days for
an asset no current build references (default 7). The timer in
`deploy/systemd/hc-watchtower-prune.{service,timer}` runs the same prune daily;
install it beside the gateway unit:

```bash
sudo install -m 644 deploy/systemd/hc-watchtower-prune.* /etc/systemd/system/
sudo systemctl enable --now hc-watchtower-prune.timer
```

On a remote gateway, ship the flat tree and a copy of `scripts/release.sh`, then
run it there with `--from DIR --prefix /home/you/apps/hc-watchtower`. The script
refuses to swap if the staged `dist` has no shell, and refuses a filesystem that
cannot `renameat2(RENAME_EXCHANGE)` rather than falling back to a window.

### What needs a restart

| changed | restart |
|---|---|
| `dist/**` (the SPA) | no — `serveStatic` opens the file per request |
| `server/**` | yes |
| `package.json` (release) | yes, and the tarball is the change |
| the store (`packages/store/**`) | yes, and only one store exists to restart |
| `machines.json` | yes for a hand edit — boot reads it; the machine's `settings` tab writes the file and the cache row together, so its edit needs no restart |
| `/etc/hc-watchtower.env` | yes |

The store is a separate unit and a separate upgrade. `deploy/store/install.sh`
rsyncs the tree, rewrites the unit only when its bytes change, restarts only when
the unit or the tree changed, and ends by curling `/health` and printing the
answer. It never touches `data/`.

---

## 5. Rotating the credential

One credential pair gates everything (`BASIC_AUTH_USER` / `BASIC_AUTH_PASS`).
There are no accounts, so a rotation means "everyone logs in again", which
includes every browser you own.

Edit `/etc/hc-watchtower.env` (mode 600, root) with whatever you use for root-owned
files — it is a plain `KEY=value` file — then:

```bash
sudo systemctl restart hc-watchtower
curl -s -u newuser:newpass http://127.0.0.1:5270/api/auth
```

| change | what it invalidates |
|---|---|
| `BASIC_AUTH_PASS` | **every session token.** Each token carries a `ver` claim derived from the password it was issued under, and `authenticate` compares it against the configured one — that is what makes a password change a rotation rather than a new password next time |
| `BASIC_AUTH_USER` | the same, and for a second reason: a token's `sub` must still be the configured user |
| `AUTH_SECRET` (or deleting `<data>/auth-secret`) | every token, because the signature no longer verifies; the file is regenerated on the next boot, and two instances no longer accept each other's cookies |
| `AUTH_SESSION_HOURS` | nothing existing; it applies to tokens issued afterwards |
| `AUTH_ALLOW_BASIC=0` | the header path for scripts only; the login form keeps working |
| removing `BASIC_AUTH_*` | auth itself, and the process then refuses a non-loopback bind (§8) |

Rotation touches nothing else: `hc`'s link, the gateway's ssh keys, the sessions
in the fleet and the board all keep running through a restart.

A token lives `AUTH_SESSION_HOURS` (12 h default, clamped to 1 h … 30 d). Logging
out records the token's `jti` in `session_revoked` and prunes it at `exp`, so
"log out" ends the token and not only the cookie.

---

## 6. Two gateways on one host

Legitimate — a stage instance beside prod, or an evaluation build from a git
worktree — and it has three rules, because two gateways are not as isolated
as they look.

| must differ | why |
|---|---|
| `WATCHTOWER_DATA` | two gateways in one data directory share one SQLite file (two writers) and one `auth-secret` (cookies interchangeable between instances) |
| `PORT` | one listener per port |
| the unit | one unit cannot run two processes |

`WATCHTOWER_INSTANCE=stage` / `prod` / `worktree:<branch>` names the process, and
the shell draws it in the header before the stream state. Unset draws nothing, so
set it whenever more than one instance answers.

What they *share*, on purpose: one board (one `store.sqlite`, or one store service), one `hc` core, and therefore
one fleet. A card created on either is a real card on both, and a session started
from either is a real terminal both can see — a second instance is not a sandbox.

A registry is still the fleet: missing derives this host alone, which is fine; an
empty array is a boot refusal.

---

## 7. Logs

Both units log to the journal (`StandardOutput=journal`, `StandardError=journal`).

```bash
sudo journalctl -u hc-watchtower -n 80 --no-pager
sudo journalctl -u hc-watchtower -f
sudo journalctl -u hc-watchtower --since '30 min ago'
sudo journalctl -u @watchtower/store -n 80 --no-pager
```

### A healthy gateway boot

```
hc-watchtower gateway listening on http://127.0.0.1:5270
  hc      /home/you/.local/bin/hc
  cache   /home/you/.local/share/watchtower/watchtower.sqlite
  static  /home/you/apps/hc-watchtower/dist/client
  auth    session cookie (hs256 jwt, 12h; basic kept for scripts; direct loopback skips it)
  board   tick every 60s — hand-offs, stalled runs, queued starts
  store    contract 4
  pi      /home/you/.local/bin/pi
```

The lines down to `board` are printed on the way up. `store` and `pi` are two
checks fired once the listener is live, so they land a moment later and in either
order. Each of them has a warning instead of its line when it fails, and neither
is a boot failure:

```
  store    cannot check — <reason>
  store    CONTRACT MISMATCH — this gateway expects 4, the store at … reports …
  pi      MISSING — not found on PATH, ~/.local/bin or ~/.bun/bin; sessions cannot be created until it is installed
  pi      cannot check — <hc's error>; sessions will fail if it is not installed
```

A verified `pi` is cached for the life of the process; a failure is re-tried every
30 s, so installing it clears the banner without a restart.

### A healthy store boot

```
  store    embedded at /home/you/.local/share/watchtower/store.sqlite
```

`archived N done cards older than a day` appears after it when the sweep moved
something. The sweep runs once at boot and every `TASK_ARCHIVE_SWEEP_MS` (60 s),
because the store is the single writer and a closed browser or a restarted gateway
must not be what decides whether a card leaves the board. It is a flag, not a
delete: `/archive` reads them back.

### What a refusal looks like

These exit instead of serving, on purpose:

```
watchtower: /home/you/.local/share/watchtower/machines.json is an empty array of machines — name the machines you own, or remove the registry so this gateway derives this host as its only machine
watchtower: refusing to bind 0.0.0.0 without credentials — anyone who can reach this port could start a session on your machines.
@watchtower/store: refusing to bind 0.0.0.0 without a token — this port has no authentication and holds the whole board.
```

A fourth lives earlier: `AUTH_SECRET must be at least 32 characters`. A secret
that is set but short stops the process, because serving sessions that can never
verify is worse than not booting.

---

## 8. A stale tab after a release

A tab that outlived a deploy keeps the build it loaded (the SPA is a graph of
content-hashed chunks under `dist/client/assets/`). The next lazy route it opens
asks for a chunk name the new release does not have.

Two behaviours answer this, and both are needed:

- **the gateway answers 404, not the shell.** `server/staticFiles.ts` splits an
  unresolvable path into two meanings: a route (`/projects/7/board`, no extension,
  not under `assets/`) gets `index.html`, and a file that is not there gets a
  plain 404 with `no-store`. The old blanket fallback answered the shell with a
  200, which the browser reported as `'text/html' is not a valid JavaScript MIME
  type` — a message naming neither the chunk nor the deploy that removed it.
- **the tab reloads once.** `src/lib/preloadRecovery.ts` listens for Vite's own
  `vite:preloadError`, which every route chunk goes through, and calls
  `location.reload()`. The reload fetches the current shell, whose chunk names
  match again. That is the whole fix.

It fixes itself once because the recovery is guarded: a second failure within
`PRELOAD_RECOVERY_WINDOW_MS` (30 s) is not cancelled, so it reaches the router and
a person sees the error page instead of a tab that reloads forever. A working
reload lands well inside the window.

A tab that keeps failing after a reload is not a stale tab — check that `dist`
exists and is the current build (`ls dist/client/index.html`), then
`journalctl -u hc-watchtower -n 20`.

---

## 9. Housekeeping

### What grows

| | grows with | capped by |
|---|---|---|
| gateway `session` rows | every session ever created, one row each; nothing prunes them | nothing — a row is the record of a run and of its session id |
| gateway `custodian_log` | every custodian question | `CUSTODIAN_LOG_KEEP`, 200 per project, pruned on write |
| gateway `queue` / `proposal` | intents, not history | pruned when the card moves on / the claim is released |
| store cards | every card ever written | the archive sweep moves `done` cards off the board after a day; the rows stay |
| store `project_meta` | notes, links, images — image bytes live in the database | 200 notes, 50 links, 24 images per project; 4 MB per image, 2 000 characters per entry description, 20 000 per note |
| pi's transcripts | one JSONL per session, on the machine that ran it | nothing — and that file is where usage and cost are read from |
| worktree directories | one per card run, on the machine that ran it | nothing; removal is a decision |
| the journal | everything both processes print | `journald.conf` (see `man journald.conf`), not this app |

### What can be deleted

- **The gateway cache.** `sudo systemctl stop hc-watchtower && rm
  ~/.local/share/watchtower/watchtower.sqlite && sudo systemctl start
  hc-watchtower`. Boot re-seeds the machine rows from `machines.json`, and the
  first tick settles sessions from `hc ls --all`. You lose: prompt edits (they
  fall back to the shipped defaults), the custodian log, any queued start, the
  worktree rows and the recorded usage. Take a copy first if any of that matters.
- **`dist` and a rebuild**, whenever the shell behaves like an old build.
- **`<data>/stream.sock`**, if an older release left one: the token-stream bridge
  is retired, nothing reads or binds that path, and boot unlinks it.
- **The retired stream extension**, `~/.pi/agent/extensions/herdr-spy-stream.ts`
  and any `*.bak` beside it, on every machine that still has one. Its socket
  (`~/.local/share/herdr-spy/stream.sock`) has had no listener since the bridge
  was retired, so the file is inert — and a pi that already loaded it keeps its
  copy until `/reload` or a restart, not until the file goes.
- **Old backups**, once you have one restore you have actually tested.
- **A worktree**, from the board's `worktrees` list or with `git worktree remove`.
  A dirty one is refused on purpose — it holds the run's only copy of its work.

### What must not be deleted

- **The store database.** It is the board.
- **`machines.json`.** It is the only record of each machine's target, `store_id`
  and `hc` name.
- **`/etc/hc-watchtower.env`.** The credential.
- **`<data>/auth-secret`.** Deleting it is a rotation, not a cleanup: every
  session token stops verifying and a new key is generated on the next boot.
- **A dirty worktree.** See above.
- **pi's JSONL.** A deleted checkout, a rotated log or a retired host takes the
  usage record with it; nothing recomputes it.

### The caps, in one place

Twelve spaces per project. 200 custodian logs per project. 8 MB per dictation
clip. 4 MB per image, 24 images, 50 links, 200 notes per project. Each is a
refusal with its own message, not a silent drop.

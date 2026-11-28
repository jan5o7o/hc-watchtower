# Session identity — one terminal, one id, one transcript

**Why this file exists.** On 2026-11-14 a card's chat showed *another* session's
conversation. The card was "instead of showing *no sessions in this project yet*
put a button to start a new pi session or terminal session there"
(`task_demo0card001`); opening it in the sessions list showed the transcript of
the **git worktree session** — the pi run whose first message was *"I want this
session to be a separate git worktree, make it available at -dev domain with a
special port"*. Nothing was wrong with the chat panel. The **binding** was wrong:
the app had decided that the git-worktree run's pi JSONL belonged to the card's
session, and once written down it was never questioned again.

This document is the rule that replaced the guess, what "unique" now means for a
session, and how to check or repair a gateway that wrote a wrong bind before the
change.

---

## 1. The three identities a session has

A session row (`session` in `server/db.ts`) has three separate identities, and
the bug lived in the seam between them:

| identity | where it lives | lifetime |
|---|---|---|
| the app session's uuid | `session.id` (sqlite `TEXT PRIMARY KEY`) | forever; the row *is* the session |
| the hc terminal | `session.pane_id` — `t8q`, `machine-a-hc/t15` | until the terminal ends (addresses are per-machine and get reused) |
| pi's transcript | `session.session_path` — `<agent dir>/sessions/<cwd slug>/<timestamp>_<id>.jsonl` | the file outlives the terminal; it is the only durable record of what was said |

The uuid is assigned first (before any remote call), the terminal address comes
back from `hc run`, and the transcript path used to be **guessed** afterwards.
A guess can be wrong, and a wrong path is indistinguishable from a right one: the
chat renders whatever file it was given, and the row was never re-checked (it is
only ever bound when `session_path IS NULL`).

Two of them were wrong on prod when this was written (measured at 14:19 local):

```
session 0f7a2c4e (card demo0card001, created 03:28:27Z)
  bound to  …-hc-watchtower-dev--/2026-11-14T04-33-28-657Z_….jsonl   ← the git worktree session
session 990f9178 ("Tweak", created 04:33:28Z)
  bound to  …-hc-watchtower-dev--/2026-11-14T06-10-05-357Z_….jsonl   ← an unrelated third session
```

## 2. What was wrong

The old fallback that found a transcript by cwd and mtime ran this:

```sh
for f in $(ls -t "$root"/*/*.jsonl | head -n 40); do     # newest first
  [ "$(date -r "$f" +%s)" -ge "$since" ] || continue      # written since the row was created
  head -c 4000 "$f" | grep -Eq '"cwd": ?"'"$cwd"'"' || continue
  echo "$f"; exit 0
done
```

That is "the newest file in this folder, written after this session started".
Two sessions in one folder is not an edge case — it is the normal state of a
project's default space (a card's run, a person's own pi, the git-worktree
session, the gateway's evaluation instance all work in the same checkout) — so
"newest" is a fact about who typed last, not about which file is whose. Worse, the
wrong answer was *sticky*: the owner check only refuses a path that another
**row in the same gateway** already holds, so the first row to claim a file kept
it, and the row that actually owned it was then refused (`SELECT id FROM session
WHERE session_path = ?`) and stayed empty forever.

The hc side had a smaller version of the same problem. A terminal name was the
title's slug (`tweak`, `questions`, `review-https-github-com-av-ab43`), which is
not unique in three ways:

* two sessions with one title, or one project default reused next week;
* the same title on **another gateway** — prod, stage and the session instance
  share one fleet and one `hc` core;
* `hc run --name` refuses a name that a live terminal already holds
  (`name_taken`), so a re-used slug is a create that fails for a reason nobody
  can see from the app.

## 3. The rule now

### 3.1 Every pi is told its session id

`createSession` gives pi the row's own uuid:

```ts
await piCommand(machine.hc_name, ['--session-id', id])
```

`pi --session-id <id>` means "use this session id, creating it if it does not
exist", so pi writes

```
~/.pi/agent/sessions/<cwd slug>/<timestamp>_<session.id>.jsonl
```

and the file's **first line** records the same id:

```json
{"type":"session","version":3,"id":"0f7a2c4e-9d31-4b58-8e6a-7c1d5f9b2a48", … ,"cwd":"/home/you/apps/hc-watchtower-dev"}
```

The transcript is therefore *identified*, not inferred — and the app can prove
which file belongs to which session by opening it. `--session-id` exists in pi
1.5.2, which is what this fleet runs (checked on the core's own host and machine-a).
A machine with an older pi falls back to §3.3.

**Terminal sessions are untouched by all of this.** A shell (`kind:'terminal'`,
the split button's *terminal*, `term-…`) has no model and no transcript: it is
never given `--session-id`, `discoverSessionPath` returns null for it by kind, and
`sessionUsage` answers null rather than zero. Its identity is the hc terminal and
nothing else.

### 3.2 The terminal name is assigned

```
wt-<row>-<tag>          e.g.  wt-22-e3w3
```

`server/sessions/name.ts` → `terminalName(seq, tag)`:

* `wt` — this terminal is watchtower's, so `hc ls` says whose it is;
* `<row>` — the session row's own sqlite number (`SELECT rowid FROM session`),
  which is stable across renames and is what a person quotes when they ask about
  a session;
* `<tag>` — four random characters from the OS pool. The row number repeats
  across hosts (prod's row 22 and stage's row 22 are different sessions), so the
  tag is what makes two gateways unable to compose one name.

The title typed in the form is a **label**: it becomes the row's `title` (what
the app lists) and reaches hc as `--label watchtower-session=<title>`. The two
create forms say so while the box is filled (`nameHint()` in
`src/lib/sessionName.ts` shows the shape `wt-22-e3w3`), because a phrase that
looks like a name and is not one reads as a silent rewrite.

One caller still names its own terminal: a **card's run**. `agentNameFor(card)`
(`server/main.ts`) — the card's slug plus the last four of its id — is kept
because the board joins a run started by *another instance* back to its card by
that name (`boardFor`'s `byName`), and hc's `ls` does not report labels. It is
already unique per card; a re-run of one card reuses the name only after the
previous terminal has ended, and `checkout_busy` is what stops two runs of one
card at once.

### 3.3 Finding the file: id first, then the clock

`sessions/discovery.ts` owns the whole rule, and it is pure (the shell script is a
string, the pick is a function of its output — pinned by
`server/sessions/discovery.test.ts`).

1. **By id.** The script first looks for `*/*_<session.id>.jsonl` — the name pi
   was told to write. Exact, one glob, no heuristics.
2. **By header id.** Among the recent files' headers, one whose `id` is this
   session's uuid is this session's, whatever the file is called.
3. **By start time, for rows that predate the id** (and for a machine whose pi
   ignored the flag): the candidate whose header `timestamp` is **closest to the
   row's `created_at`**, in the same cwd, within
   `DISCOVERY_WINDOW_MS` (2 minutes). pi writes the header when it starts, which
   is under a second after the row is written on one machine and a few seconds
   across ssh; the next session in the same folder starts far enough later to be
   told apart. Two candidates equally close are **not** picked: the chat says the
   transcript is not written yet and retries, which is honest, where a coin flip
   is somebody else's conversation under your card.

"Newest" no longer appears in the rule at all.

The rest of the guard rails are unchanged: the terminal must still be live
(a finished run is a history question); attempts are throttled to one per 20 s per
session (the chat polls); and a path another row already holds is refused, which
is now a defence rather than the rule.

## 4. What is bound when

| moment | who writes `session_path` |
|---|---|
| pi starts and writes its first message | `discoverSessionPath`, by §3.3 (the chat polls) |
| a row is closed | the path is kept — it is what `resume` and the archive read afterwards |
| resume | `pi --session <path>`: the same file, a new terminal, a new `wt-…` name |

## 5. Checking a gateway (and repairing one from before the change)

A wrong bind is invisible from the UI, so check the data. This reads the cache
read-only and flags every row whose bound file's header is nowhere near the row's
creation time, or whose file's header cwd is somewhere else:

```bash
DB=~/.local/share/hc-watchtower/watchtower.sqlite   # or -stage, or -session
sqlite3 "file:$DB?mode=ro" \
  "select id, datetime(created_at/1000,'unixepoch'), session_path from session where session_path is not null" \
| while IFS='|' read -r id created path; do
    head -n 1 "$path" 2>/dev/null | python3 -c "
import json,sys,datetime
row = '$id'; created = '$created'
try: h = json.loads(sys.stdin.readline())
except Exception: print(f'{row} ? unreadable {created}'); raise SystemExit
ts = h.get('timestamp','')
delta = '?'
try:
    d = datetime.datetime.fromisoformat(ts.replace('Z','+00:00')).timestamp() - datetime.datetime.fromisoformat(created+'+00:00').timestamp()
    delta = f'{d:+.0f}s'
except Exception: pass
if delta == '?' or abs(float(delta[:-1])) > 120:
    print(f'{row} {delta} header-id={h.get(\"id\")} cwd={h.get(\"cwd\")}')
"
  done
```

Anything printed is a bind to check by hand (an old row whose file is legitimately
far from its creation time — a resume, a long-running session — is fine: compare
the header `id` against the row). To repair, put the right path on the row with a
plain `UPDATE`, oldest owner first inside one transaction, because `session_path`
is `UNIQUE`:

```bash
sqlite3 "$DB" "BEGIN;
  UPDATE session SET session_path = NULL WHERE id = '<row holding the file>';
  UPDATE session SET session_path = '<the file it really owns>' WHERE id = '<its row>';
  UPDATE session SET session_path = '<the file>' WHERE id = '<the row that owns it>';
COMMIT;"
```

Prod's two wrong binds were repaired this way on 2026-11-14 (the card run back to
`2026-11-14T03-28-27-823Z_…`, `Tweak` to `2026-11-14T04-33-28-657Z_…`). No restart
is needed: `getSession` reads the row on every transcript read.

## 6. The pins

* `server/sessions/discovery.test.ts` — the script's branch (id by name, headers
  otherwise), the parser (junk dropped), and the pick: id beats a newer file,
  closest-to-created wins over newest, another cwd is ignored, a tie is not
  guessed, the window's edge is inclusive.
* `src/lib/sessionName.test.ts` — `wt-<row>-<tag>` fits hc's rule
  (`[a-z][a-z0-9_-]{0,31}`), a title cannot leak into it, the tag is cleaned to
  the charset, and the client's hint is silent on an empty box.
* `sessionName.test.ts` also keeps pinning the client's `sessionSlug` copy to the
  gateway's — it is no longer what hc is told, but it is still the default title
  of a session created from a project.

# Machine access — the gateway's own ssh path

**A machine in the fleet has two independent connections, and only one of them is
hc's.** This document is about the other one: the ssh this gateway spawns for
itself, and why every machine needs it before the watchtower can show you
anything but a terminal.

This is a **prerequisite**, not a nicety. `hc machine add` is step one; step two
is letting *this gateway's user* in over ssh.

## The two links

| | who owns it | how it is opened | what it carries |
|---|---|---|---|
| **hc's link** | the hc core on the gateway host | one persistent ssh master per machine (`ssh -M -S /run/user/1000/herdr-core/ssh-… -T deploy@machine-b`), authenticated once when the machine was added | `hc ls`, `hc run --on`, `hc exec --on`, `hc attach`, the terminal stream, `hc kill` |
| **the gateway's link** | the gateway process | one `ssh -o BatchMode=yes -o ConnectTimeout=… <machine.target> <command>` per read, as the gateway's own user | the file drawer, session transcripts, the folder picker, the model catalogue |

They are not interchangeable and neither one implies the other:

- **hc can be in while the gateway is out.** `hc machine add` authenticates
  *once* and keeps a master connection alive for the life of the core — including
  by typing a password, which the gateway can never do. Measured on this fleet: hc
  reached `deploy@machine-b` and ran commands there, while `ssh deploy@machine-b` from
  the same host was `Permission denied (publickey,password,keyboard-interactive)`
  because no local key was authorised on that machine.
- **The gateway can be in while hc is out.** The two use different credentials and
  are checked at different moments: a machine whose core link is flapping still
  serves its drawer, and a machine whose ssh key is missing still starts sessions.

`machine.target` in the registry is the **gateway's** path. The machines page
prefills it from `hc machine ls` (that is right when the two happen to be spelled
the same — `machine-a`, `machine-c`), and it is the one field in the register form that
is about *this host* rather than about the machine.

## What needs the gateway's ssh

| feature | code | what it actually runs |
|---|---|---|
| file drawer — tree, read, write, images | `server/files.ts` (`runRemote`) | `ssh … <target> python3 -c '<script>' <args>`, JSON back |
| chat transcript — the message view | `server/sessions/transcript.ts` | `ssh … <target> tail -n <limit> <session.jsonl>` |
| folder suggestions and cwd browsing | `server/sessions/dirs.ts` | `ssh … <target> python3 -c '<script>' …` |
| model catalogue / `enabledModels` | `server/sessions/models.ts` | `ssh … <target> cat ~/.pi/agent/{settings,models-store}.json` |

## What does not

Everything hc does, which is most of the app: creating pi and terminal sessions,
the live terminal and its keys, status and turn numbers, close/resume/kill, the
transcript *path* (`discoverSessionPath` is one `hc exec`), the pi-agents audit,
home-directory expansion and "is that a directory" checks (`homeOf` /
`isDirectory`), worktrees, and the custodian.

So a machine with no gateway ssh is not a broken machine. It is a machine with a
terminal and no reading — the honest sentence the app shows.

## What a machine without it looks like

- the drawer says **`machine has no ssh target`** when the target is empty, or
  ssh's own refusal (`Permission denied (publickey…)`, `Connection timed out`,
  `Host key verification failed`) when a target is set and wrong;
- the chat's transcript is unreadable — the **terminal** tab still works, so a
  session looks alive with no messages in it;
- the compose form's folder list is empty (typing a path still works: existence
  is checked with `hc exec`);
- the model picker has no catalogue for that machine.

## Three reasons, never collapsed

The app's usual rule, applied here. A failed read can mean three different things,
and each has a different fix:

| what you see | what it means | fix |
|---|---|---|
| `machine has no ssh target` | nobody claimed a path for *this* gateway — the row's `target` is null | set the target (see below) |
| `Permission denied (publickey…)`, `timed out`, `Host key verification failed` | a path exists and is wrong: key not authorised, wrong user, DNS/host key, firewall | fix *that* (usually the key) |
| `python3: not found`, `tail: not found` | the path works; the machine's userland is missing a tool a reader needs | install it there |

## Why `BatchMode=yes` is load-bearing

The gateway's ssh is spawned with no terminal (`stdin: 'ignore'`), so it can
never answer a password prompt — it *must* be a key or an agent. That is why a
`Host` block naming an `IdentityFile` is the shape used here, instead of "it works
for me in my shell" (where an agent or a typed password was doing the work).

## The recipe — five minutes per machine

**1. Authorise one key.** The fleet already shares one:

```bash
cat ~/.ssh/herdr-fleet.pub      # on the gateway host
```

Append that line to `~/.ssh/authorized_keys` **on the machine, as the user the
target names**, then fix the permissions sshd insists on:

```bash
chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys
```

If the core already dials the machine, this can be done through it — the same
edit, without needing the ssh path it is about to create:

```bash
hc exec --on <machine> -- sh -c 'mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh";
  f="$HOME/.ssh/authorized_keys"; touch "$f"; chmod 600 "$f";
  grep -qF "$1" "$f" || printf "%s\n" "$1" >> "$f"' sh "$(cat ~/.ssh/herdr-fleet.pub)"
```

**2. Name it on the gateway host.** One block in `~/.ssh/config`:

```
Host machine-b
  HostName machine-b.example.internal
  User deploy
  IdentityFile ~/.ssh/herdr-fleet
  IdentitiesOnly yes
  BatchMode yes
```

A `Host` pattern matches the **host part only**, so this block serves
`ssh machine-b` *and* `ssh deploy@machine-b` — which matters, because the register form
prefills the core's spelling of the target. `IdentitiesOnly yes` keeps ssh from
offering every key it owns (some sshds refuse after too many).

**3. Check the machine has what a reader needs**: `sh`, `python3` (drawer +
folder picker), `tail` (transcripts), and `~/.pi/agent/settings.json` /
`models-store.json` readable as that user (they are, if pi runs there).

**`pi` itself must run as that user**, and that is not the same question as "the
file is there". pi is a `#!/usr/bin/env node` shim; on a Mac `node` comes from nvm
and only `.zshrc` adds it. So the gateway asks **the machine's own shell** for the
login PATH (`LOGIN_PATH_FN`: `$SHELL`, then zsh, bash, sh) and launches pi with
it — a `bash -ic` answer has no nvm in it on a Mac, which is how a session there
died 32 ms after it began (exit 127) on 2026-11-17. If `pi --version` answers
`env: node: No such file or directory` for that user in *their* shell too, the
machine needs node (or nvm's PATH in a file a login shell reads).

macOS: `/usr/bin/python3` is present when the Command Line Tools are (pi's own
prerequisite). A Debian host may need `apt-get install -y python3`.

**4. Verify with the commands the code runs**, not with `ssh -v`:

```bash
ssh -o BatchMode=yes -o ConnectTimeout=10 deploy@machine-b 'echo ok; python3 -V'
ssh -o BatchMode=yes -o ConnectTimeout=10 deploy@machine-b 'cat ~/.pi/agent/settings.json | head -c 80'
ssh -o BatchMode=yes -o ConnectTimeout=10 deploy@machine-b "python3 -c 'import os,json;print(json.dumps(os.listdir(os.path.expanduser(\"~\"))[:5]))'"
```

**5. Register the machine**, with that target in the form. The target can be
changed later from the machine's `settings` tab (or with a
`PATCH /api/machines/<id>`, which rewrites `machines.json` and the cache row);
removing and re-registering the row would drop its `store_id` mapping.

If you would rather not give the gateway ssh at all, **clear the ssh-target field**
— the drawer then says `machine has no ssh target` instead of a permission error,
and the reading features stay quiet. Sessions still work.

## Not built: reading through hc instead of ssh

`hc exec --on <machine> -- cat/tail` already reaches these machines with no
second credential, and everything a reader needs is text (the drawer's `runRemote`
returns JSON; pictures are the exception, they are base64 anyway). It would make a
machine fully usable from the core link alone.

It is not wired up because the seam is real work in four places, and because ssh
is the more capable path (writes, sizes, binary, and a read that doesn't queue
behind the core's own work). If it ever is, the seams are `runRemote`
(`files.ts`), `capture` (`transcript.ts`), the two `Bun.spawn('ssh', …)` blocks in
`dirs.ts`, and the three `cat` reads in `models.ts` — each one a fallback when
`machine.target` is null, never a replacement.

## Where this is checked in

- the register form's third field is this value (`src/components/RegisterMachine.tsx`),
- the same value is editable in the machine's `settings` tab
  (`src/components/EditMachine.tsx` → `PATCH /api/machines/:id`),
- `machines.json` is what a restart reads (`server/config.ts`, `machineRegistrySource`),
- the "three reasons" table above is the app's own wording in `files.ts`,
  `transcript.ts`, `dirs.ts` and `models.ts`.

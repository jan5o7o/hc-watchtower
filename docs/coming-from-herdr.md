# Coming from herdr

You know the **herdr** multiplexer — the one with a per-user socket under
`~/.config/herdr/`, profiles per ssh hop (`herdr-profile`, `--machine`), panes you
attach to, and a plugin system you install into it (`herdr plugin install
owner/repo`, a `herdr-plugin.toml` manifest, a marketplace topic).

**herdr-core** is the same idea with the dialling moved inside it. Instead of your
terminal client opening an ssh hop to machine-b and asking *that* hop to make a
pane, one **core** owns every machine's connection and every terminal, and clients
talk to the core — locally. The CLI is `hc`.

This page is the translation, and then the two things that will surprise you. It
is written for someone who has never run `hc`.

| | |
|---|---|
| the old multiplexer | *not supported here.* `check:hc` fails the build on its vocabulary (`~/.config/herdr/`, `herdr.sock`, `herdr-profile`, `host_kind: 'herdr'`) |
| herdr-core (`hc`) | the only fleet backend this app drives |
| `herdr-spy` | a different, unrelated thing: a session browser. Not the fleet. |

## The translation

| what you did with herdr | what it is with herdr-core |
|---|---|
| one ssh hop per machine, chosen with a profile | the core holds **one persistent ssh master per machine**; you add one with `hc machine add <host> --name <name> --install` and never choose a hop again |
| every machine had its own session/socket | **one core per user**, several clients may share it; the machines are names it dials (`hc machine ls`) |
| a pane you attach to; it dies when its starter does | a **terminal**, addressed as `<machine>/<address>` (`mini/t7`, `t9y` on the core's own host). Terminals are children of the **core**, so they outlive the process that started them — that is why this app stores an address and never a pid |
| `pane.agent_status_changed` events fed your UI | hc reports a status per terminal — `working · done · idle · blocked · error` — plus a turn counter. This app derives a card's *run* from that on every read, instead of storing it |
| you installed watchtower **into** herdr as a plugin | it is **not** a plugin. It is a service that runs beside the core and drives `hc`. The plugin route was researched in full and then dropped — [`../PLUGIN.md`](../PLUGIN.md), marked "not built", with the three reasons |

## The commands you will actually type

```bash
hc --version
hc --skill                 # the manual for *your* version — the truth over any doc
hc server status           # JSON with a pid = the core is up; otherwise: hc server start
hc machine add <host> --name X --install   # add a machine; copies hc there, starts it
hc machine ls              # what is dialled, and which are connected
hc ls --all                # every terminal: address, cwd, agent, state, turn, status
hc get <address> --json    # one terminal: argv, cwd, state, exit code, timings
hc attach <address>        # the old "attach", unchanged in spirit — ctrl+\ detaches
hc kill <address>          # end its program
hc exec --on <machine> -- <cmd>   # run one command there and print exactly what it wrote
hc events                  # follow changes live (this is what the app's websocket fans out)
```

`hc server start` is the equivalent of whatever started herdr for you. Do not stop
the core casually: every terminal on that machine belongs to it.

## Surprise one: two links per machine, not one

With herdr, one hop did everything. Here a machine has **two independent
connections**, and neither implies the other:

| link | who opens it | what it is for |
|---|---|---|
| the **core's** | `hc machine add` — authenticated once, may have been a typed password | every terminal, every session, `hc exec`, attach |
| the **gateway's** | an `IdentityFile` + `Host` block, `BatchMode=yes`, in `~/.ssh/config` | the file drawer, the transcript reader, the folder picker, the model catalogue |

Get the first and skip the second and you will see the failure this app is famous
for: **a live terminal with an empty chat.** It is not a bug in the terminal; the
reading half of the app has no way in. [`machine-access.md`](./machine-access.md)
is the five-minute recipe.

This app is that second link's reason for existing as a separate process: it reads
files and transcripts as *you*, over ssh, without going through the core.

## Surprise two: there is nothing of yours inside `pi`

You may still have the old pi extension installed — the one that used to tap token
deltas over a unix socket, copied into `~/.pi/agent/extensions/` on each machine.
It was retired: a chat now reads the transcript pi already writes per message, and
the live terminal is the real-time view. **Nothing is installed into pi any more**,
and an old copy is inert — the gateway no longer opens that socket. `pi list` is
still the way to see what a machine really has.

The one thing this app *will* install for you is `pi-agents` (sub-agents), on
request, from the machines page — `pi install npm:pi-agents`.

## If you are migrating a host

1. `hc server status` — is a core already running? Then you are not starting from zero.
2. `hc machine ls` — the machines the core dials. Anything missing:
   `hc machine add <host> --name <name> --install`.
3. Give the gateway its own ssh path per machine ([`machine-access.md`](./machine-access.md)).
4. `./install.sh` (asks six questions, writes nothing until you confirm), then
   `./doctor.sh` — it reports `pi` *running vs merely present*, the missing ssh
   link, and the one store per host.
5. Registry rows are `host_kind: "hc"` with a `hc` name and a `store_id`. There is
   no profile field to fill in, and no socket path to point at.

Words for the nouns above — *terminal, session, card, run, space* — are in
[`glossary.md`](./glossary.md).

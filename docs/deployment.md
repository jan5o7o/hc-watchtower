# Deployment and access

What this app needs, where to put it, and how to reach it. Four topologies, one
recommendation, and the failure that each prerequisite causes when it is missing.

Every example uses placeholders on purpose — `gateway.example.com`, `machine-a`,
`100.64.0.1` (a Tailscale address), `~/projects`. Substitute your own.

Related: [`machine-access.md`](./machine-access.md) is the per-machine ssh recipe
in detail; [`configuration.md`](./configuration.md) is every variable;
[`security.md`](./security.md) is the threat model.

---

## 0. The short version

| your situation | do this | auth |
|---|---|---|
| A laptop or a single server, you are the only user, same machine | run both processes on loopback, no reverse proxy | **off is fine** (it refuses to bind non-loopback without it) |
| A phone, a desktop and a home server that are all on the same private network | put the host on **Tailscale** (or WireGuard) and bind to the tailnet | **on**, even though the network is private |
| Reachable from anywhere, but only through a proxy/CDN | a tunnel or a proxied vhost, **auth on**, Cloudflare Access if you have it — §3C | **on, mandatory** |
| Reachable from the internet | reverse proxy + TLS + **auth on**, and read §5 first — this app runs code on your machines | **on, mandatory** |
| The host has no route to the machines, only the machines can reach out | `ssh -R` from each machine, or run the gateway *on* a machine that can dial | per topology |

**The one rule:** this app hands whoever holds the password the ability to start
a process on any machine in your fleet and type into its terminal. Treat the
credential like an ssh key, because functionally it is one.

---

## 0.5 Install, then check

```bash
./install.sh --dry-run     # every change it would make, and nothing else
./install.sh               # build, env file, unit, start, verify
./doctor.sh                # bun run doctor — nine checks, at any time
```

`install.sh` is boring on purpose. It builds from the lockfile, puts the store on
first (once per host — it refuses to add a second one), writes `machines.json`
from the example if there is none, writes an env file with a generated password
(printed once, mode 600) if there is none, installs the unit when systemd is
available, and then runs the doctor. It never overwrites a registry, an env file
or a database, and `--no-systemd` prints the one line that runs the gateway
instead.

Then the doctor, which is the half that keeps being useful after the install:

Eight checks in the order that names the fault: tools and versions, `hc` and its
own machine list, **the gateway's separate ssh link per machine**, `python3`, `pi`
in the login shell, the bind and the data dir, the store, and the port.

Its two most valuable answers are ones nothing else gives you:

- **"pi is there but does not run"** — `pi` is a `#!/usr/bin/env node` shim and
  node usually comes from nvm or pyenv, which add their `bin` from an
  *interactive* profile. A machine can therefore answer `command -v pi` under a
  login shell and still fail every session at launch. Both this script and the
  gateway use the same ladder — `$SHELL`, zsh, bash, sh, each tried `-lic` then
  `-ic` — so the answer here is the answer a session gets.
- **"ssh refused"** — sessions still run through `hc`, and nothing can be read: a
  live terminal with an empty transcript.

It reads the registry and never opens a database, so it is safe to run against a
live host.

## 1. What the deployment actually is

Two processes, and they are not one:

```
   browser ──HTTPS──► gateway  (Bun, :5270)          ──► hc      (core: machines, terminals)
                        │                             └─► ssh     (its own link, for reads)
                        └── store    packages/store       (projects, cards, runs; its own SQLite)
```

| | gateway | store |
|---|---|---|
| what it is | API + SPA + websocket + session lifecycle | the board: projects, spaces, cards, runs |
| runtime | Bun, **no npm runtime deps** | Bun, `bun:sqlite` |
| default bind | `127.0.0.1:5270` | none; `127.0.0.1:5281` only as a service |
| state | `$WATCHTOWER_DATA/watchtower.sqlite` (a **cache**) | its own sqlite (**the truth** — back this up) |
| per host | one or more (stage, prod, evaluation) | embedded in each; **one service** shared by all, if you run it apart |
| auth | session cookie / Basic | **none** — it trusts the loopback |

The one-page shopping list is [`prerequisites.md`](./prerequisites.md); what
follows is the same list with the *consequences* attached.

### Hard requirements

| | why | symptom when missing |
|---|---|---|
| **Bun ≥ 1.4** | runs both processes | nothing starts |
| **Node ≥ 22.19** | `pi`'s own floor, on every machine that runs an agent — the *build* needs no node (it runs under bun) | pi exits 127 with `env: node: No such file` |
| **`hc`** (herdr-core) on the gateway host, with a running core | the whole fleet layer | `/api/health` says `hc.ok:false`; no machines, no terminals |
| **`pi`** on every machine you want a session on | the agents | session create fails `spawn_failed` |
| **ssh key access** — the gateway's **own** link | files, transcripts, folder picker, model list | **a live terminal with an empty transcript** — the #1 first-run failure |
| **`python3`** on each remote machine | the gateway's read helpers | file drawer empty, transcript never appears |
| **`git`** | worktrees, repo reads, custodian | worktrees unavailable, custodian says it cannot read the checkout |

### Optional

| | what you get |
|---|---|
| `pi-agents` per machine | `agent_spawn` — cards that ask for sub-agents work |
| a provider login per machine | any agent at all |
| `OPENROUTER_API_KEY` (or `STT_ENDPOINT`) | dictation |
| nginx/Caddy + a certificate | TLS, and the `Secure` cookie |

### Ports

| port | who | exposure |
|---|---|---|
| 5270 | gateway | the only port a browser needs |
| 5281 | store, only with `WATCHTOWER_STORE=standalone` | **loopback only, always** |
| 22 | each machine | from the gateway host only |
| 8443/443 | behind a proxy, if you use one | per topology |

---

## 2. A machine has up to three links, and they are independent

(A machine also has up to **four names** — registry id, store id, core name, ssh
target. [`glossary.md`](./glossary.md) has the table; they are allowed to be
different strings, which is why sessions and projects can name one host two ways.)


This is the single most misunderstood part of the setup, so it is worth saying
three times: **`hc machine add` does not give the gateway access to a machine.**

| link | who owns it | authenticated how | what it powers |
|---|---|---|---|
| **hc's link** | the hc core | one persistent ssh master, once, **possibly with a typed password** | `hc ls`, `hc run --on`, `hc attach`, the terminal stream, `hc kill` |
| **the gateway's link** | the gateway, per read | `ssh -o BatchMode=yes <target>` as its own user, **key only, no prompt** | the file drawer, transcripts (discovery), the folder picker, the model list, worktrees, the custodian |

A machine with (1) and not (2) is fully usable — terminals, chat over `hc`, the
board — and *cannot be read*: the chat shows the terminal but no messages. That
is why the checklist has a `doctor` step that runs exactly this probe.

---

## 3. Exposure: pick a topology

### A. Loopback only — a laptop, or one server you sit at

```bash
WATCHTOWER_DATA=~/.local/share/watchtower bun run serve   # 127.0.0.1:5270
```

No proxy, no auth, no certificate. The app refuses to bind a non-loopback
interface while auth is off, so this is safe by construction. Reaching it from a
phone means `ssh -L 5270:127.0.0.1:5270 you@host` — which is also the safest way
to use it remotely. If the phone is on your tailnet, [`tailscale.md`](./tailscale.md)
is the same thing without the tunnel.

### B. Private overlay network — **recommended**

Put the host (and the devices you use) on **Tailscale** (or WireGuard, or a
LAN/VPN you already trust), and bind to that interface. The whole home-machine +
phone walkthrough is [`tailscale.md`](./tailscale.md): the bind, `tailscale serve`
for a real certificate, the origin rule that makes writes 403, and what a phone
gets in the terminal.

```bash
HOST=0.0.0.0            # or the tailnet address
BASIC_AUTH_USER=me
BASIC_AUTH_PASS=<long random>
```

What that buys you:

- **No port forward, no public surface.** The device list is the allow-list.
- **A name that resolves only on your devices** — a split-DNS entry pointing at
  the tailnet address, so a device that is *not* on the tailnet gets nothing
  (and not a Cloudflare challenge page that looks like an outage).
- **A real certificate** if you want one: `certbot --webroot`, or Tailscale's
  own certs. Without TLS the session cookie is not marked `Secure`, so keep it
  on loopback or behind a proxy that terminates TLS.

Two traps, both measured:

- **The vhost must allow the tailnet ranges** (`100.64.0.0/10`, and the IPv6
  `fd7a:115c:a1e0::/48`), not `127.0.0.1` only — and the *error* page needs its
  own `allow all`, or the internal redirect is refused by the same `deny`.
- **`Host $http_host`, not `$host`**, in nginx. The port is part of the origin
  the browser sends for a write, and a vhost that strips it makes every write
  look cross-site.

### C. Behind a proxy service (Cloudflare, or the same shape elsewhere)

There is no public listener of yours, and one name in front of everything. This is
the shape people reach for when they want the app from a café, a phone on mobile
data, or a laptop that is not on the tailnet — and it is also the shape where a
mistake exposes remote code execution to the internet, so read the four lines at
the end of this section even if you skip the rest.

**Two ways to wire it.** Both keep the gateway on loopback and the **store** on
`:5281` where it belongs.

| | what it needs from you | what it looks like |
|---|---|---|
| **a tunnel** (`cloudflared tunnel run`) | no inbound port, no certificate, one config file with an `ingress:` rule per hostname | `https://<host>` → the edge → the tunnel → `http://localhost:5270` |
| **proxied DNS** (orange cloud) | port 443 (or 80) open, and either a Cloudflare Origin CA certificate or a real one | `https://<host>` → the edge → your `:443` → `127.0.0.1:5270` |

A tunnel is the better of the two: nothing to scan, nothing to patch, no
certificate to renew. Proxied DNS is what you already have if nginx is serving
other names on this box, and the two can coexist per hostname.

```yaml
# ~/.cloudflared/config.yml — a tunnel, one hostname
tunnel: <uuid>
credentials-file: /etc/cloudflared/<uuid>.json
ingress:
  - hostname: <host>
    service: http://localhost:5270     # the gateway, not the store, and not 0.0.0.0
  - service: http_status:404           # anything else is a 404, not a route
```

```nginx
# the same thing as a proxied vhost, when nginx is already there
server {
    listen 443 ssl;
    http2 on;
    server_name <host>;

    # Cloudflare terminates TLS; this hop is plain http. Only Cloudflare should
    # be able to talk to it (see "lock it to specific addresses", below).
    real_ip_header CF-Connecting-IP;
    set_real_ip_from 0.0.0.0/0;          # Cloudflare's ranges change; the gate is the firewall

    client_max_body_size 8M;              # the file drawer and images; see the note below

    location / {
        proxy_pass http://127.0.0.1:5270;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $http_host;             # the public name and port, exactly
        proxy_set_header X-Forwarded-Proto https;     # Cloudflare's hop arrived as http
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }
}
```

**The four lines that are load-bearing** (the same four as
[`deploy/nginx/hc-watchtower.conf`](../deploy/nginx/hc-watchtower.conf), said a
second way for people who arrived here first):

- **`Host` must be what the browser typed.** Every write is same-origin checked:
  the `Origin` header's host is compared with `Host`, and a proxy that rewrites it
  (`$host` silently drops a port) makes every POST/PATCH/DELETE a 403 that looks
  like a bug. `$http_host`, not `$host`.
- **`X-Forwarded-Proto: https` is what marks the cookie `Secure`.** The browser
  talks TLS to Cloudflare; your origin sees plain http. Without the header the
  session cookie is issued without `Secure` — so it survives a downgrade that
  nobody intended.
- **`proxy_buffering off`.** The event stream is long-lived NDJSON; buffered, it
  arrives in clumps and looks like a frozen board.
- **A long `proxy_read_timeout`.** nginx's default is 60 s and that is exactly when
  the stream dies. Websockets need the `Upgrade`/`Connection` pair as well;
  Cloudflare passes them, and it drops idle websockets, which the board survives
  because it re-reads state instead of relying on event continuity.

**Real IP first, allow-list second.** If you also restrict access by address (the
next section), the order matters: with a CDN in front, every request arrives from
a Cloudflare edge address, so an `allow` list of *your* addresses refuses
everybody. Restore the visitor first (`real_ip_header CF-Connecting-IP` plus
`set_real_ip_from` the Cloudflare ranges), then allow-list. Measured on this
project's own host: proxied and not restored, every visitor — tailnet or not —
gets 403.

**Cloudflare Access is the real front door.** Put a Zero Trust application in front
of the hostname and the app's own login becomes a second door rather than the only
one: Google/GitHub/one-time-PIN at the edge, then `BASIC_AUTH_USER`/`PASS` at the
gateway. Scripts get a **service token** (`CF-Access-Client-Id` /
`CF-Access-Client-Secret`) instead of a password, which is also when
`AUTH_ALLOW_BASIC=0` becomes worth setting — it drops the Basic header path and
leaves the cookie flow.

**Sizes and certificates.** The drawer uploads images, so `client_max_body_size`
is a limit someone will hit: the app itself does not cap it, the proxy does, and
Cloudflare's edge caps at 100 MB whatever you write. For TLS, either let Cloudflare
terminate (a tunnel, or an Origin CA certificate on 443 — trusted by Cloudflare and
by nothing else) or keep a real certificate: HTTP-01 over
`/.well-known/acme-challenge/` still validates through a proxied record, even with
Always Use HTTPS on.

**What you are trusting.** TLS terminates at the edge, so the proxy can read
everything that crosses it: terminal keystrokes, transcripts, file contents. That
is the honest trade for "reachable from anywhere without a VPN", and it is why the
overlay-network shape above is still the recommendation for a home machine that
only you use.

**The variant this project actually runs**, worth copying if you have a tailnet:
Cloudflare for DNS and a real certificate only — the record is **DNS-only** (grey
cloud) — and the vhost allows the tailnet ranges and refuses everything else, with
a 403 page that says "turn Tailscale on". Public DNS, private reach, no edge in
the data path.

Verify from outside the network:

```bash
curl -sI https://<host>/ | head -3                        # 200, and a CF-Ray header
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/api/health   # 401 without a session
curl -sI -X POST https://<host>/api/auth/login | grep -i set-cookie   # ...; Secure
```

### D. Lock it to specific addresses

An allow-list is a second gate, not a replacement for the password — but it is
cheap, and it stops the scanner noise before it reaches the login form.

**nginx**, one name only (the gate belongs to a hostname, not to a port that other
vhosts share):

```nginx
allow 127.0.0.1;
allow 100.64.0.0/10;          # the tailnet, IPv4
allow fd7a:115c:a1e0::/48;    # the tailnet, IPv6
deny  all;

# and say so, instead of nginx's bare 403: the reader is usually a phone with the
# VPN switched off, and the fix is one toggle.
error_page 403 =403 /__private.html;
location = /__private.html {
    internal;
    allow all;                # required: the internal redirect inherits the deny
    root /var/www/html;
}
```

**A firewall**, when you would rather the port did not answer at all:

```bash
# only the tailnet may open 5270, whatever nginx says
ufw allow in on tailscale0 to any port 5270
ufw deny 5270
```

Three things that make an allow-list feel broken:

- **residential addresses move.** A home IP that changes weekly will lock you out;
  this is why an overlay network beats an IP list for a home machine.
- **IPv6.** A v4-only rule silently ignores a phone on a v6-first mobile network —
  the request is denied or, worse, allowed by a default you forgot.
- **a proxy in front** hides the visitor's address (see "real IP first", above).

And the review question worth asking once a year: an address list answers *where
from*, never *who*. The credential still does that.

### E. Two gateways on one host

Legitimate (stage + prod, or an evaluation build from a git worktree). Rules:

- **One board.** Any number of gateways, one `store.sqlite` or one store service. A second service is a second
  writer for the same cards.
- **One `hc` core per user.** Sessions started from either are real terminals in
  the same fleet.
- **Separate data dirs** (`WATCHTOWER_DATA`), separate ports, separate units.
- Name them, so the header says which one you are looking at:
  `WATCHTOWER_INSTANCE=stage` / `prod` / `worktree:<branch>`.

---

## 4. Auth

One credential, one operator. There are no accounts, no roles, no audit log.

| | |
|---|---|
| browser | `POST /api/login` → `Set-Cookie: watchtower_session=<HS256 JWT>`, `HttpOnly`, `SameSite=Lax`, `Secure` when the proxy says https |
| scripts | HTTP Basic with the same pair (`AUTH_ALLOW_BASIC=0` turns it off) |
| lifetime | `AUTH_SESSION_HOURS`, 12 h default |
| logout | revokes the token's `jti` (a JWT cannot be un-issued) |
| **rotation** | changing `BASIC_AUTH_PASS` (or the user) invalidates **every** token — the token carries a tag of the password it was issued under |
| signing key | `AUTH_SECRET`, or generated once at `<data>/auth-secret` (mode 600) |
| CSRF | cookie writes from another origin are refused; login accepts JSON only |
| brute force | 8 failures / 10 min per forwarded client, then 429 |

**When auth is off** (`BASIC_AUTH_*` unset) the gateway **refuses to start** on a
non-loopback `HOST` — this process starts terminals that run code on every machine
in the fleet, and a warning is not a control. There is exactly one exception:

```bash
WATCHTOWER_ALLOW_INSECURE_BIND=1   # a container publishing 0.0.0.0 on a private
                                   # network; it is printed at boot, loudly
```

The store follows the same rule from the other side: on loopback it asks for
nothing, and a non-loopback bind requires `WATCHTOWER_STORE_TOKEN` on both
processes, compared in constant time. Set it and a split-host topology is safe;
leave it out and the store refuses to start.

**What the credential grants**, stated plainly: start an agent in any checkout on
any machine in the fleet, read any file inside those checkouts, type into any
terminal, and edit the prompts that are sent to those agents. There is no
confirmation step and no undo on a write.

---

## 5. SSH, done properly

The gateway must never be able to prompt, so its key has to work without one.

```sshconfig
# ~/.ssh/config on the gateway host, for the user the service runs as
Host machine-a
  HostName machine-a.example.internal
  User deploy
  IdentityFile ~/.ssh/hc-watchtower-fleet
  IdentitiesOnly yes
  BatchMode yes
  ConnectTimeout 10
  StrictHostKeyChecking accept-new
```

```bash
# ~/.ssh/hc-watchtower-fleet, generated for this purpose only
ssh-keygen -t ed25519 -N '' -C 'gateway@example' -f ~/.ssh/hc-watchtower-fleet
```

And on the machine, restrict what that key may do:

```
# ~/.ssh/authorized_keys on machine-a
from="100.64.0.1",no-agent-forwarding,no-port-forwarding,no-pty \
  ssh-ed25519 AAAA… gateway@example
```

Three details that cost real time:

- **No passphrase, or a persistent agent.** `BatchMode=yes` means "fail instead
  of prompting", so an encrypted key that is not loaded is a key that does not
  work — and under systemd there is no session to unlock it.
- **The login shell, not bash.** `pi` is a `#!/usr/bin/env node` shim and node
  usually comes from nvm in an *interactive* profile. The gateway therefore asks
  the machine's own shell (`$SHELL`, then zsh/bash/sh) for `command -v pi` — on a
  Mac, a bash answer is a PATH with no node in it.
- **`python3` is a hard requirement on remotes**, and its absence is silent.

Verify, in this order:

```bash
ssh -o BatchMode=yes machine-a 'echo ok; python3 -V'                  # link + python3
ssh -o BatchMode=yes machine-a 'command -v pi && pi --version'        # pi, in the login shell
hc machine ls --json | jq '.machines[] | {name, state}'               # hc's own link
```

### Failure table

| symptom | cause |
|---|---|
| live terminal, empty transcript, no file drawer | the gateway's link is missing (no key, or sshd refused) |
| `/api/health` `pi.reason: "broken"` | pi is there but does not run — node is not on the shell the gateway uses |
| `pi.reason: "unreachable"` | hc could not ask the machine — a different fact, not "no pi" |
| file reads fail, `command not found` | `python3` missing |
| `spawn_failed` on create | pi absent, or the cwd does not exist on that machine |
| terminal attaches, chat silent, and the machine is remote | the gateway's own ssh link is missing, so no transcript can be discovered — per finished message once it works |

---

## 6. A reverse proxy, if you use one

§3C is the version behind a CDN or tunnel (the extra `Host`,
`X-Forwarded-Proto`, real-IP and body-size details). The minimum that works, for a
proxy that terminates TLS itself:

```nginx
location / {
  proxy_pass http://127.0.0.1:5270;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $http_host;              # keeps the port → CSRF check
  proxy_set_header X-Forwarded-Proto $scheme;    # makes the cookie Secure
  proxy_read_timeout 3600s;                      # the event stream is long-lived
  proxy_buffering off;                           # without it the stream clumps, dies at 60 s
}
```

Caddy: `reverse_proxy 127.0.0.1:5270` plus `flush_interval -1` for the stream.

---

## 7. The store

- **One per host** when it runs apart: installed once, shared by every gateway, its
  own unit, its own data directory, `127.0.0.1:5281`. Embedded (the default), it is
  `$WATCHTOWER_DATA/store.sqlite` and there is nothing to install.
- **No user model.** It is trusted because of where it is, and the bind is
  enforced: a non-loopback address needs `WATCHTOWER_STORE_TOKEN`, which the
  gateway then sends as `Authorization: Bearer …` on every request.
- **Back it up.** `projects`, `spaces`, `cards` and `runs` live only here. The
  gateway's sqlite is a cache and can be deleted; the store's cannot.
- **It migrates on open.** Migrations are forward-only — back up before upgrade.

---

## 8. Sizing, limits, housekeeping

| | |
|---|---|
| memory | gateway ~80–150 MB; each attached terminal adds a websocket, not a process |
| disk | the two SQLites; the gateway cache grows with terminals and is prunable, the store grows with cards |
| terminals | one hc terminal per live session; `hc ls --all` lists finished ones |
| logs | pi's JSONL per session on the machine that ran it — that is also where usage/cost is read from; deleting it deletes the record |
| caps | 12 spaces per project, 200 custodian logs per project, 8 MB per dictation clip, 4 MB per image, 24 images / 50 links / 200 notes per project |

---

## 9. Going live — the twelve things that actually matter

1. `hc` core running, `hc machine ls` shows every machine `connected`.
2. `hc machine add` **and** your own ssh key on each machine (two links, §2).
3. `python3` on every remote; `pi` on every machine that should run agents.
4. A provider login per machine — the gateway cannot log in for you.
5. `machines.json` names every machine explicitly. (An empty registry is a boot
   failure, by design.)
6. A `store_id` per machine, or projects cannot be placed on it.
7. Store up and `GET /api/health` reporting `contract 4`.
8. `AUTH_SECRET` set (or generated) and `BASIC_AUTH_*` set before any non-loopback bind.
9. TLS, if reachable from anything but loopback.
10. Back up the **store** database, and know where the gateway cache is.
11. `sudo systemctl status <gateway>` after a reboot — the unit, not a shell.

---

## 10. What this is not

Single operator, one credential. No multi-tenancy, no accounts, no audit trail.
Linux and macOS for the gateway; Windows is untested. Not a sandbox: an agent runs
with the service user's permissions. Not a scheduler: a queue per checkout that
appends FIFO and is reordered by hand, no cron, no quotas.

---

## Appendix: one host, end to end

The shape this project actually runs, with the private details replaced by
placeholders. Read it as a checklist for a **single host behind its own nginx,
reachable only from the tailnet**, which is the topology §3B describes and the one
with the fewest moving parts. `<host>` is a public name; `<tailnet-ip>` is the
host's own overlay address.

```
browser (tailnet device)  ──►  <host>:443  ──►  nginx  ──►  127.0.0.1:8076
                                                    ├── store   in-process (store.sqlite)
                                                    └── hc core ──► machines
```

**1 · DNS, twice.** A public **A record** for `<host>` pointing at the host — used
only to prove ownership and to issue a certificate, so it can stay **DNS-only**
(grey cloud). Then, on tailnet devices only, *Split DNS*: `<host>` →
`<tailnet-ip>`, answered by the resolver on that address. A device that is not on
the tailnet gets the public address, which the vhost will refuse.

> One thing to be honest about in this shape: **port 443 is open to the internet**,
> and the allow-list is the only thing keeping it private. If that is not
> acceptable, either close 443 in the firewall (and use a tunnel, §3C) or accept
> that the gate is one `deny all` deep.

**2 · A real certificate**, from Let's Encrypt over the ACME webroot — not an
Origin CA certificate, because the people connecting are browsers on the tailnet,
not Cloudflare's edge:

```bash
sudo certbot certonly --webroot -w /var/www/html -d <host> --deploy-hook 'systemctl reload nginx'
```

**3 · The unit**, `deploy/systemd/hc-watchtower.service`, with the env file:

```ini
# /etc/hc-watchtower.env  (mode 600, root)
BASIC_AUTH_USER=<you>
BASIC_AUTH_PASS=<32+ random characters>
HOST=127.0.0.1          # nginx is the only listener
PORT=8076
WATCHTOWER_DATA=/home/<you>/.local/share/hc-watchtower
WATCHTOWER_MACHINES=/home/<you>/.local/share/hc-watchtower/machines.json
WATCHTOWER_STORE=standalone
WATCHTOWER_STORE_URL=http://127.0.0.1:5281
WATCHTOWER_INSTANCE=prod
```

**4 · The vhost** — the whole of it below the boilerplate, with the four reasons
in comments. This is the "private reach" variant: a gate on the tailnet ranges,
and a 403 page that tells a phone what to do.

```nginx
server {
    server_name <host>;
    listen 443 ssl http2;
    listen [::]:443 ssl http2;

    ssl_certificate     /etc/letsencrypt/live/<host>/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/<host>/privkey.pem;

    client_max_body_size 8M;

    # The gate: the tailnet, and nothing else. Enforced here rather than in the
    # firewall because :443 is shared with every other vhost on this host.
    allow 127.0.0.1;
    allow 100.64.0.0/10;          # the overlay, IPv4
    allow fd7a:115c:a1e0::/48;    # the overlay, IPv6
    deny  all;

    # Say why, instead of nginx's bare 403 — the reader is nearly always a phone
    # with the VPN off, and the fix is one toggle. `allow all` inside is required:
    # the internal redirect inherits the deny above.
    error_page 403 =403 /__private.html;
    location = /__private.html {
        internal;
        allow all;
        root /var/www/html;
    }

    location / {
        proxy_pass http://127.0.0.1:8076;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $http_host;           # the port is part of the origin
        proxy_set_header X-Forwarded-Proto https;   # the cookie is Secure because of this
        proxy_set_header X-Real-IP $remote_addr;
        proxy_buffering off;                        # the event stream
        proxy_cache off;
        proxy_read_timeout 3600s;                   # the stream, again
    }
}

server {
    listen 80;
    server_name <host>;

    # ACME only. Deliberately outside the allow-list and on :80: the CA validates
    # from wherever it likes, and this location serves nothing but challenge files.
    location /.well-known/acme-challenge/ {
        root /var/www/html;
        try_files $uri =404;
    }

    location / { return 301 https://$host$request_uri; }
}
```

**5 · A release, swappable without a window.**

```bash
./scripts/release.sh --build --restart     # renameat2 swap of dist/ and server/
```

`dist` is read per request, so a UI-only change needs no restart; a `server/**`
change does. The previous release stays whole under `<prefix>/.releases/`, which is
the rollback.

**6 · Verify, in this order** — each one catches a class of mistake the previous
cannot:

```bash
curl -fsS http://127.0.0.1:8076/api/health                 # the gateway, no proxy
curl -sI https://<host>/ | head -3                         # TLS and the vhost
curl -s -o /dev/null -w '%{http_code}
' https://<host>/api/health   # 200 only from the tailnet
curl -sI -X POST https://<host>/api/auth/login | grep -i set-cookie  # ...; Secure
systemctl status hc-watchtower @watchtower/store             # survives a reboot
./doctor.sh                                                # the whole checklist
```

The failure this catches and nothing else does: **a 200 from a device that is not
on the tailnet.** That means the record went orange (proxied) or the allow-list was
lost — either way the app is on the public internet, and §3C is what to read next
about putting a proxy in front deliberately.


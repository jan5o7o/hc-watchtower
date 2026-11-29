# Tailscale: a machine at home, your phone anywhere

The shape this page is for: **one machine at home runs everything** — the gateway,
the store, the `hc` core and the agents — and **your phone is a browser on the same
tailnet**. No port forward, no public surface, no certificate authority to wrangle
unless you want a real one.

```
   phone (Tailscale)  ──WireGuard──►  home machine (Tailscale)
        Safari/Chrome                   gateway 127.0.0.1:5270
                                        store    127.0.0.1:5281
                                        hc core ──► the machines that run pi
```

Tailscale's device list *is* the allow-list, and that is the whole security model
you need for a home box. It is also the reason not to enable Funnel: that turns
this into the public-internet shape, whose only front door is a login form.

## 1 · Put both ends on the tailnet

On the home machine, and on the phone (the app, signed into the same tailnet):

```bash
# home machine
tailscale up
tailscale status            # both devices listed, phone says "idle" or "active"
tailscale ip -4             # 100.x.y.z — the address the gateway will bind
tailscale status --json | grep -m1 DNSName   # host.tailnet.ts.net — the name to open
```

MagicDNS gives you `host.tailnet.ts.net`. Either the name or the `100.x` address
works — the origin rule in §5 only asks that you pick one and stay with it. The
name is the better choice: it survives a re-addressed tailnet, and it is easier to
type on a phone.

## 2 · Install, and answer "who may reach it?" with the tailnet

```bash
./install.sh
```

Question four is the one that matters here:

```
  Who may reach it?
    1) this machine only (loopback, no password)
    2) this private network (bind an address and require a password)
    [1] 2
  Which address should it bind?
    [100.x.y.z]
```

It offers your tailnet address because `tailscale ip -4` answers — accept it. That
is a *precise* bind: only the tailnet interface, not the LAN. The trade is that if
this device is ever re-addressed on the tailnet (re-auth, a new key), the gateway
fails to bind at boot rather than quietly listening somewhere else — a loud failure
that `./doctor.sh` names. It writes into `/etc/hc-watchtower.env`:

```
BASIC_AUTH_USER=you
BASIC_AUTH_PASS=<generated, printed once>
HOST=100.x.y.z
PORT=5270
```

Two facts about that choice:

- **Auth is not optional off loopback.** The gateway refuses to start a
  non-loopback bind with no credential; that refusal is the guard, not a bug.
  Binding to the tailnet address is still "reachable by something that is not this
  process", which is exactly what the guard asks about.
- **`BASIC_AUTH_USER`/`PASS` are what the phone will type once.** The browser then
  holds an `HttpOnly` JWT cookie for 12 hours (`SESSION_COOKIE`), so it is a login,
  not a password per page.

If you would rather keep the gateway on loopback and put Tailscale's own TLS in
front, read §4 first — that is the nicer shape.

## 3 · Open it on the phone

```
http://host.tailnet.ts.net:5270
```

Or by address, `http://100.x.y.z:5270` — pick **one** spelling and stay with it
(§5 explains why).

What a phone gets that is worth knowing before you try:

- **the terminal has a mobile key bar** (`^C · esc · tab · ⇧tab · ↑ ↓ ← → · home ·
  end · pgup · pgdn · del · ^D · ^L · ^R`, plus sticky `ctrl`/`alt` you arm and then
  apply to a letter), because a soft keyboard has none of them;
- **runs do not depend on the phone.** Terminals are children of the `hc` core, so
  closing Safari, losing signal or switching to Wi-Fi does not stop an agent. Come
  back and the transcript is whole;
- **the live stream reconnects.** The board re-reads state rather than replaying
  events, so a tunnel that slept for ten minutes loses nothing but the time.

## 4 · A real certificate (optional, and the better shape)

`tailscale serve` terminates TLS with a certificate for your `.ts.net` name and
forwards to loopback — which means the gateway can go back to binding `127.0.0.1`:

```bash
sudo tailscale serve --bg 5270       # HTTPS on 443 → 127.0.0.1:5270, cert obtained for you
tailscale serve status               # what it is actually serving, and on which name
```

(Checked against `tailscale serve --help` on 1.104: a bare port is HTTPS on 443,
which is the default mode; `--https=PORT` picks another port, and
`tailscale serve reset` takes it all down.)

Then in the env file, keep `HOST=127.0.0.1` (or unset it) and use:

```
https://host.tailnet.ts.net/
```

Why this is better than §2:

- the session cookie becomes `Secure`, because the request arrives over TLS;
- the only listener is loopback, so nothing on the LAN can reach it;
- no port in the URL to remember.

`tailscale serve` proxies websockets, so `/ws` and `/ws/terminal` work. **Do not**
use `tailscale funnel` here: `serve` keeps it on the tailnet, `funnel` publishes it
to the internet.

Update the app later as usual — `scripts/release.sh --build` swaps `dist` and
`server` under the proxy without touching Tailscale.

## 5 · The one rule that bites: the origin must match the host

Every write is same-origin checked (`crossSiteWrite`): the browser's `Origin` must
equal the `Host` header. So:

| you open | you click a button | result |
|---|---|---|
| `http://host.tailnet.ts.net:5270` | same origin | ✓ write accepted |
| `http://100.x.y.z:5270` | same origin | ✓ write accepted |
| the page on the **name**, a link/bookmark on the **IP** | origin ≠ host | ✗ **403** |

Nothing is broken in that case — the request really is cross-origin by the
browser's own definition. Pick the MagicDNS name (it survives a re-addressed
tailnet, an IP does not), bookmark that, and use it everywhere. The same rule is
why a reverse proxy must pass the port through (`Host $http_host`, not `$host`):
strip it and every write looks cross-site.

## 6 · Where things live, and what not to expose

| | |
|---|---|
| gateway | `HOST=100.x.y.z` (or loopback behind `tailscale serve`) · `:5270` |
| **store** | `127.0.0.1:5281` — **loopback only, always.** It has no authentication of its own, and a card's `sessionId` is a lever on a live agent |
| registry | `~/.local/share/watchtower/machines.json` (or wherever `WATCHTOWER_DATA` points) |
| the core | `hc server status`. One per user; every terminal on that machine belongs to it |

Tailnet ACLs are worth ten minutes if the tailnet has more than your own devices:
the app's reachability is what the ACL for `tcp:5270` says, and nothing else.

## 7 · Troubleshooting

| symptom | what it is |
|---|---|
| phone shows a spinner, then nothing | the two devices are not both up: `tailscale status` on the home machine, and the phone's Tailscale toggle |
| `connection refused` from the phone but fine on the host | the gateway is bound to `127.0.0.1`: `ss -ltnp \| grep 5270` (`lsof -nP -iTCP:5270` on macOS), then set `HOST` to the tailnet address or put `tailscale serve` in front |
| `refusing to bind … without a credential` at boot | `HOST` says non-loopback and `BASIC_AUTH_PASS` is empty. That refusal is the guard |
| every button returns **403** | two hostnames (§5), or a proxy that rewrote `Host` |
| the terminal types but nothing arrives | you are on the terminal's *scrollback*; tap once to focus, then the key bar works. `ctrl+\` detaches inside `hc attach`, which is not a browser gesture |
| it works on Wi-Fi and dies on mobile data | normally Tailscale coming up late; DERP relay or a blocked UDP path will be slower but still work — `tailscale ping host` says which |

Related: [`deployment.md`](./deployment.md) §B is the topology in general,
[`machine-access.md`](./machine-access.md) is the *other* ssh link every machine
still needs (Tailscale replaces the network hop, not the link the gateway uses to
read files), [`security.md`](./security.md) is the threat model in full, and
[`prerequisites.md`](./prerequisites.md) is the shopping list.

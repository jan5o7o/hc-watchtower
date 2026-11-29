# Threat model

What this app protects, from whom, and with what. Written to be short enough to
read before you point a domain at it.

## Assets, in the order that matters

1. **The machines.** A session is a process on a real host, with the service
   user's permissions. Compromise here is compromise of every checkout, key and
   credential that user can reach.
2. **The board.** The store holds projects, spaces, cards and the `sessionId` each
   card points at. Writing to it means directing a run.
3. **The transcripts.** Session JSONL on each machine: every message, every tool
   call, whatever the agent read.
4. **The credential store.** `BASIC_AUTH_PASS`, `AUTH_SECRET`, the ssh key the
   gateway uses for its own link, and any provider keys on the machines.

## Actors

| who | can reach | gets |
|---|---|---|
| someone on the network, no credential | the gateway's port, if it is exposed | a login form, and a 401 |
| someone with the password | everything above | arbitrary code on the fleet |
| someone on the host | the data dir, `/etc`, the ssh key | everything, without the app |
| a malicious *machine* in the fleet | its own ssh session, the rebuild of what it is asked | the gateway's ssh key material? **no** — the key is used *toward* it, and the private half never leaves the gateway host |
| a compromised agent | its own checkout, its own shell | whatever the service user can reach on that machine |

That last row is worth sitting with: **an agent is not sandboxed.** It runs as the
user that started the session, on the machine you chose. If that user can read
`~/.ssh`, so can the agent.

## Boundaries and what enforces them

| boundary | control | where |
|---|---|---|
| the internet → the gateway | a session cookie (HS256 JWT, `HttpOnly`, `SameSite=Lax`, `Secure` behind TLS), revocable, rotated by changing the password; Basic for scripts | `server/auth.ts`, 40 tests |
| cross-site writes | `Sec-Fetch-Site`/`Origin` must be this host; login accepts JSON only | `crossSiteWrite` |
| credential guessing | 8 failures / 10 min per forwarded client, then 429 | `LoginLimiter` |
| binding a reachable interface | **refused** without credentials, unless `WATCHTOWER_ALLOW_INSECURE_BIND=1` (logged loudly) | `bindIsAllowed` |
| gateway → store | loopback by default; a non-loopback bind requires `WATCHTOWER_STORE_TOKEN` on **both** sides, constant-time compared | `server/store.ts`, `store/src/main.ts` |
| the file API | the workspace root is the boundary; both the request and the root are `realpath`ed, so a symlink cannot walk out; no path ever reaches a shell | `server/files.ts` |
| the app → machines | one key, `BatchMode=yes`, `IdentitiesOnly`, `authorized_keys` restrictions | your `~/.ssh` (not the repo) |
| installs | exactly one allowlisted source (`npm:pi-agents`); output shown verbatim | `POST /api/machines/:id/pi/install` |
| dictation | opt-in by key; audio leaves for the transcriber you configured; `STT_ENDPOINT` keeps it local | `server/stt.ts` |

## What we do not defend against

- **A malicious operator.** There is one role.
- **A compromised host.** Everything is on it in plaintext, by design: a service
  that needs a secrets manager to start is a service nobody runs.
- **A hostile `hc` or `pi`.** They are prerequisites, running as the same user,
  with the same reach.
- **Side channels.** Constant-time comparison on the store token is the one place
  it is done; nothing else claims to be.
- **Denial of service.** Rate limits exist for login and dictation only.
- **Supply chain of the build.** `bun install` is your supply chain; the server
  itself has no runtime dependencies, which is the one structural mitigation here.

## The decisions worth knowing

- **No `WWW-Authenticate` is ever sent.** That header opens the browser's native
  prompt, which has no logout and re-sends the password on every request. The
  app's own form is the only door.
- **Logout is real.** A JWT cannot be un-issued, so the `jti` is recorded and
  refused; a copied cookie does not outlive the click.
- **Rotating the credential ends every session**, because the token carries a tag
  of the password it was minted under.
- **The store is trusted because of where it is**, not because of what it asks.
  That is why the bind is enforced and the token exists for the split case.

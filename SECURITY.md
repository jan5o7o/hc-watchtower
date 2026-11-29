# Security

## The one sentence

**A person with the gateway password can start a process on every machine in your
fleet, read any file inside those checkouts, and type into any terminal.** Treat
the credential the way you treat an ssh key, because functionally it is one.

## Reporting

Open a private security advisory on this repository (Security → Advisories), or
email the maintainer listed in `package.json`. Please do not open a public issue
for anything exploitable.

Include what you did, what you expected, what happened, and the version
(`GET /api/health` reports it) with your `hc --version`. A proof of concept helps
enormously; a screenshot of an error does not.

There is no bug bounty. There is a fix.

## Supported

This is a `0.x` project: **only the latest release gets security fixes**, and
`main` is what a release is cut from. If you are running an older commit, the
first step in any report is "does this still happen on `main`".

## In scope

- The auth flow: session cookies, Basic for scripts, logout/revocation, credential
  rotation, the login brake, CSRF on writes.
- The file API's workspace boundary (a path must never escape the checkout it
  belongs to, including through a symlink).
- Anything that lets a request reach a machine, a terminal, a transcript or the
  store that the credential should not reach.
- The one install this gateway runs (`pi install npm:pi-agents`) — it is an
  allowlist of exactly one, and anything else reaching a machine is a bug.

## Out of scope, because it is the product

- An authenticated user can run arbitrary commands on the fleet. That is what the
  app is for.
- An authenticated user can read files inside a session's checkout.
- The store trusts loopback. `:5281` has no user model; it must never be published,
  and the code refuses to bind a non-loopback address without
  `WATCHTOWER_STORE_TOKEN`.
- `hc` and `pi` themselves. Report those upstream.

## Known limits, stated plainly

One credential, one operator: no accounts, no roles, no audit log, no per-user
anything. There is no confirmation step on destructive writes and no undo. A
compromised gateway is a compromised fleet. [`docs/security.md`](./docs/security.md)
is the threat model; [`docs/deployment.md`](./docs/deployment.md) is how to expose
it without making that easier.

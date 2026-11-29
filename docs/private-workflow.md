# Working privately, contributing publicly

This repository is the public half. A lot of the work that produces it — real
machine names, the domain, the nginx vhost, env files, customer-shaped branches —
must never appear in it. This page is the shape that keeps both true: develop in a
private clone, export the parts that belong here, and let the public gates decide
whether an export is safe.

```
public    jan5o7o/hc-watchtower        ← PRs, gates, main/dev protected
            ▲              │
   export   │              │ fetch (remote "upstream")
   patches  │              ▼
private   hc-watchtower-private        ← real hosts, vhost, env, scrub lists, WIP
```

## Why not a fork

Forking a public repository produces a **public** fork. The private side is a plain
clone of the same history with the public repository added as a second remote:

```bash
git clone git@github.com:jan5o7o/hc-watchtower-private.git
cd hc-watchtower-private
git remote add upstream https://github.com/jan5o7o/hc-watchtower.git
git fetch upstream
```

One history means an export is a small diff rather than a port. If the two diverge
into separate trees, every contribution becomes a rewrite.

## The three rules

**1. Local-only material lives in ignored paths.** Never in a tracked file, never
in a directory that is committed. `scripts/.scrub-leak` and `scripts/.scrub-soft`
are already ignored; so is `deploy/local/` (added for a private vhost, unit
override, or host-specific compose file). Credentials live in `/etc/*.env` on the
host, in neither repository.

**2. Sync one way: public → private.** `git fetch upstream && git rebase
upstream/dev` on a private branch. Never `git push --mirror`, never `git push --all
upstream`. One reflexive push publishes every private branch, and git history cannot
be unpublished reliably.

**3. Export by patch, never by push.** On the private clone:

```bash
./scripts/export-to-public.sh my-branch
```

which runs the gates (with the private half of the scrub, which only exists there),
writes `/tmp/hc-watchtower-export.patch`, and prints the three commands that apply
it on a public clone. Then, on the public clone:

```bash
git fetch origin && git checkout -b feat/thing origin/dev
git am /tmp/hc-watchtower-export.patch
```

Rewrite the commit messages for the public reader while you are there: a private
SHA does not exist publicly, so provenance lines from `cherry-pick -x` are noise, and
the message is what a future reader has.

## The gate that makes it safe

`bun run check:public` reads `scripts/.scrub-leak` and `scripts/.scrub-soft` **if they
exist**. They are gitignored, so a public clone runs only the generic half — token
shapes and private-key headers — and passes trivially. In the private clone the same
command checks the operator's own hostnames, addresses and identities, which is the
check that matters before an export.

`export-to-public.sh` runs it for you and refuses to write a patch if it fails.

## What belongs where

| private only | public |
|---|---|
| real machine names, tailnet addresses, the deployment host, its nginx vhost | the app, the store, the installer, docs with placeholders |
| `scripts/.scrub-*`, `deploy/local/`, env values | the generic half of the scrub |
| stage/session instance configs, customer-shaped branches | tests, gates, `CHANGELOG.md` |

The test for any line: would it break the placeholder convention in
[`deployment.md`](./deployment.md)? If yes, it is private.

## Two traps

- **A secret in an exported commit is published, even if the file is gone by the
  time you export.** `format-patch` carries the diff you chose, but the content of
  that diff is whatever was committed. Rotate anything that ever touched a tracked
  file; the env file on the host is where credentials live.
- **Divergent tracked files are what makes this painful.** If `README.md` says one
  thing privately and another publicly, every export conflicts. Keep the public
  version canonical in tracked files and put the difference in an ignored path —
  the same discipline the scrub already uses.

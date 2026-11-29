# Contributing

Working privately first, then exporting the parts that belong here? [`docs/private-workflow.md`](./docs/private-workflow.md) is the shape: a private clone with this
repository as its `upstream`, and `scripts/export-to-public.sh` to run the gates (including the
operator's own scrub lists, which only exist there) before a patch is written.

## Branches

```
feat/x ─┐
fix/y  ─┴─► dev ──► main ──► v0.1.0 (tag)
```

- **`dev` is the integration branch.** Every change arrives as a pull request
  into `dev`. `dev` is what a staging deployment builds.
- **`main` is the release branch.** It only moves when `dev` is promoted, as a
  pull request, and the merged commit is what gets tagged and deployed.
- **Nothing pushes to `main` or `dev` directly** — both are protected, and
  `gates` must pass. That includes the maintainer; `enforce_admins` is on, because
  a rule that exempts its author is a rule that erodes.

Why two branches rather than one: `main` is what a stranger clones and what a
release is cut from, so it should never be half-finished. `dev` is where several
changes may be in flight at once.

## The gate

```bash
bun install
bun run typecheck     # bun check, 0.4 s — the fast gate
bun run typecheck:tsc # tsc --noEmit, both packages — the authority (CI runs both)
bun run test          # 709 + 157 tests, plus the two *.check.ts harnesses
bun run check:hc      # no legacy multiplexer references
bun run check:public  # no deployment domain, address or identity in a shipping file
bun run build
```

CI runs exactly these against Bun 1.4.4 and Node 22 on Ubuntu. Run them before
you open the PR; the reviewer should be reading your change, not your CI log.

`dev/fleet/` is a docker fixture that proves a clean install (11 assertions, no
`machines.json`, no invented fleet). It is manual — `workflow_dispatch` — because
it builds three images.

## Commits

One commit per idea, imperative subject, and a body that says **why** — the
change itself is in the diff. This repo's history is short on purpose; a message
that explains a decision is worth more than one that restates a filename.

## Things that will surprise you

- **Test fixtures keep real-looking host names** (`machine-a`, `/home/you`).
  Renaming them touches 40 files and buys nothing. Don't.
- **Never rename `*.check.ts`.** `bun test` discovers `*.test.ts` only; a
  `.check.ts` is a standalone harness that calls `process.exit`, and putting one
  in the default run truncates it — measured once: one file ran, nine were
  skipped, and the gate was green.
- **No dependency belongs in `server/`.** The gateway ships as a flat tarball
  with no `node_modules`; anything it needs at runtime must be a Node/Bun builtin.
- **Nothing may depend on an undocumented `hc` or `pi` behaviour** without a
  single reader function that encapsulates it and a fixture test of the wire
  shape. `server/fleet/hc.ts` is that file for `hc`; the reason is concrete —
  `0.1.14 → 0.1.17` turned `status` from an object into a string and the fleet's
  status pills went blank while every type still checked.
- **The store has no authentication.** It is trusted because it binds loopback.
  Never proxy `:5281`, never bind it to `0.0.0.0`.
- **A test that stubs a global must restore it in `finally`.** `bun test` loads
  every test file into one process, so a `globalThis.fetch = …` left in place is
  the environment every later file runs in. It cost a CI run: the directory cache
  test stubbed `fetch` at module scope, `boardLive.test.ts` does real HTTP against
  a spawned store, and on the runner the second load order made it fail with
  `res.text is not a function` — locally it passed, because the order differed.
  If a test needs a global, install it, restore it, and give the stub the fields a
  real object has so the next failure names the stub.
- **A hash of the operator's fleet in a default is a bug**, not a convenience.
  With no `machines.json` the gateway derives this host and nothing else; an empty
  registry is a boot failure. If your change makes either untrue, `check:public`
  and `dev/fleet/scenarios/01-fresh-boot.sh` will tell you.

## Where the design notes are

The long-form operating notes (measured footguns, incident write-ups, the fleet
this was built on) are private. `docs/` holds what a stranger needs: deployment,
machine access, the live-terminal protocol, session identity, worktrees,
speech-to-text, themes, agent proposals. If you are adding a decision worth
remembering, add it to the relevant doc rather than a comment nobody will find.

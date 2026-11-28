# Publishing the watchtower as a herdr plugin

Status: **not built.** This is the research and the plan — what the plugin system
requires, how this app maps onto it, and the three places it does not fit yet.

Sources are herdr's own docs at **v0.9.3** (`plugins.mdx`, `marketplace.mdx`,
`socket-api.mdx`), quoted rather than paraphrased where the wording matters.

## What publishing actually requires

1. **A `herdr-plugin.toml`** whose required top-level fields are `id`, `name`,
   `version` and `min_herdr_version`. `description` is optional. Plugin ids may
   use ASCII letters, digits, dot, colon, underscore and hyphen.
2. **A public GitHub repo tagged with the topic `herdr-plugin`**, with the
   manifest at the root or in a subdirectory of the default branch.

That second point is the whole publication step. The marketplace is *"an
automatic index of public GitHub repositories tagged with `herdr-plugin`"*,
refreshed every 30 minutes, and explicitly **unreviewed** — *"a listing means a
repository tagged itself, not that Herdr vetted it."* No submission, no registry,
no review queue.

Users then install with GitHub shorthand only:

```bash
herdr plugin install owner/repo[/subdir]
```

`min_herdr_version` is a real gate, not decoration: *"Herdr refuses to link or
install a plugin when its minimum version is newer than the current binary."*
Set it to the oldest version whose plugin APIs, event names and manifest fields
the plugin actually uses.

**There is no capability declaration to write.** Herdr validates event hook `on`
values against known event names at link time, and an unrecognised one *"does not
block the link"* — it comes back as a warning in the `plugin.link` /
`plugin.list` response (`"unknown event 'worktree.craeted'"`). So typos surface
as warnings rather than failures; the `warnings` field is worth printing.

## How this app maps onto the manifest

| Manifest section | For the watchtower | Notes |
|---|---|---|
| `[[panes]]` `placement = "tab"` | the gateway: `bun server/main.ts` | the herdweb pattern — a supervised pane process with all terminal input |
| `[[panes]]` `placement = "popup"` | print the URL and a status summary | herdweb ships `show` and `doctor` popups |
| `[[actions]]` | "Open the watchtower" → ensure running, open the URL | `command` is an **argv array**; Herdr does not run it through a shell |
| `[[startup]]` | one-shot: verify state | must **exit** — startup hooks are not supervised daemons |
| `[[events]]` | e.g. `on = "pane.agent_status_changed"` → notify | the herdr-native form of our own websocket fan-out |
| `[[build]]` | `bun install`, then the vite build | runs at install time on the target machine |

### Environment and storage conventions

Plugins receive `HERDR_PLUGIN_ID`, `HERDR_PLUGIN_ROOT`,
`HERDR_PLUGIN_CONFIG_DIR`, `HERDR_PLUGIN_STATE_DIR`, `HERDR_PLUGIN_CONTEXT_JSON`,
`HERDR_BIN_PATH`, `HERDR_SOCKET_PATH` and `HERDR_ENV=1`.

Two rules that change this repo's current choices:

- **Config goes in `HERDR_PLUGIN_CONFIG_DIR`, never the plugin root.** The docs
  are explicit that the root is a managed source checkout for GitHub installs, so
  `machines.json` belongs in the config dir.
- **Runtime state goes in `HERDR_PLUGIN_STATE_DIR`** — the SQLite cache and the
  generated auth secret. Today these live under `~/.local/share/watchtower`.
- Prefer **`HERDR_BIN_PATH`** over a raw socket path: the socket transport is
  OS-specific (unix socket vs Windows named pipe), and the CLI avoids that.

## The three places it does not fit

### 1. `platforms` has no Termux value

`platforms` accepts `linux`, `macos`, `windows`. Android/Termux is not among
them, and this project's development host *is* Termux, with quirks baked into its
scripts: `node node_modules/vite/bin/vite.js` instead of the bin shim (because
`node_modules/.bin` is never populated), absolute `/data/data/com.termux/...`
paths for `bun` and `herdr`, and an unwritable `/tmp`.

A plugin would therefore declare `platforms = ["linux", "macos"]` and be
installed on machine-a, mini and host.example — while phone development stays outside
the plugin system. Workable, but it means the plugin is not how this app is
developed, only how it is distributed.

### 2. There is no pi-side artifact any more

The gateway used to ship a pi extension that tapped token deltas over a unix
socket. It was retired: a chat now reads the transcript pi writes per finished
message, and the live terminal is the real-time view. So a plugin has nothing to
install under `~/.pi/agent/extensions/`, and the old per-machine copy (wherever
it survives) is inert — the gateway no longer opens that socket.

### 3. A daemon does not fit the startup-hook model

`[[startup]]` hooks run once and must exit; our gateway is long-running. So it has
to be a **pane-hosted process**, which ties its lifetime to that pane: closing the
tab kills the gateway. The alternatives:

- **pane-supervised** — simplest, installs cleanly, dies with the pane;
- **service-managed** — keep systemd (or launchd), and have the plugin only
  manage it via actions and popups;
- **both** — a `serve` pane for a quick try, a documented unit for permanence.

This is the one design decision that changes the manifest, so it comes first.

## The open question: federation

The app's value is seeing **several** machines at once, and it does that by
talking to one `hc` core that has already dialled them. A plugin runs on one
machine.

Either the plugin assumes it sits beside that core and inherits the fleet, or it
ships as *"the dashboard for this machine"* and federation stays a manual setup.
Worth deciding explicitly rather than discovering it during installation.

## Plan

1. **Decide the process model** — pane-supervised, service-managed, or both.
2. **Create `plugin/`** with the manifest (`id`, `name`, `version`,
   `min_herdr_version`, `platforms`, `build`, `startup`, `actions`, `panes`,
   `events`) and `scripts/plugin/{serve,show,doctor}.mjs`.
3. **Move state and config** to `HERDR_PLUGIN_STATE_DIR` /
   `HERDR_PLUGIN_CONFIG_DIR`, falling back to today's paths so an existing
   deployment keeps working.
4. **Add the `doctor`** — checks `bun`, `ssh`, and reachability per machine.
5. **Author with `herdr plugin link ./plugin`** — linking a local path works
   while Herdr is running and surfaces manifest warnings, so the loop needs no
   publishing.
6. **Publish**: push, add the `herdr-plugin` topic, and verify the marketplace
   index picks it up within the 30-minute refresh.

## Verifying a plugin locally

```bash
herdr plugin link ./plugin
herdr plugin list                    # check `warnings`
herdr plugin config-dir <plugin-id>
herdr plugin action list --plugin <plugin-id>
herdr plugin action invoke <plugin-id>.<action-id>
herdr plugin pane open --plugin <plugin-id> --entrypoint <pane-id>
herdr plugin log list --plugin <plugin-id>
```

`herdr plugin unlink` reverses a link. Installed and linked plugins are global to
the user and available in every session, and their enabled state is part of the
registry.

## Sources

- Plugins (manifest, entrypoints, trust): <https://herdr.dev/docs/plugins/>
- Marketplace (discovery, `herdr-plugin` topic): <https://herdr.dev/docs/marketplace/>
- Plugin APIs and raw methods: <https://herdr.dev/docs/socket-api/>

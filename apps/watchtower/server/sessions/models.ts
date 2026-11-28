// Model inspection and switching for a live pi session.
//
// Two sources, used for different things:
//
//   * The **pane footer** is live truth. pi renders `(provider) model • thinking`
//     plus context usage and cost, so reading it is how we know what is actually
//     loaded *now*. This matters because switching model does not append a
//     `model_change` entry to the session transcript — measured: `/model
//     openrouter/free` changed the footer while the JSONL kept only its original
//     model_change.
//   * `~/.pi/agent/models-store.json` on the target machine is the catalogue, one
//     `models[]` array per provider.
//
// Switching is a slash command sent through the agent surface, and pi has two
// behaviours (both measured on pi 1.x):
//   * `/model <exact-id>` applies directly when the id resolves uniquely
//     (`/model openrouter/free` worked).
//   * otherwise it opens an interactive picker; typing a filter and pressing
//     Enter selects the highlighted match (`/model`, then `zl`, then Enter ->
//     `(openrouter) z-ai/glm-5.2`). A bare provider-qualified id that is not a
//     known model does nothing at all, which is why the flow below verifies by
//     re-reading the footer rather than trusting the command.
import { listMachines, type MachineRow, isLocalMachine } from '../db';
import { pressKeys, readTerminal, sendText } from '../fleet/hc';
import type { SessionRecord } from './lifecycle';
import { readTranscriptModel } from './transcript';

export interface LiveModel {
  provider: string | null;
  model: string | null;
  thinkingLevel: string | null;
  /** Context usage as printed, e.g. "1.6%/1.0M". */
  context: string | null;
  /** Session cost as printed, e.g. "$0.003". */
  cost: string | null;
  /** The raw footer line, kept for when parsing misses. */
  raw: string | null;
}

/**
 * Parses pi's status line, e.g.
 *   `0.0%/1.0M (auto)   (commandcode) deepseek/deepseek-v4.1-flash • high`
 */
export function parseFooter(text: string): LiveModel {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  // Older pi (what this parser was written against): "(provider) model • level".
  // Kept first because this fleet runs several pi versions, and a remote pane is
  // read with exactly this function.
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    const m = /\(([^)]+)\)\s+(\S+)\s+•\s+(\w+)/.exec(line);
    if (!m) continue;
      // pi renders `1% 12.4k/1.00M` (space, not `%/`), so the old shape is tried
    // second and both are accepted across versions.
    const context =
      /(\d+(?:\.\d+)?%\s+\S+\/\S+)/.exec(line)?.[1] ?? /(\d+(?:\.\d+)?%\/\S+)/.exec(line)?.[1] ?? null;
    const cost = /(\$\d+(?:\.\d+)?)/.exec(line)?.[1] ?? null;
    return { provider: m[1], model: m[2], thinkingLevel: m[3], context, cost, raw: line };
  }

  // pi 1.2.0 renders a different footer, and the old regex matched **nothing** in
  // it — so every model switch failed to confirm regardless of the keys sent, and
  // the chat header never showed a live model. Measured on this Mac:
  //
  //   claude-sonnet-5-5:high ▸ ⏱ 4:21 ▸ 📁 watchtower-switch ▸ ctx [░░…] 1% 12.4k/1.00M ▸ ↑0 ↓0 ▸ $0.0000
  //
  // The id is everything before `:<thinking>`, which keeps slashed ids whole
  // (`deepseek/deepseek-v4.1-flash:high`, `@preset/ec-ds41f-cheap:high`). The
  // provider is not in this line at all; it is recovered from the model-change
  // notice pi prints above it (`Model: (deepseek) deepseek-flash`), which is why
  // the caller reads enough lines to see both.
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    const m = /^(\S+?):(off|minimal|low|medium|high|xhigh|max)\s+▸/.exec(line);
    if (!m) continue;
    const model = m[1];
      // pi renders `1% 12.4k/1.00M` (space, not `%/`), so the old shape is tried
    // second and both are accepted across versions.
    const context =
      /(\d+(?:\.\d+)?%\s+\S+\/\S+)/.exec(line)?.[1] ?? /(\d+(?:\.\d+)?%\/\S+)/.exec(line)?.[1] ?? null;
    const cost = /(\$\d+(?:\.\d+)?)/.exec(line)?.[1] ?? null;
    return { provider: providerForModel(lines, model, i), model, thinkingLevel: m[2], context, cost, raw: line };
  }
  return { provider: null, model: null, thinkingLevel: null, context: null, cost: null, raw: null };
}

/**
 * The provider for a footer id, from pi's nearest matching change notice above it.
 *
 * `Model: (deepseek) deepseek-flash` — matched on the id so a notice for a model we
 * are no longer on cannot claim this one. Returns null when there is no notice in
 * view, which is honest: `matchesTarget` matches on the id alone, so a switch can
 * still be confirmed, and the chat header falls back to the id.
 */
function providerForModel(lines: string[], model: string, before: number): string | null {
  for (let i = before - 1; i >= 0 && i > before - 12; i -= 1) {
    const m = /^Model:\s*\(([^)]+)\)\s+(\S+)/.exec(lines[i]);
    if (m && m[2] === model) return m[1];
  }
  return null;
}

/**
 * Reads the status line from the pane.
 *
 * `pane read` rather than `agent read`: measured on pi 1.x, a short
 * `agent read --lines 6` comes back as pane borders only, while the same read
 * through the pane id includes the status line. The pane id is also what the
 * session row already stores, so nothing extra has to be resolved.
 */
/**
 * Is pi's model picker on screen?
 *
 * Read from the picker's own hint line rather than from anything assumed: while it
 * is open the pane shows
 * `Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel`.
 * A `Scope: …` header was expected and is **not** rendered, so a detector written
 * against that would never have fired.
 *
 * This matters because the two picker states need different keys, and the wrong
 * one fails silently: while a picker is already open, sending `/model` types into
 * its search box instead of opening a new one.
 */
const PICKER_OPEN = /Enter to select|Escape\/Ctrl\+C to cancel/;

async function pickerIsOpen(_machine: MachineRow, paneId: string): Promise<boolean> {
  const read = await readTerminal(paneId, 20);
  return read.ok && PICKER_OPEN.test(read.text);
}

export async function readLiveModel(machine: MachineRow, paneId: string): Promise<LiveModel> {
  const empty: LiveModel = { provider: null, model: null, thinkingLevel: null, context: null, cost: null, raw: null };
  const read = await readTerminal(paneId, 12);
  if (!read.ok) return empty;
  return parseFooter(read.text);
}

/** `provider/model` for one row of a session list; either half may be missing. */
export interface SessionModel {
  provider: string | null;
  model: string | null;
}

/**
 * A model is live truth, and a footer read is a remote command — so the list's
 * answer is cached. A live value changes only when someone runs `/model`, which
 * is rare and already visible in the chat; a transcript's `model_change` is
 * final, so it is kept much longer. A miss is cached briefly too, or a session
 * with no transcript yet would be re-read on every poll.
 */
const LIVE_MODEL_TTL_MS = 20_000;
const TRANSCRIPT_MODEL_TTL_MS = 5 * 60_000;
const MISSING_MODEL_TTL_MS = 30_000;
const sessionModelCache = new Map<string, { at: number; ttl: number; value: SessionModel | null }>();

async function modelForSession(session: SessionRecord): Promise<SessionModel | null> {
  const cached = sessionModelCache.get(session.id);
  if (cached && Date.now() - cached.at < cached.ttl) return cached.value;

  const machine = machineForSession(session.machine_id);
  let value: SessionModel | null = null;
  let ttl = MISSING_MODEL_TTL_MS;

  // A live pane is the only source that knows about a later `/model` switch.
  if (machine && session.state === 'running' && session.pane_id) {
    const live = await readLiveModel(machine, session.pane_id);
    if (live.provider || live.model) {
      value = { provider: live.provider, model: live.model };
      ttl = LIVE_MODEL_TTL_MS;
    }
  }

  // Closed sessions have no pane; running ones still fall back here when the
  // footer cannot be read, because the model they started on is better than no
  // answer at all.
  if (!value && machine && session.session_path) {
    const meta = await readTranscriptModel(machine, session.session_path);
    if (meta && (meta.provider || meta.modelId)) {
      value = { provider: meta.provider, model: meta.modelId };
      ttl = TRANSCRIPT_MODEL_TTL_MS;
    }
  }

  sessionModelCache.set(session.id, { at: Date.now(), ttl, value });
  return value;
}

/**
 * The model(s) a set of sessions is running, for a list that shows many at once.
 *
 * Terminal sessions are excluded by construction — a shell has no model — and
 * the reads are capped so a project with a dozen sessions cannot turn one list
 * poll into a dozen simultaneous remote commands.
 */
export async function sessionModels(sessions: SessionRecord[]): Promise<Record<string, SessionModel>> {
  const out: Record<string, SessionModel> = {};
  const pending = sessions.filter((session) => session.kind !== 'terminal');
  let next = 0;
  const workers = Array.from({ length: Math.min(4, pending.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= pending.length) return;
      const session = pending[index];
      const model = await modelForSession(session);
      if (model) out[session.id] = model;
    }
  });
  await Promise.all(workers);
  return out;
}

export interface ModelOption {
  provider: string;
  id: string;
  name: string;
  /**
   * True when this model is in pi's own `enabledModels` list.
   *
   * That list — not "every model" — is what pi's `/model` picker calls *scoped*:
   * 12 entries on machine-a against 591 available. Its entries are `provider/id`,
   * which is exactly the value used to switch, so matching is exact.
   */
  scoped?: boolean;
}

/** pi's curated subset, from `enabledModels` in the machine's settings.json. */
async function readEnabledModels(machine: MachineRow): Promise<Set<string>> {
  const path = '~/.pi/agent/settings.json';
  let text = '';
  try {
    if (isLocalMachine(machine)) {
      const file = Bun.file(path.replace('~', process.env.HOME ?? ''));
      if (!(await file.exists())) return new Set();
      text = await file.text();
    } else {
      if (!machine.target) return new Set();
      const proc = Bun.spawn(
        ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', machine.target, `cat ${path}`],
        { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
      );
      text = await new Response(proc.stdout).text();
      if ((await proc.exited) !== 0) return new Set();
    }
    const parsed = JSON.parse(text) as { enabledModels?: unknown };
    const list = Array.isArray(parsed.enabledModels) ? parsed.enabledModels : [];
    return new Set(list.filter((entry): entry is string => typeof entry === 'string'));
  } catch {
    return new Set();
  }
}

/** Reads the machine's model catalogue. Local reads the file; remotes use ssh. */
/**
 * Per-machine cache for the model catalogue.
 *
 * Reading it is not cheap: `models-store.json` is ~494 KB and lives on the target
 * machine, so every uncached call spends an ssh round trip plus that transfer.
 * The list changes when a pi package is installed or a provider key is added —
 * rarely — so a TTL plus an explicit refresh is the right shape, and a stale list
 * is still usable.
 */
const CATALOGUE_TTL_MS = 10 * 60 * 1000;
const catalogue = new Map<string, { at: number; models: ModelOption[] }>();

export interface CachedCatalogue {
  models: ModelOption[];
  fetchedAt: number;
  cached: boolean;
}

export async function listModelsCached(machine: MachineRow, refresh = false): Promise<CachedCatalogue> {
  const hit = catalogue.get(machine.id);
  if (!refresh && hit && Date.now() - hit.at < CATALOGUE_TTL_MS) {
    return { models: hit.models, fetchedAt: hit.at, cached: true };
  }
  const models = await listModels(machine);
  // Only cache a real read: an empty result is usually a failed ssh, and caching
  // that would keep the picker broken for the whole TTL.
  if (models.length > 0) {
    const at = Date.now();
    catalogue.set(machine.id, { at, models });
    return { models, fetchedAt: at, cached: false };
  }
  return { models, fetchedAt: hit?.at ?? Date.now(), cached: false };
}

/** The raw reader: reads from the machine every call. */
export async function listModels(machine: MachineRow): Promise<ModelOption[]> {
  const path = '~/.pi/agent/models-store.json';
  let raw = '';
  try {
    if (isLocalMachine(machine)) {
      const expanded = path.replace('~', process.env.HOME ?? '');
      const file = Bun.file(expanded);
      if (!(await file.exists())) return [];
      raw = await file.text();
    } else {
      if (!machine.target) return [];
      const proc = Bun.spawn(
        ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', machine.target, `cat ${path}`],
        { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
      );
      raw = await new Response(proc.stdout).text();
      if ((await proc.exited) !== 0) return [];
    }
  } catch {
    return [];
  }

  const out: ModelOption[] = [];
  try {
    const store = JSON.parse(raw) as Record<string, { models?: { id?: string; name?: string }[] }>;
    for (const [provider, value] of Object.entries(store)) {
      for (const model of value?.models ?? []) {
        if (typeof model?.id !== 'string') continue;
        out.push({ provider, id: model.id, name: model.name ?? model.id });
      }
    }
  } catch {
    return [];
  }

  // Provider *packages* keep their catalogue in their own file rather than in
  // models-store.json — `commandcode` (pi-commandcode-provider) was missing from
  // the picker entirely for exactly this reason, even though the running session
  // was using it.
  for (const extra of await readProviderCatalogues(machine)) {
    out.push(extra);
  }

  // Mark pi's own scoped subset last, on purpose: provider-package catalogues
  // (commandcode) are appended above, and flagging before that left its models
  // unflagged — 11 of 12, with the missing one always commandcode.
  const scoped = await readEnabledModels(machine);
  if (scoped.size > 0) {
    for (const option of out) {
      if (scoped.has(`${option.provider}/${option.id}`)) option.scoped = true;
    }
  }

  return out;
}

/**
 * Models from provider packages that store their own list. Read from the same
 * machine as the session, by the same means as the main catalogue.
 */
async function readProviderCatalogues(machine: MachineRow): Promise<ModelOption[]> {
  const files: { provider: string; path: string }[] = [
    { provider: 'commandcode', path: '~/.pi/agent/commandcode-models.json' },
  ];
  const out: ModelOption[] = [];
  for (const file of files) {
    let text = '';
    try {
      if (isLocalMachine(machine)) {
        const expanded = file.path.replace('~', process.env.HOME ?? '');
        const bunFile = Bun.file(expanded);
        if (!(await bunFile.exists())) continue;
        text = await bunFile.text();
      } else {
        if (!machine.target) continue;
        const proc = Bun.spawn(
          ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', machine.target, `cat ${file.path}`],
          { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
        );
        text = await new Response(proc.stdout).text();
        if ((await proc.exited) !== 0) continue;
      }
      const parsed = JSON.parse(text) as { models?: { id?: string; name?: string }[] };
      for (const model of parsed.models ?? []) {
        if (typeof model?.id !== 'string') continue;
        out.push({ provider: file.provider, id: model.id, name: model.name ?? model.id });
      }
    } catch {
      /* a missing or malformed provider catalogue must not break the picker */
    }
  }
  return out;
}

export interface SwitchResult {
  ok: boolean;
  model?: LiveModel;
  error?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Whether the pane is now running the model that was asked for.
 *
 * Comparing against the *previous* model instead was wrong: a slow picker can
 * leave the footer showing the result of an earlier call, and "something changed"
 * then reads as success while the requested model never loaded. Measured: a
 * switch to `deepseek/deepseek-flash` reported ok while the pane was still on
 * `commandcode/deepseek/deepseek-v4.1-flash`. A switch is only confirmed by a
 * match, and the match allows the provider prefix in either direction because pi
 * reports some models with it and some without (`nvidia/nvidia/…` versus
 * `commandcode/deepseek/…`).
 */
function matchesTarget(live: LiveModel, query: string): boolean {
  // Captured because narrowing does not survive into the closure below.
  const current = live.model;
  if (!current) return false;
  const target = query.trim();
  const bare = target.split('/').slice(1).join('/') || target;
  const wanted = [target, bare, target.split('/').pop() ?? target].filter(Boolean);
  return wanted.some((want) => current === want || current.endsWith(`/${want}`) || want.endsWith(`/${current}`));
}

/**
 * Switches a live session's model and reports what the pane says afterwards.
 *
 * Never reports success from the command alone: the footer is re-read, and the
 * result is `ok: false` when the model did not actually change. The picker
 * fallback is attempted only when the direct form left the model unchanged.
 */
export async function switchModel(
  machine: MachineRow,
  agentName: string,
  paneId: string,
  query: string,
  current?: LiveModel,
): Promise<SwitchResult> {
  const before = current ?? (await readLiveModel(machine, paneId));

  // 1. direct form — pi applies it when the id resolves uniquely
  const direct = await sendText(paneId, `/model ${query}`);
  if (!direct.ok) return { ok: false, error: direct.error };
  await sleep(2_500);
  const afterDirect = await readLiveModel(machine, paneId);
  if (matchesTarget(afterDirect, query)) return { ok: true, model: afterDirect };

  // 2. picker fallback — open pi's picker, widen its scope, confirm.
  //
  // pi restricts its exact-match model search to `enabledModels` whenever that
  // list is non-empty, and the app starts pi without `--models`, so any id outside
  // the scoped list misses *and* pi opens its picker with that id already typed in.
  // Measured here: `deepseek/deepseek-flash` is unscoped, and after
  // `/model deepseek/deepseek-flash` the pane showed the picker, a **scoped** list
  // of 7 rows without the target, and its own hint line
  // `Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel`.
  //
  // The old flow then re-sent `/model` — which lands in the *already open*
  // picker's search box, turning the pre-filled id into `<id>/model` — and typed
  // the bare tail after that, so the search string matched nothing and the switch
  // failed silently as pi reported "Operation aborted".
  //
  // A picker that is already open needs only `tab` then `enter`: tab widens the
  // scope (7 rows -> 21, unscoped ids included) and enter selects the highlighted
  // match. Verified by hand before this was written — the footer went from
  // `deepseek/deepseek-v4.1-flash:high` to `deepseek-flash:high` and the session
  // JSONL gained `{"provider":"deepseek","modelId":"deepseek-flash"}`.
  if (await pickerIsOpen(machine, paneId)) {
    const widened = await pressKeys(paneId, ['tab']);
    if (!widened.ok) return { ok: false, error: `could not widen the model picker's scope: ${widened.error}` };
    await sleep(2_500);
    const chosen = await pressKeys(paneId, ['enter']);
    if (!chosen.ok) return { ok: false, error: `could not confirm the model in the picker: ${chosen.error}` };
    await sleep(3_500);
    const afterOpen = await readLiveModel(machine, paneId);
    if (matchesTarget(afterOpen, query)) return { ok: true, model: afterOpen };
    // Leave no picker on screen, then try the classic path below with a fresh one.
    await pressKeys(paneId, ['esc']);
    await sleep(1_500);
  }

  // 3. classic picker flow — open it ourselves, widen, type a filter, confirm.
  //
  // The scope step is not optional: pi's picker opens *scoped*, i.e. limited to
  // its `enabledModels` list, so a model outside that list is invisible and the
  // filter matches nothing. Measured: `/model` → filter → Enter did nothing for
  // `thinkingmachines/inkling-small:free`, while `/model` → Tab → filter → Enter
  // switched to it. Tab toggles scope to "all"; a model inside the scoped list is
  // still found there, so widening first is safe in both cases.
  const tail = query.split('/').filter(Boolean).pop() ?? query;
  // An OpenRouter variant suffix (`:free`) is part of our catalogue id but not of
  // the name pi matches on, so the needle drops it.
  const filter = tail.split(':')[0] ?? tail;
  const opened = await sendText(paneId, '/model');
  if (!opened.ok) return { ok: false, error: opened.error };
  // Opening the picker is slow on a forwarded socket: it refreshes model
  // catalogues first ("Model catalogs refreshed."). Tab or a filter sent before
  // that lands is swallowed, which is why this waits rather than assuming.
  await sleep(5_000);
  const wide = await pressKeys(paneId, ['tab']);
  if (!wide.ok) return { ok: false, error: `could not widen the model picker's scope: ${wide.error}` };
  await sleep(2_500);
  const typed = await sendText(paneId, filter);
  if (!typed.ok) return { ok: false, error: `could not filter the model picker: ${typed.error}` };
  await sleep(3_500);
  const afterPicker = await readLiveModel(machine, paneId);

  if (matchesTarget(afterPicker, query)) return { ok: true, model: afterPicker };
  // leave no picker on screen
  await pressKeys(paneId, ['esc']);
  return {
    ok: false,
    error: afterPicker.model
      ? `still on ${afterPicker.provider}/${afterPicker.model} — "${query}" did not resolve to a switchable model`
      : 'could not read the model from the pane footer',
  };
}

export function machineForSession(machineId: string): MachineRow | undefined {
  return listMachines().find((m) => m.id === machineId);
}

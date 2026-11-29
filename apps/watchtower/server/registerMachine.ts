// Registering a machine the hc core dials but this gateway's registry has no row
// for — the machines page's one write about the fleet itself.
//
// A machine exists twice in this app: hc knows it is dialed (`hc machine ls`),
// and `machines.json` knows what to call it, where ssh reaches it, and which
// board machine it is. The page shows a machine in the first state and no row in
// the second as `register me`; this module is the tap.
//
// Three writes, in the order that leaves the least to clean up:
//
//   1. `machines.json` — the durable registry, read at boot. Written first
//      because it is the only one of the three this process cannot rebuild.
//   2. the cache row — what every reader here has right now, no restart.
//   3. the store's machine row — the board's statement of where work may be
//      placed. Last, because a refusal there is *undone* locally: a machine this
//      gateway can see but the board cannot place work on is a half-registration,
//      and the page would be the one claiming it worked.
//
// Nothing here probes the machine. `hc machine ls` is the whole evidence a row
// needs — it says the core dials it, which is exactly what could not be said
// before the row existed.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import {
  MACHINES,
  machineRegistrySource,
  type MachineSeed,
  storeBase,
} from './config';
import { deleteMachineRow, listMachines, upsertMachineRow } from './db';
import { listCoreMachines } from './fleet/hc';
import { storeFetch } from './store';

/** What `hc machine ls` says about one machine — the part a registration uses. */
export interface CoreMachineLine {
  name: string;
  state: string;
  target: string | null;
}

/** The cache's own view of a row (the part that decides a collision). */
export interface ExistingRow {
  id: string;
  label: string;
  hc_name: string | null;
}

export interface MachinePlan {
  seed: MachineSeed;
  /** The row the board gets, or null when the caller asked for no board id. */
  store: { id: string; label: string; target: string; hcMachine: string; tags: string[]; supervisor: string } | null;
}

export type PlanResult =
  | { ok: true; plan: MachinePlan }
  | { ok: false; status: number; error: string; detail: string };

/** What a refusal (or a success) answers with. */
export interface Outcome {
  status: number;
  body: unknown;
}

/**
 * The machine id a name becomes: lowercase, non-alphanumerics folded to `-`.
 *
 * Bounded to 32 characters because a machine id is a prefix of nothing but is
 * read in pickers and in a URL-less page; `hc` names are already short, so this
 * only ever trims. Empty means the name was not usable as an id at all.
 */
export function machineSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
}

/** Labels and notes are drawn, not resolved: trimmed, single line, bounded. */
function printable(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) return null;
  return text;
}

/** A row in `machines.json`, read loosely: this only looks for ids and hc names. */
function rowId(row: unknown): string | null {
  if (typeof row !== 'object' || row === null) return null;
  const id = (row as Record<string, unknown>).id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

function rowHc(row: unknown): string | null {
  if (typeof row !== 'object' || row === null) return null;
  const hc = (row as Record<string, unknown>).hc;
  return typeof hc === 'string' && hc.trim() ? hc.trim() : null;
}

/**
 * Decide whether this machine can be registered, and what the two rows say.
 *
 * Pure: the core's list, the cache's rows and the registry file's rows come in,
 * one plan or one refusal goes out. That is what lets every branch — a name the
 * core does not dial, a machine already registered, an id another row holds, a
 * board id that is not shaped like one — be tested without hc or a socket.
 */
export function planRegistration(args: {
  input: unknown;
  core: CoreMachineLine[];
  rows: ExistingRow[];
  fileRows: unknown[];
}): PlanResult {
  const { input, core, rows, fileRows } = args;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, status: 400, error: 'invalid_body', detail: 'body must be an object' };
  }
  const body = input as Record<string, unknown>;

  const name = printable(body.name, 64);
  if (!name) {
    return { ok: false, status: 400, error: 'name_required', detail: 'name is the machine\'s name in the hc core' };
  }

  const line = core.find((machine) => machine.name === name);
  if (!line) {
    const dialed = core.map((machine) => machine.name).sort();
    return {
      ok: false,
      status: 404,
      error: 'unknown_core_machine',
      detail: dialed.length
        ? `the hc core does not dial "${name}" — it dials ${dialed.map((n) => `"${n}"`).join(', ')}`
        : `the hc core does not dial "${name}" — it dials nothing`,
    };
  }

  const registered = rows.find((row) => row.hc_name === name) ?? null;
  const registeredInFile = fileRows.find((row) => rowHc(row) === name) ?? null;
  if (registered || registeredInFile) {
    const label = registered?.label ?? rowId(registeredInFile ?? {}) ?? name;
    return {
      ok: false,
      status: 409,
      error: 'already_registered',
      detail: `"${name}" is already in this registry as ${label} — reload the page`,
    };
  }
  const id = machineSlug(name);
  if (!id) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_name',
      detail: `"${name}" has no characters a machine id can be made of`,
    };
  }
  const idHolder = rows.find((row) => row.id === id) ?? null;
  if (idHolder || fileRows.some((row) => rowId(row) === id)) {
    return {
      ok: false,
      status: 409,
      error: 'id_taken',
      detail: `machine id "${id}" is already used by ${idHolder?.label ?? 'a row in machines.json'} — give this machine another board id`,
    };
  }

  const label = body.label === undefined ? name : printable(body.label, 64);
  if (!label) {
    return { ok: false, status: 400, error: 'invalid_label', detail: 'label must be 1-64 printable characters' };
  }

  // An explicit `null`/`''` target means "this gateway has no ssh path to it",
  // which is a real answer (the file drawer and the model list then say so).
  // Omitted means "use the way the core reaches it": the core's target is an ssh
  // target, and it is what every existing row already holds.
  let target: string | null = line.target;
  if ('target' in body) {
    target = body.target === null || body.target === '' ? null : printable(body.target, 200);
    if (body.target !== null && body.target !== '' && !target) {
      return { ok: false, status: 400, error: 'invalid_target', detail: 'target must be 1-200 printable characters' };
    }
  }

  let storeId: string | null = id;
  if ('storeId' in body) {
    storeId = body.storeId === null || body.storeId === '' ? null : printable(body.storeId, 64);
    if (body.storeId !== null && body.storeId !== '' && !storeId) {
      return { ok: false, status: 400, error: 'invalid_store_id', detail: 'a board machine id is 1-64 printable characters' };
    }
  }
  // The board's own rule, checked here so the refusal arrives before three
  // writes: a machine id is what `workspace.machine_id` and `task.machine_id`
  // hold, and it is never a label with spaces in it.
  if (storeId !== null && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(storeId)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_store_id',
      detail: 'a board machine id is 1-64 characters of a-z, A-Z, 0-9, _ or -, starting with a letter or a digit',
    };
  }

  const seed: MachineSeed = {
    id,
    label,
    target,
    host_kind: 'hc',
    hc: name,
    store_id: storeId,
    session: null,
    notes: `registered from the machines page (the core dials it as ${name})`,
  };

  return {
    ok: true,
    plan: {
      seed,
      // The store's machine row. `target` is NOT NULL there and means "how ssh
      // reaches it", so a gateway with no ssh path names the machine itself
      // rather than inventing an address.
      store: storeId
        ? { id: storeId, label, target: target ?? name, hcMachine: name, tags: [], supervisor: 'herdr-core' }
        : null,
    },
  };
}

/** The registry file's rows with this machine in it, or the same rows back. */
export function rowsWithMachine(rows: unknown[], seed: MachineSeed): { rows: MachineSeed[]; added: boolean } {
  if (rows.some((row) => rowId(row) === seed.id)) return { rows: rows as MachineSeed[], added: false };
  return { rows: [...(rows as MachineSeed[]), seed], added: true };
}

/** Why the store could not be reached, in the words the page shows under the form. */
function storeReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('timed out') || message.includes('TimeoutError')
    ? 'the board did not answer in time'
    : message;
}

/**
 * Register one machine: the registry file, the cache row, the board's row.
 *
 * Every refusal names the one thing to change, and a refusal from the board is
 * undone here — see the top of the file for why the order is this one.
 */
export async function registerMachine(input: unknown): Promise<Outcome> {
  const source = machineRegistrySource();
  if (source.kind === 'json') {
    return {
      status: 409,
      body: {
        error: 'registry_readonly',
        detail:
          'this instance is given its machine registry through WATCHTOWER_MACHINES as JSON, so there is no file to write — point that variable at a path (or unset it) and restart, then register from here',
      },
    };
  }

  // The file as it stands, read before anything is written: a registry this page
  // cannot parse is not one it overwrites.
  let existingRows: unknown[] = MACHINES;
  let previousText: string | null = null;
  if (existsSync(source.path)) {
    try {
      previousText = readFileSync(source.path, 'utf8');
      const parsed = JSON.parse(previousText) as unknown;
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return {
          status: 500,
          body: {
            error: 'registry_invalid',
            detail: `${source.path} is not a non-empty JSON array of machines — this page will not overwrite a registry it cannot read`,
          },
        };
      }
      existingRows = parsed;
    } catch (error) {
      return {
        status: 500,
        body: {
          error: 'registry_unreadable',
          detail: `${source.path} could not be read: ${error instanceof Error ? error.message : String(error)}`,
        },
      };
    }
  }

  const core = await listCoreMachines();
  if (!core.ok) {
    return { status: 502, body: { error: 'hc_unreachable', detail: core.error } };
  }

  const planned = planRegistration({
    input,
    core: core.data.machines,
    rows: listMachines().map((row) => ({ id: row.id, label: row.label, hc_name: row.hc_name })),
    fileRows: existingRows,
  });
  if (!planned.ok) {
    return { status: planned.status, body: { error: planned.error, detail: planned.detail } };
  }
  const { seed, store } = planned.plan;

  // 1. The registry file. Written whole, via a rename, so a crash mid-write
  //    leaves the old file rather than half a JSON document boot cannot parse.
  const { rows, added } = rowsWithMachine(existingRows, seed);
  if (added) {
    const text = `${JSON.stringify(rows, null, 2)}\n`;
    const tmp = `${source.path}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, text, { mode: 0o664 });
      renameSync(tmp, source.path);
    } catch (error) {
      return {
        status: 500,
        body: {
          error: 'registry_write_failed',
          detail: `${source.path} could not be written: ${error instanceof Error ? error.message : String(error)}`,
        },
      };
    }
  }

  const rollback = () => {
    try {
      if (added) {
        if (previousText === null) {
          writeFileSync(source.path, '[]\n');
        } else {
          writeFileSync(source.path, previousText);
        }
      }
      deleteMachineRow(seed.id);
    } catch {
      /* the refusal below is the answer; a failed rollback is in the log */
    }
  };

  // 2. The cache row: what every reader in this process sees, no restart.
  try {
    upsertMachineRow(seed);
  } catch (error) {
    rollback();
    return {
      status: 500,
      body: {
        error: 'cache_write_failed',
        detail: `the machine row could not be written: ${error instanceof Error ? error.message : String(error)}`,
      },
    };
  }

  // 3. The board's row. Without it a project cannot be placed here, which is the
  //    boot warning this write exists to answer — so a refusal is a refusal.
  let storeAnswer: { id: string; created: boolean } | null = null;
  if (store) {
    let response: Response;
    try {
      response = await storeFetch(`/machines`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(store),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error) {
      rollback();
      return {
        status: 502,
        body: {
          error: 'store_unreachable',
          detail: `${storeReason(error)} — the machine was not registered`,
        },
      };
    }
    const answer = (await response.json().catch(() => null)) as
      | { created?: boolean; machine?: { id?: string }; error?: string; detail?: string }
      | null;
    if (!response.ok) {
      rollback();
      return {
        status: response.status,
        body: {
          error: answer?.error ?? 'store_refused',
          detail: answer?.detail ?? `the board answered ${response.status}`,
        },
      };
    }
    storeAnswer = { id: store.id, created: Boolean(answer?.created) };
  }

  return {
    status: 201,
    body: {
      ok: true,
      machine: { id: seed.id, label: seed.label, target: seed.target, hc_name: seed.hc, store_id: seed.store_id },
      registry: { path: source.path, added },
      store: storeAnswer,
    },
  };
}

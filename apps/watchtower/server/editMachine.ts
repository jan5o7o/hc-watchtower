// Editing a registered machine's registry row — the ssh target this gateway uses,
// and the board machine id projects and cards point at.
//
// These are the two facts a registration writes that a typo freezes: until now
// changing either was a line of `machines.json` and a restart. The row is still
// the file's — this module rewrites it, whole and via a rename, in the same
// shape `registerMachine.ts` writes a new one — and the cache row follows so the
// page shows the edit without a restart.
//
// Two writes, in the order that leaves the least to clean up:
//
//   1. `machines.json` — the durable registry, read at boot. Written first
//      because it is the only one of the two this process cannot rebuild.
//   2. the cache row — what every reader here has right now.
//
// No third write. A board id that changes here is *this gateway's* join key; the
// lens's own machine row is not re-pointed by this route (the lens refuses to
// re-point one id, because work is placed by it), so moving a machine on the
// board remains a board-side decision. What this fixes is the typo: the id the
// gateway sends when it places work.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import { machineRegistrySource, type MachineSeed } from './config';
import { listMachines, replaceMachineRow } from './db';

/** What a refusal (or a success) answers with. */
export interface Outcome {
  status: number;
  body: unknown;
}

/** The row the cache and the file are compared against (the part that matters). */
export interface ExistingRow {
  id: string;
  label: string;
  hc_name: string | null;
  lens_id: string | null;
}

export interface EditPlan {
  /** The updated file row, every key it already had preserved. */
  row: Record<string, unknown>;
  target: string | null;
  lensId: string | null;
}

export type PlanResult =
  | { ok: true; plan: EditPlan }
  | { ok: false; status: number; error: string; detail: string };

/** Labels, targets and board ids are drawn, not resolved: one line, bounded. */
function printable(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) return null;
  return text;
}

function rowId(row: unknown): string | null {
  if (typeof row !== 'object' || row === null) return null;
  const id = (row as Record<string, unknown>).id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

function rowLensId(row: unknown): string | null {
  if (typeof row !== 'object' || row === null) return null;
  const lensId = (row as Record<string, unknown>).lens_id;
  return typeof lensId === 'string' && lensId.trim() ? lensId.trim() : null;
}

/** The board's own rule for a machine id — the same one registration checks. */
const BOARD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * Decide what one registry row becomes.
 *
 * Pure: the file's rows, the cache's rows and the body come in, the updated row
 * or one refusal comes out. Only two fields are editable; another key is a
 * refusal rather than a silent no-op, because a caller who sent it believes it
 * changed something.
 */
export function planMachineEdit(args: {
  id: string;
  input: unknown;
  fileRows: unknown[];
  rows: ExistingRow[];
  registryPath: string;
}): PlanResult {
  const { id, input, fileRows, rows, registryPath } = args;

  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, status: 400, error: 'invalid_body', detail: 'body must be an object' };
  }
  const body = input as Record<string, unknown>;

  const original = fileRows.find((row) => rowId(row) === id);
  if (!original || typeof original !== 'object' || original === null) {
    return {
      ok: false,
      status: 404,
      error: 'unknown_machine',
      detail: `no machine with id "${id}" in ${registryPath} — only a row in that file can be edited here`,
    };
  }
  const row = { ...(original as Record<string, unknown>) };

  const hasTarget = 'target' in body;
  const hasLensId = 'lensId' in body || 'lens_id' in body;
  const unknownKeys = Object.keys(body).filter(
    (key) => key !== 'target' && key !== 'lensId' && key !== 'lens_id',
  );
  if (unknownKeys.length > 0) {
    return {
      ok: false,
      status: 400,
      error: 'unknown_field',
      detail: `"${unknownKeys[0]}" is not editable here — this route edits "target" and "lensId"`,
    };
  }
  if (!hasTarget && !hasLensId) {
    return {
      ok: false,
      status: 400,
      error: 'nothing_to_edit',
      detail: 'send "target" and/or "lensId" — those are the two fields this route edits',
    };
  }

  let target: string | null =
    typeof row.target === 'string' && row.target.trim() ? row.target.trim() : null;
  if (hasTarget) {
    const raw = body.target;
    // Empty is the real answer "no ssh path from this gateway", the same as in
    // registration; it is stored as null, not as a target that is an empty string.
    target = raw === null || raw === '' ? null : printable(raw, 200);
    if (raw !== null && raw !== '' && !target) {
      return { ok: false, status: 400, error: 'invalid_target', detail: 'target must be 1-200 printable characters' };
    }
  }

  let lensId: string | null = rowLensId(row);
  if (hasLensId) {
    const raw = 'lensId' in body ? body.lensId : body.lens_id;
    lensId = raw === null || raw === '' ? null : printable(raw, 64);
    if (raw !== null && raw !== '' && !lensId) {
      return {
        ok: false,
        status: 400,
        error: 'invalid_lens_id',
        detail: 'a board machine id is 1-64 printable characters',
      };
    }
    if (lensId !== null && !BOARD_ID.test(lensId)) {
      return {
        ok: false,
        status: 400,
        error: 'invalid_lens_id',
        detail: 'a board machine id is 1-64 characters of a-z, A-Z, 0-9, _ or -, starting with a letter or a digit',
      };
    }
    // A board id names a machine on the board; two of this gateway's rows
    // holding one id would place work on whichever reader won.
    if (lensId !== null) {
      const holder =
        fileRows.find((other) => rowId(other) !== id && rowLensId(other) === lensId) ??
        rows.find((other) => other.id !== id && other.lens_id === lensId);
      if (holder) {
        const label = (typeof holder === 'object' && holder !== null && 'label' in holder
          ? String((holder as { label?: unknown }).label ?? '')
          : '') || 'another machine';
        return {
          ok: false,
          status: 409,
          error: 'lens_id_taken',
          detail: `board machine id "${lensId}" is already used by ${label}`,
        };
      }
    }
  }

  row.target = target;
  row.lens_id = lensId;
  return { ok: true, plan: { row, target, lensId } };
}

/**
 * Edit one registry row: the file, then the cache row.
 *
 * The refusals name the one thing to change. The file is written before the
 * cache, and a failed cache write puts the old file back, so a reader that
 * reloads never sees an edit only one of the two knows about.
 */
export async function editMachine(id: string, input: unknown): Promise<Outcome> {
  const source = machineRegistrySource();
  if (source.kind === 'json') {
    return {
      status: 409,
      body: {
        error: 'registry_readonly',
        detail:
          'this instance is given its machine registry through WATCHTOWER_MACHINES as JSON, so there is no file to write — point that variable at a path (or unset it) and restart, then edit from here',
      },
    };
  }

  if (!existsSync(source.path)) {
    return {
      status: 404,
      body: {
        error: 'registry_missing',
        detail: `${source.path} does not exist — there is no registry row to edit`,
      },
    };
  }

  let previousText: string;
  let fileRows: unknown[];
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
    fileRows = parsed;
  } catch (error) {
    return {
      status: 500,
      body: {
        error: 'registry_unreadable',
        detail: `${source.path} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      },
    };
  }

  const planned = planMachineEdit({
    id,
    input,
    fileRows,
    rows: listMachines().map((machine) => ({
      id: machine.id,
      label: machine.label,
      hc_name: machine.hc_name,
      lens_id: machine.watchtower_id,
    })),
    registryPath: source.path,
  });
  if (!planned.ok) {
    return { status: planned.status, body: { error: planned.error, detail: planned.detail } };
  }
  const { row, target, lensId } = planned.plan;

  const rows = fileRows.map((candidate) => (rowId(candidate) === id ? row : candidate));
  const tmp = `${source.path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(rows, null, 2)}\n`, { mode: 0o664 });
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

  // The cache row, built from the row the file now holds: the file is the whole
  // truth about a machine, and a row that predates this boot (or was never
  // seeded) gains its row here as well as an edited one keeping it.
  const seed: MachineSeed = {
    ...(row as unknown as MachineSeed),
    id,
    label: typeof row.label === 'string' && row.label.trim() ? row.label : id,
    target,
    host_kind: row.host_kind === 'offline' ? 'offline' : 'hc',
    hc: typeof row.hc === 'string' && row.hc.trim() ? row.hc.trim() : null,
    lens_id: lensId,
    session: typeof row.session === 'string' ? row.session : null,
    notes: typeof row.notes === 'string' ? row.notes : null,
  };
  try {
    replaceMachineRow(seed);
  } catch (error) {
    let restored = true;
    try {
      writeFileSync(source.path, previousText);
    } catch {
      restored = false;
    }
    return {
      status: 500,
      body: {
        error: 'cache_write_failed',
        detail: `the machine row could not be written: ${error instanceof Error ? error.message : String(error)}${
          restored ? ' — the registry file was left as it was' : ' — the registry file holds the edit'
        }`,
      },
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      machine: { id, label: seed.label, target, hc_name: seed.hc ?? null, lens_id: lensId },
      registry: { path: source.path },
    },
  };
}

// The rules that decide what one registry row becomes when a person edits it
// from the machines page.
//
// Everything here is pure — the file's rows, this gateway's rows and the body go
// in, the updated row or a refusal comes out — so no test writes `machines.json`
// or the cache. The file's rows carry the extra keys a hand-written registry has
// (socket paths, notes); an edit must keep every one it did not touch.
import { describe, expect, test } from 'bun:test';

import { planMachineEdit, type ExistingRow } from './editMachine';

const PATH = '/home/you/.local/share/hc-watchtower/machines.json';

const fileRows = () => [
  {
    id: 'local',
    label: 'machine-a (this server)',
    target: null,
    host_kind: 'hc',
    socket_path: null,
    session: null,
    notes: 'the VPS own hc core; reached directly, no forward',
    hc: null,
    store_id: 'vps',
  },
  {
    id: 'pop',
    label: 'machine-b',
    target: 'machine-b',
    host_kind: 'hc',
    session: null,
    notes: 'the small one',
    hc: 'machine-b-hc',
    store_id: 'machine-b',
  },
];

const cacheRows = (): ExistingRow[] => [
  { id: 'local', label: 'machine-a (this server)', hc_name: null, store_id: 'vps' },
  { id: 'pop', label: 'machine-b', hc_name: 'machine-b-hc', store_id: 'machine-b' },
];

const plan = (input: unknown, id = 'local', extra: { fileRows?: unknown[]; rows?: ExistingRow[] } = {}) =>
  planMachineEdit({
    id,
    input,
    fileRows: extra.fileRows ?? fileRows(),
    rows: extra.rows ?? cacheRows(),
    registryPath: PATH,
  });

describe('planMachineEdit — the row an edit writes', () => {
  test('a target alone is the whole edit, and every other key survives', () => {
    const result = plan({ target: 'machine-b' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.target).toBe('machine-b');
    expect(result.plan.storeId).toBe('vps');
    expect(result.plan.row).toEqual({
      ...fileRows()[0],
      target: 'machine-b',
      store_id: 'vps',
    });
  });

  test('the board id alone is the whole edit', () => {
    const result = plan({ storeId: 'vps2' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.storeId).toBe('vps2');
    expect(result.plan.target).toBeNull();
    expect(result.plan.row.store_id).toBe('vps2');
  });

  test('both fields in one request', () => {
    const result = plan({ target: 'deploy@machine-b', storeId: 'machine-b' }, 'pop');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.row).toMatchObject({ target: 'deploy@machine-b', store_id: 'machine-b' });
  });

  test('null clears a target — "no ssh path here" is a real answer', () => {
    const result = plan({ target: null }, 'pop');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.row.target).toBeNull();
  });

  test('an empty string clears too, the way registration spells it', () => {
    const result = plan({ target: '' }, 'pop');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.row.target).toBeNull();
  });

  test('null clears the board id — the column must not keep the old one', () => {
    const result = plan({ storeId: null }, 'pop');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.row.store_id).toBeNull();
    expect(result.plan.storeId).toBeNull();
  });

  test('values are trimmed before they are stored', () => {
    const result = plan({ target: '  machine-b  ', storeId: ' pop ' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.row.target).toBe('machine-b');
    expect(result.plan.row.store_id).toBe('pop');
  });

  test('the registry key spelling `store_id` is accepted as well', () => {
    const result = plan({ store_id: 'vps3' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.row.store_id).toBe('vps3');
  });
});

describe('planMachineEdit — refusals', () => {
  test('a row the file does not have, naming the file', () => {
    expect(plan({ target: 'machine-b' }, 'nope')).toEqual({
      ok: false,
      status: 404,
      error: 'unknown_machine',
      detail: `no machine with id "nope" in ${PATH} — only a row in that file can be edited here`,
    });
  });

  test('a body that is not an object', () => {
    expect(plan([])).toMatchObject({ ok: false, status: 400, error: 'invalid_body' });
  });

  test('no editable field is not a silent no-op', () => {
    expect(plan({})).toMatchObject({ ok: false, status: 400, error: 'nothing_to_edit' });
  });

  test('a key this route does not edit is named, not ignored', () => {
    expect(plan({ label: 'renamed' })).toMatchObject({
      ok: false,
      status: 400,
      error: 'unknown_field',
      detail: '"label" is not editable here — this route edits "target" and "storeId"',
    });
  });

  test('fields that would be drawn must stay on one line and in range', () => {
    expect(plan({ target: 'a\nb' })).toMatchObject({ status: 400, error: 'invalid_target' });
    expect(plan({ target: 'x'.repeat(201) })).toMatchObject({ error: 'invalid_target' });
    expect(plan({ storeId: 'no spaces allowed' })).toMatchObject({ status: 400, error: 'invalid_store_id' });
    expect(plan({ storeId: '-leading' })).toMatchObject({ error: 'invalid_store_id' });
    expect(plan({ storeId: 'x'.repeat(65) })).toMatchObject({ error: 'invalid_store_id' });
  });

  test('a board id another file row holds is not shared', () => {
    expect(plan({ storeId: 'machine-b' }, 'local')).toEqual({
      ok: false,
      status: 409,
      error: 'store_id_taken',
      detail: 'board machine id "machine-b" is already used by machine-b',
    });
  });

  test('a board id only the cache knows about is not shared either', () => {
    const rows: ExistingRow[] = [
      ...cacheRows(),
      { id: 'ghost', label: 'a deleted row still in the cache', hc_name: null, store_id: 'ghost' },
    ];
    expect(plan({ storeId: 'ghost' }, 'local', { rows })).toMatchObject({
      ok: false,
      status: 409,
      error: 'store_id_taken',
    });
  });

  test('keeping the row\'s own board id is not a collision', () => {
    expect(plan({ storeId: 'vps', target: 'local' }, 'local')).toMatchObject({ ok: true });
  });
});

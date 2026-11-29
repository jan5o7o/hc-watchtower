// The rules that decide whether a discovered machine can be registered, and what
// the two rows say once it is.
//
// Everything here is pure — the core's list, this gateway's rows and the registry
// file's rows go in, a plan or a refusal comes out — so the file imports the
// module (and therefore `config.ts` + `db.ts`) only for the two exported
// functions. It is run by `test:unit`, which preloads `tests/preload.ts` so the
// cache it touches is a scratch one.
import { describe, expect, test } from 'bun:test';

import { machineSlug, planRegistration, rowsWithMachine, type CoreMachineLine } from './registerMachine';

const core: CoreMachineLine[] = [
  { name: 'machine-b', state: 'connected', target: 'deploy@machine-b' },
  { name: 'machine-b-hc', state: 'connected', target: 'machine-b' },
  { name: 'offline-box', state: 'disconnected', target: null },
];

const plan = (patch: Record<string, unknown> = {}, extra: Partial<Parameters<typeof planRegistration>[0]> = {}) =>
  planRegistration({
    input: { name: 'machine-b', ...patch },
    core,
    rows: [],
    fileRows: [],
    ...extra,
  });

describe('machineSlug', () => {
  test('keeps a name hc already made an identifier', () => {
    expect(machineSlug('machine-b')).toBe('machine-b');
    expect(machineSlug('machine-b-hc')).toBe('machine-b-hc');
    expect(machineSlug('machine-c')).toBe('machine-c');
  });

  test('folds everything else to a dash, and never ends on one', () => {
    expect(machineSlug('Mac Book Air')).toBe('mac-book-air');
    expect(machineSlug('  weird__name  ')).toBe('weird-name');
    expect(machineSlug('deploy@machine-b')).toBe('deploy-machine-b');
    expect(machineSlug('---')).toBe('');
    expect(machineSlug('')).toBe('');
  });

  test('a long name is trimmed to an id, not to a dash', () => {
    const id = machineSlug(`${'a'.repeat(31)}-trailing`);
    expect(id.length).toBeLessThanOrEqual(32);
    expect(id.endsWith('-')).toBe(false);
  });
});

describe('planRegistration — the row a discovered machine becomes', () => {
  test('uses what the core already says, so one tap is the common case', () => {
    const result = plan();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.seed).toEqual({
      id: 'machine-b',
      label: 'machine-b',
      target: 'deploy@machine-b',
      host_kind: 'hc',
      hc: 'machine-b',
      store_id: 'machine-b',
      session: null,
      notes: 'registered from the machines page (the core dials it as machine-b)',
    });
    expect(result.plan.store).toEqual({
      id: 'machine-b',
      label: 'machine-b',
      target: 'deploy@machine-b',
      hcMachine: 'machine-b',
      tags: [],
      supervisor: 'herdr-core',
    });
  });

  test('a label is a display string, and the hc name is not taken from it', () => {
    const result = plan({ label: 'm4 air (machine-b)' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.seed.label).toBe('m4 air (machine-b)');
    expect(result.plan.seed.hc).toBe('machine-b');
    expect(result.plan.seed.id).toBe('machine-b');
  });

  test('no ssh target is an answer: the board still gets a name to draw', () => {
    const result = plan({ target: null });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.seed.target).toBeNull();
    // The store column is NOT NULL and means "how ssh reaches it"; a machine this
    // gateway has no path to says its own name rather than inventing an address.
    expect(result.plan.store?.target).toBe('machine-b');
  });

  test('an empty board id registers locally and says the board will not know it', () => {
    const result = plan({ storeId: null });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.seed.store_id).toBeNull();
    expect(result.plan.store).toBeNull();
  });
});

describe('planRegistration — refusals', () => {
  test('a name the core does not dial, in the core\'s words', () => {
    const result = plan({ name: 'mini' });
    expect(result).toEqual({
      ok: false,
      status: 404,
      error: 'unknown_core_machine',
      detail: 'the hc core does not dial "mini" — it dials "machine-b", "machine-b-hc", "offline-box"',
    });
  });

  test('the core dialling nothing says that, instead of listing nothing', () => {
    const result = plan({}, { core: [] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.detail).toBe('the hc core does not dial "machine-b" — it dials nothing');
  });

  test('already in the cache', () => {
    const result = plan({}, { rows: [{ id: 'machine-b', label: 'machine-b (m4 air)', hc_name: 'machine-b' }] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(409);
    expect(result.error).toBe('already_registered');
    expect(result.detail).toContain('machine-b (m4 air)');
  });

  test('already in machines.json but not yet in the cache', () => {
    const result = plan({}, { fileRows: [{ id: 'm4', label: 'm4 air', hc: 'machine-b' }] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('already_registered');
    expect(result.detail).toContain('m4');
  });

  test('an id another machine already holds is not shared', () => {
    const result = plan({}, { rows: [{ id: 'machine-b', label: 'the old m4', hc_name: 'some-other-core-name' }] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(409);
    expect(result.error).toBe('id_taken');
    expect(result.detail).toContain('the old m4');
  });

  test('a body that is not an object', () => {
    expect(planRegistration({ input: [], core, rows: [], fileRows: [] })).toMatchObject({
      ok: false,
      status: 400,
      error: 'invalid_body',
    });
  });

  test('a missing or blank name', () => {
    expect(planRegistration({ input: {}, core, rows: [], fileRows: [] })).toMatchObject({
      error: 'name_required',
    });
    expect(plan({ name: '   ' })).toMatchObject({ error: 'name_required' });
  });

  test('fields that would be drawn, not resolved, must stay on one line', () => {
    expect(plan({ label: 'two\nlines' })).toMatchObject({ status: 400, error: 'invalid_label' });
    expect(plan({ label: '' })).toMatchObject({ error: 'invalid_label' });
    expect(plan({ target: 'a\nb' })).toMatchObject({ error: 'invalid_target' });
    expect(plan({ target: 'x'.repeat(201) })).toMatchObject({ error: 'invalid_target' });
    expect(plan({ storeId: 'no spaces allowed' })).toMatchObject({ error: 'invalid_store_id' });
  });
});

describe('rowsWithMachine', () => {
  test('appends the new row and leaves the rest in order', () => {
    const rows = [{ id: 'local', label: 'vps' }, { id: 'pop', label: 'machine-b' }];
    const result = rowsWithMachine(rows, planSeed());
    expect(result.added).toBe(true);
    expect(result.rows.map((row) => row.id)).toEqual(['local', 'pop', 'machine-b']);
  });

  test('a file that already has the id is left alone — a retry is not a duplicate', () => {
    const result = rowsWithMachine([{ id: 'machine-b' }], planSeed());
    expect(result.added).toBe(false);
    expect(result.rows).toHaveLength(1);
  });
});

/** The seed every `rowsWithMachine` case registers. */
function planSeed() {
  const result = plan();
  if (!result.ok) throw new Error('the fixture must plan');
  return result.plan.seed;
}

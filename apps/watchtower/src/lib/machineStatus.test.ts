// Is this machine answering? — the badge's liveness dot, in one rule.
//
// Three answers and one silence, and every branch is a different claim about the
// world. The case this exists for is the middle one: a fleet read that has not
// landed is `unknown`, never `offline`, because accusing a machine before the
// answer is in is the failure the app's three-reasons rule exists to prevent.
import { describe, expect, test } from 'bun:test';
import { MACHINE_STATUS_DOT, livenessByKey, machineStatus } from './machineStatus';

const fleet = new Map([
  ['local', { reachable: true }],
  ['machine-b', { reachable: false }],
]);

describe('machineStatus', () => {
  test('online while the fleet read says the machine answers', () => {
    expect(machineStatus('local', fleet)).toBe('online');
  });

  test('offline when the read landed and says it does not', () => {
    expect(machineStatus('machine-b', fleet)).toBe('offline');
  });

  test('offline when a landed read does not list the machine at all', () => {
    // Absence is "nothing answered", not "no opinion" — the same reading
    // `machineOptionLabel` gives a picker.
    expect(machineStatus('mini', fleet)).toBe('offline');
  });

  test('unknown until the read lands — never offline', () => {
    expect(machineStatus('machine-b', null)).toBe('unknown');
  });

  test('nothing at all for a machine this gateway has no row for', () => {
    // A project's space on a machine `machines.json` does not name: there is no
    // row to ask about, so the badge draws no dot rather than a red one.
    expect(machineStatus(null, fleet)).toBeNull();
    expect(machineStatus(undefined, fleet)).toBeNull();
    expect(machineStatus('', fleet)).toBeNull();
    // Even before the read lands: an unknown machine is not "unknown yet".
    expect(machineStatus(null, null)).toBeNull();
  });
});

describe('livenessByKey', () => {
  const payload = [
    // The core's own host: one id, no aliases (its `core_name` is null).
    { id: 'local', storeId: 'vps', coreName: null, reachable: true },
    // Registered the usual way: two spellings for one machine.
    { id: 'pop', storeId: 'machine-b', coreName: 'machine-b', reachable: false },
    // A machine the core dials and the registry has no row for: its id is
    // `core:<name>`, so the core's own name is the only spelling a project can
    // have written down — and the machines page's own header calls that "register
    // me", not "does not exist".
    { id: 'core:machine-b', storeId: null, coreName: 'machine-b', reachable: false },
  ];

  test('answers in both vocabularies, so a badge labelled with either finds its machine', () => {
    const map = livenessByKey(payload);
    expect(machineStatus('pop', map)).toBe('offline');
    expect(machineStatus('machine-b', map)).toBe('offline');
    expect(machineStatus('vps', map)).toBe('online');
    expect(machineStatus('local', map)).toBe('online');
    expect(machineStatus('machine-b', map)).toBe('offline');
    expect(machineStatus('core:machine-b', map)).toBe('offline');
  });

  test('a canonical id is never overwritten by another machine’s alias', () => {
    // Two machines must not answer for one another's id, which is the rule
    // `machineColorMap` keeps for the same reason.
    const map = livenessByKey([
      { id: 'mini', storeId: 'mini', coreName: null, reachable: true },
      { id: 'elsewhere', storeId: 'mini', coreName: 'mini', reachable: false },
    ]);
    expect(machineStatus('mini', map)).toBe('online');
  });

  test('a machine the payload never mentions is offline once the read has landed', () => {
    // Silence from a read that arrived is an answer: nothing answered.
    expect(machineStatus('zflip', livenessByKey(payload))).toBe('offline');
  });
});

describe('MACHINE_STATUS_DOT', () => {
  test('is the app’s one status token per state: green, red, grey', () => {
    expect(MACHINE_STATUS_DOT).toEqual({
      online: 'dot-up',
      offline: 'dot-down',
      unknown: 'dot-unknown',
    });
  });
});

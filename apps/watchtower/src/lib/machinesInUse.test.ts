// The header's machine chips: where the project is, not where it may go.
//
// The live fleet has four eligible machines per project and one or two actual
// placements, so the interesting cases are the ones hidden by `ranked` alone.
import { describe, expect, test } from 'bun:test';
import { machinesInUse, machinesOnRecord } from './machinesInUse';

const ranked = ['vps', 'mini', 'machine-b', 'zflip'];
// gateway ids, as `/api/sessions` reports them: `vps` is watchtower's name for
// the gateway's `local`.
const gatewayIds = new Map([
  ['vps', 'local'],
  ['mini', 'mini'],
  ['machine-b', 'machine-b'],
  ['zflip', 'zflip'],
]);
const gatewayIdFor = (storeId: string) => gatewayIds.get(storeId);

describe('machinesInUse', () => {
  test('a project with nothing placed has no machines to show under its name', () => {
    expect(machinesInUse(ranked, [], [], gatewayIdFor)).toEqual([]);
  });

  test('a workspace row is enough on its own', () => {
    expect(machinesInUse(ranked, [{ machineId: 'machine-b' }], [], gatewayIdFor)).toEqual(['machine-b']);
  });

  test('a session started there is enough on its own, through the id bridge', () => {
    // `local` is the gateway id for watchtower's `vps`: the session must light up
    // the `vps` chip, not be silently dropped.
    expect(machinesInUse(ranked, [], ['local'], gatewayIdFor)).toEqual(['vps']);
  });

  test('an unknown machine id matches nothing instead of matching everything', () => {
    expect(machinesInUse(ranked, [{ machineId: 'nowhere' }], ['nowhere'], gatewayIdFor)).toEqual([]);
  });

  test('keeps ranked order, and both signals merge without repeats', () => {
    expect(
      machinesInUse(
        ranked,
        [{ machineId: 'mini' }, { machineId: 'zflip' }],
        ['local', 'mini'],
        gatewayIdFor,
      ),
    ).toEqual(['vps', 'mini', 'zflip']);
  });
});

// The details tab's record: where the project has a space, plus the machine the
// policy prefers. Not the whole ranked list — that is the placement card's job.
describe('machinesOnRecord', () => {
  test('a permissive policy with nothing placed and no default names no machine', () => {
    // The bug this pins: four eligible machines used to be printed as if the
    // project had a checkout on each.
    expect(machinesOnRecord(ranked, [], [])).toEqual([]);
  });

  test('a space is enough on its own, with no default machine', () => {
    expect(machinesOnRecord(ranked, [], [{ machineId: 'machine-b' }])).toEqual(['machine-b']);
  });

  test('the default machine is listed even where nothing is placed yet', () => {
    expect(machinesOnRecord(ranked, ['mini'], [])).toEqual(['mini']);
  });

  test('both merge without repeats, in the operator\'s preference order', () => {
    expect(
      machinesOnRecord(ranked, ['mini'], [{ machineId: 'machine-b' }, { machineId: 'mini' }]),
    ).toEqual(['mini', 'machine-b']);
  });

  test('a default the policy no longer ranks is dropped, a placed one is not', () => {
    // A forbidden default cannot be where work starts; a checkout that is there
    // is still there, and the placement card says why it may not be used.
    expect(machinesOnRecord(['vps', 'mini'], ['machine-b'], [{ machineId: 'machine-b' }])).toEqual([
      'machine-b',
    ]);
    expect(machinesOnRecord(['vps', 'mini'], ['machine-b'], [])).toEqual([]);
  });
});

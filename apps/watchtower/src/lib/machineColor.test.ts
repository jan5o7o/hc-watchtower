// The machine dot's rules, pinned: a palette that stays apart, one colour per
// machine, and the two vocabularies resolved to the same one.
//
// These are claims about a mark a person reads at a glance, so they are checked
// rather than trusted — the same reason `themes.test.ts` pins the mark's colour.
import { describe, expect, test } from 'bun:test';
import {
  MACHINE_CHROMA,
  MACHINE_HUES,
  MACHINE_LIGHTNESS,
  MACHINE_SLOT_STRIDE,
  colorForMachine,
  machineColorAt,
  machineColorMap,
  machineSlot,
  type MachineIds,
} from './machineColor';

const hueOf = (color: string): number => Number(color.split(' ').at(-1)?.replace(')', ''));

describe('the machine palette', () => {
  test('is ten hues, all distinct', () => {
    expect(MACHINE_HUES).toHaveLength(10);
    expect(new Set(MACHINE_HUES).size).toBe(MACHINE_HUES.length);
  });

  test('keeps neighbouring slots at least 25° apart, so 8px dots stay apart', () => {
    // Circular gaps, because the last slot meets the first.
    const sorted = [...MACHINE_HUES].sort((a, b) => a - b);
    const gaps = sorted.map((hue, i) => {
      const next = sorted[(i + 1) % sorted.length] + (i === sorted.length - 1 ? 360 : 0);
      return next - hue;
    });
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(25);
  });

  test('every colour is an oklch at the pinned lightness and chroma', () => {
    // The two values that keep a dot legible on white and on near-black. If one
    // moves, every machine gets a hue at the wrong brightness.
    for (let i = 0; i < MACHINE_HUES.length; i += 1) {
      expect(machineColorAt(i)).toBe(
        `oklch(${MACHINE_LIGHTNESS} ${MACHINE_CHROMA} ${MACHINE_HUES[machineSlot(i)]})`,
      );
    }
  });

  test('the first machines are a third of the wheel apart, not neighbours', () => {
    // The stride must be coprime with the palette, or slots repeat early and two
    // machines share a dot before the palette is spent.
    expect(MACHINE_SLOT_STRIDE % MACHINE_HUES.length).not.toBe(0);
    expect(new Set(Array.from({ length: MACHINE_HUES.length }, (_, i) => machineSlot(i))).size).toBe(
      MACHINE_HUES.length,
    );
    // Our fleet's own case: the first four slots are far from each other.
    const first = [0, 1, 2, 3].map(machineSlot);
    expect(first).toEqual([0, 3, 6, 9]);
  });

  test('cycles past the palette, and negative indexes are not undefined', () => {
    expect(machineColorAt(MACHINE_HUES.length)).toBe(machineColorAt(0));
    expect(machineColorAt(-1)).toBe(machineColorAt(MACHINE_HUES.length - 1));
  });
});

describe('one colour per machine', () => {
  const fleet: MachineIds[] = [
    { id: 'local', storeId: 'vps' },
    { id: 'pop', storeId: 'machine-b' },
    { id: 'mini', storeId: 'mini' },
    { id: 'm4', storeId: 'machine-d' },
  ];

  test('a fleet of machines gets distinct colours', () => {
    const colors = machineColorMap(fleet);
    const assigned = fleet.map((machine) => colors.get(machine.storeId ?? machine.id));
    expect(new Set(assigned).size).toBe(fleet.length);
  });

  test('both spellings of a machine answer with its colour', () => {
    const colors = machineColorMap(fleet);
    expect(colors.get('local')).toBe(colors.get('vps'));
    expect(colors.get('pop')).toBe(colors.get('machine-b'));
  });

  test('the assignment is the fleet order, so a reordered read changes nothing', () => {
    const forward = machineColorMap(fleet);
    const backward = machineColorMap([...fleet].reverse());
    for (const machine of fleet) {
      expect(backward.get(machine.id)).toBe(forward.get(machine.id));
    }
    // Sorted keys, so the first slot belongs to the alphabetically first key.
    expect(machineColorMap([{ id: 'zz', storeId: null }]).get('zz')).toBe(machineColorAt(0));
  });

  test('a core-only machine has no store id and is still coloured', () => {
    const colors = machineColorMap([{ id: 'core:scratch', storeId: null }]);
    expect(colors.get('core:scratch')).toBe(machineColorAt(0));
  });

  test('a core-only machine answers to the core name a project may name it by', () => {
    // No registry row, so no store id here — but the store may still hold a space
    // on `machine-b`, and the card on the machines page has a colour already.
    const colors = machineColorMap([
      { id: 'local', storeId: 'vps' },
      { id: 'core:machine-b', storeId: null, coreName: 'machine-b' },
    ]);
    expect(colors.get('machine-b')).toBe(colors.get('core:machine-b'));
  });

  test('a registered machine\'s store id is not stolen by another row\'s core name', () => {
    const colors = machineColorMap([
      { id: 'local', storeId: 'vps' },
      { id: 'pop', storeId: 'machine-b', coreName: 'machine-c' },
      { id: 'core:machine-c', storeId: null, coreName: 'machine-c' },
    ]);
    // Sorted canonical keys: `core:machine-c`, `machine-b`, `vps`.
    expect(colors.get('core:machine-c')).toBe(machineColorAt(0));
    // `machine-b` is canonical, so the core-only row's alias cannot claim it.
    expect(colors.get('machine-b')).toBe(machineColorAt(1));
  });

  test('a canonical key wins over an alias that spells the same string', () => {
    // `machine-b` is one machine's gateway id and another's store id. The store id is
    // what the assignment was made for, so the alias must not steal its colour.
    const colors = machineColorMap([
      { id: 'machine-b', storeId: 'alias-a' },
      { id: 'other', storeId: 'machine-b' },
    ]);
    // Sorted canonical keys: `store-a`, then `machine-b`.
    expect(colors.get('alias-a')).toBe(machineColorAt(0));
    expect(colors.get('machine-b')).toBe(machineColorAt(1));
    // …and the second machine's gateway id is an alias of that same colour.
    expect(colors.get('other')).toBe(machineColorAt(1));
  });

  test('a machine the fleet does not know answers null — no invented colour', () => {
    const colors = machineColorMap(fleet);
    expect(colorForMachine(colors, 'nowhere')).toBeNull();
    expect(colorForMachine(colors, null)).toBeNull();
    expect(colorForMachine(colors, '')).toBeNull();
  });

  test('the same fleet is the same map, hue for hue', () => {
    const a = machineColorMap(fleet);
    const b = machineColorMap(fleet);
    expect([...a.entries()]).toEqual([...b.entries()]);
    // …and the hues really are ten different oklch values, not one reused.
    expect(new Set([...a.values()]).size).toBe(4);
    for (const color of a.values()) {
      expect(hueOf(color)).toBeGreaterThanOrEqual(0);
      expect(hueOf(color)).toBeLessThan(360);
    }
  });
});

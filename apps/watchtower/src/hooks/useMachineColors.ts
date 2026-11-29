// The fleet's colours, from the fleet read the app already makes.
//
// Both readers of a machine dot — the machines page and a project's row — ask
// for the same machine by a different id, so the palette has to be built from a
// payload that carries both spellings: `/api/machines/live` (a machine's `id`
// here, its `store_id` in the store). That is the same query `useMachineLiveness`
// reads, so a dot costs no request of its own and the two pages cannot disagree
// about which colour a machine has.
//
// The assignment is `machineColorMap`'s: the machine keys, sorted, in order —
// see `lib/machineColor.ts` for why the order and not a hash.
import { useMemo } from 'react';
import { colorForMachine, machineColorMap, type MachineIds } from '../lib/machineColor';
import { useLiveMachines } from './useLiveMachines';

export interface MachineColors {
  /** The machine's colour, or null when this fleet has no such machine. */
  colorFor(key: string | null | undefined): string | null;
  /** The fleet read has landed. Before it has, every dot is absent rather than wrong. */
  ready: boolean;
}

/** Every dot a reader asks for, resolved from the live payload's own machines. */
export function useMachineColors(): MachineColors {
  const query = useLiveMachines();

  return useMemo(() => {
    const machines: MachineIds[] = (query.data?.machines ?? []).map((machine) => ({
      id: machine.id,
      storeId: machine.store_id ?? null,
      // A core-only machine is keyed by its `core:<name>` id; a project may still
      // name it by the core's own name, which is the alias that joins the two.
      coreName: machine.core_name,
    }));
    const colors = machineColorMap(machines);
    return {
      ready: Boolean(query.data),
      colorFor: (key) => colorForMachine(colors, key),
    };
  }, [query.data]);
}

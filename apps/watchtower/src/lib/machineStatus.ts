// Is this machine answering? — one rule, three answers, no colour.
//
// A project's machine badge names a machine and carries its colour (identity:
// *which* machine). This is the other question a reader asks of that badge (state:
// *is it there*), and the two must not be confused — `lib/machineColor.ts` says
// the same thing from the other side, because a colour that meant "down" would
// be a status token used as an identifier.
//
// The rule is three answers, never two, and each is what the page can actually
// say:
//
//   * `online`  — the fleet read says this machine answers.
//   * `offline` — the fleet read landed and says it does not, or does not list it
//                 at all. Absence from a landed payload means nothing answered,
//                 which is the same reading `machineOptionLabel` gives a picker.
//   * `unknown` — the read has not landed yet ("cannot ask"), which is *not* the
//                 same fact as "down" and must never be drawn as one. It is the
//                 same three-reasons rule pi's own banner keeps
//                 (missing / broken / unreachable).
//
// `null` is the fourth answer and it is not a status: a machine this gateway has
// no row for (a project's space on a machine `machines.json` does not name) has
// nothing to ask about, so it draws no dot at all rather than a red one claiming
// something about a machine this process cannot see.

export type MachineStatus = 'online' | 'offline' | 'unknown';

/** The dot for each status — one status token each, the app's existing three. */
export const MACHINE_STATUS_DOT: Record<MachineStatus, string> = {
  online: 'dot-up',
  offline: 'dot-down',
  unknown: 'dot-unknown',
};

/** What the live payload has to say about a machine, as far as this rule needs. */
export type Reachability = Map<string, { reachable: boolean }>;

/**
 * A landed fleet read as a lookup that answers in either vocabulary.
 *
 * A project speaks the board's ids (`machine-a`) and sessions speak this gateway's
 * (`pop`), while the payload carries a machine's `id` *and* its two aliases — the
 * same three spellings `lib/machineColor.ts` joins. So the map is built from the
 * payload's own fields rather than from a guess: a badge labelled `machine-a` asks
 * for `machine-a`, and a machine the core dials but this registry has no row for
 * (`core:<name>`) still answers under the name a project wrote down.
 *
 * Canonical keys win: an `id` is nobody's alias, so the alias pass only fills
 * gaps — the rule `machineColorMap` keeps, for the same reason (two machines must
 * not answer for one another's id).
 */
export function livenessByKey(
  machines: Array<{ id: string; storeId: string | null; coreName: string | null; reachable: boolean }>,
): Reachability {
  const map: Reachability = new Map();
  for (const machine of machines) map.set(machine.id, { reachable: machine.reachable });
  for (const machine of machines) {
    for (const alias of [machine.storeId, machine.coreName]) {
      if (alias && !map.has(alias)) map.set(alias, { reachable: machine.reachable });
    }
  }
  return map;
}

/**
 * `machineId` is the id the badge is labelled with — either vocabulary, both are
 * keys of a map from `livenessByKey` — and `liveness` is that read, `null` until
 * it lands.
 */
export function machineStatus(
  machineId: string | null | undefined,
  liveness: Reachability | null,
): MachineStatus | null {
  // Not in this gateway's registry: there is no row to ask about.
  if (!machineId) return null;
  // The read has not landed: unknown, and unknown is not "offline".
  if (!liveness) return 'unknown';
  return liveness.get(machineId)?.reachable ? 'online' : 'offline';
}

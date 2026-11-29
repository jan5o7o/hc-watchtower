// A colour per machine, so a dot can say *which machine* without a word.
//
// Two pages ask the same question: the machines view ("which machine is this?")
// and a project row ("where does this project live?"). Both draw the same dot,
// so both resolve it here, from one palette.
//
// **Colours are identity, not state.** Reachability, a live workspace and a
// pending run are state, and each already has its own colour (`--color-success`,
// `--color-warning`, `--color-destructive`) in a dot that means exactly one
// thing. A machine's dot is a categorical mark beside it, never a replacement
// for it — which is why the palette is pinned oklch values rather than Base24
// slots: `base08`/`base0A`/`base0B` are the *status* tokens, and a machine tinted
// with one of them would say "down" or "waiting" on a healthy machine.
//
// Lightness and chroma are fixed (0.62 / 0.15) for the same reason: those are
// the two values that keep every hue legible as an 8 px dot on both ends of the
// app's palettes — a white card in the light schemes, a near-black one in the
// dark ones — so a scheme change never turns a machine invisible. The numbers are
// measured, not felt: WCAG's floor for non-text graphics is 3:1, and at 0.70 the
// worst hue was 2.41:1 on white. At 0.62 the whole palette is 3.2–3.9:1 on a
// white card and 4.7–5.8:1 on the darkest scheme's surface, so one constant
// serves both ends and the dot never needs a second style.
//
// **The assignment is the fleet's order, not a hash.** Machines are keyed by
// their own ids, sorted, and handed slots in that order — then stepped through
// the palette by `MACHINE_SLOT_STRIDE`, so the machines that end up next to each
// other in a list get hues a third of the wheel apart instead of neighbouring
// ones. The same fleet always yields the same colours (a poll, a reload, another
// tab) and no two machines share one while the palette lasts. A hash would
// survive an insertion but collide often: ten hues give four machines a
// coin-flip's chance of a duplicate (1 − 10·9·8·7/10⁴ ≈ 50 %), which is the one
// failure this mark must not have. The cost is honest and worth stating: a
// machine whose key sorts before others and appears later can re-colour the ones
// behind it. The durable address is the machine's name; the dot is a glance, not
// an identifier.

/**
 * Ten hues, ~35° apart, chosen to stay apart at 8 px rather than to look pretty
 * on a swatch card. Ten is the fleet's own ceiling: beyond it the palette cycles
 * and two machines share a dot, which is visible in the view and true to the
 * assignment rather than hidden.
 */
export const MACHINE_HUES = [270, 235, 200, 168, 130, 95, 62, 28, 352, 320] as const;

/**
 * The fixed lightness/chroma every machine hue is drawn at: WCAG's 3:1 floor on a
 * white card (3.2:1 at worst) and still 4.7:1 on the darkest scheme's surface.
 * Changing either value is a re-measurement, not a taste call.
 */
export const MACHINE_LIGHTNESS = 0.62;
export const MACHINE_CHROMA = 0.15;

/**
 * How far down the palette each machine steps.
 *
 * Consecutive machines are the ones a reader compares: the fleet's names sort
 * next to each other, and two projects on adjacent machines sit next to each
 * other in a list. Handing out slots in order would give those two the palette's
 * *nearest* pair (35° apart), which is exactly backwards. So the assignment walks
 * the palette in strides of three, which is coprime with ten: every slot is used
 * before any repeats, and the first machines get hues a third of the wheel apart
 * (270, 168, 62, 320 …) instead of neighbours.
 */
export const MACHINE_SLOT_STRIDE = 3;

/** Which palette slot the `index`-th machine takes. */
export function machineSlot(index: number): number {
  const size = MACHINE_HUES.length;
  const at = Math.trunc(index) * MACHINE_SLOT_STRIDE;
  return ((at % size) + size) % size;
}

/** The colour of the `index`-th machine, cycling when the fleet outgrows the palette. */
export function machineColorAt(index: number): string {
  return `oklch(${MACHINE_LIGHTNESS} ${MACHINE_CHROMA} ${MACHINE_HUES[machineSlot(index)]})`;
}

/** The ids a machine answers to, from either vocabulary. */
export interface MachineIds {
  /** This gateway's id (`local`, `pop`) — sessions and the compose form use it. */
  id: string;
  /** The store id (`vps`, `machine-a`) — projects, spaces and placement use it. */
  storeId: string | null;
  /**
   * The core's own name (`machine-a-hc`, `machine-c`), for a machine the core dials
   * that `machines.json` has no row for. Such a machine has no store id here, yet
   * a project's space can still name it — the store was given that id by whoever
   * placed the project there, and the fleet's habit is to name the machine after
   * the core's. The alias is safe because a *canonical* key always wins: a
   * registered machine's store id is never overwritten by another row's name.
   */
  coreName?: string | null;
}

/**
 * Every spelling of every machine, resolved to the one colour that machine owns.
 *
 * A machine is keyed by its store id when it has one (the id a project's space
 * carries) and by the gateway id otherwise (a core-only machine, which cannot
 * own a project but still gets its dot on its own card). Both spellings are
 * aliases of that key, so a caller may pass whichever id it holds — which is the
 * whole trap this app has fallen into twice: a gateway id in a store field names
 * a machine that does not exist.
 *
 * Canonical keys win over aliases if the two vocabularies ever collide, because
 * the canonical key is the one the assignment was made for.
 */
export function machineColorMap(machines: readonly MachineIds[]): Map<string, string> {
  const perMachine = machines.map((machine) => ({
    key: machine.storeId ?? machine.id,
    machine,
  }));
  const keys = [...new Set(perMachine.map((entry) => entry.key))].sort((a, b) => a.localeCompare(b));

  const out = new Map<string, string>();
  keys.forEach((key, index) => out.set(key, machineColorAt(index)));

  for (const { key, machine } of perMachine) {
    const color = out.get(key);
    if (!color) continue;
    for (const spelling of [machine.id, machine.storeId, machine.coreName]) {
      if (spelling && !out.has(spelling)) out.set(spelling, color);
    }
  }
  return out;
}

/**
 * A machine's colour as a CSS colour, or null when the machine is not in the
 * fleet at all.
 *
 * Null means "no claim": a project whose default space names a machine this
 * gateway cannot see gets no dot, because a colour invented for it would say the
 * machine exists. The row still names the machine in its chips, which is what a
 * reader can act on.
 */
export function colorForMachine(
  colors: Map<string, string>,
  key: string | null | undefined,
): string | null {
  if (!key) return null;
  return colors.get(key) ?? null;
}

/**
 * The machine id a core machine name becomes, as the register form prefills it.
 *
 * A copy of `server/registerMachine.ts`'s `machineSlug`, and a copy on purpose:
 * the gateway ships as a flat tarball without `src/`, so neither side can import
 * the other. This one exists only to prefill the board-id field — the server is
 * still the one that decides — and `machineSlug.test.ts` fails if the two ever
 * disagree, which is the same arrangement `sessionName.ts` has with the
 * session's terminal name.
 */
export function machineSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
}

// What hc will call this session — an assigned name, not the phrase typed.
//
// The name field takes a phrase ("fix the login redirect"), and that phrase is
// the session's *title*: it is what the list shows and what a person reads. hc
// takes an identifier, and since 2026-11-14 that identifier is assigned by the
// gateway, per session: `wt-<row>-<tag>` (`server/sessions/name.ts` →
// `terminalName`). Two sessions with one title no longer share one name, which
// is what used to make a create fail with `name_taken` and what made two
// terminals in one folder impossible to tell apart.
//
// So the form cannot *preview* the name: the row's number and the random tag
// exist only once the row does. What it can do — and must, because a phrase that
// looks like a name and is not one reads as a silent rewrite — is say that the
// name is assigned, and show the shape.
//
// `sessionSlug` stays here because it is still the *default title* of a session
// created from a project (a folder-shaped phrase rather than an empty box). It is
// pinned to the gateway's copy by `sessionName.test.ts`.
export function sessionSlug(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[^a-z]+/, '')
    .replace(/[-_]+$/, '')
    .slice(0, 32);
  return cleaned.length > 0 ? cleaned : 'watchtower-…';
}

/** The shape of the name hc gets, shown as an example rather than a promise. */
export const ASSIGNED_NAME_SHAPE = 'wt-22-e3w3';

/**
 * The line under the name field, or `null` while the field is empty.
 *
 * Silence on an empty box: there is no session yet, so there is nothing to
 * explain. A filled one gets one line naming what hc will be given — an
 * identifier with a number and a random tag, not the phrase above it.
 */
export function nameHint(name: string): string | null {
  return name.trim() ? ASSIGNED_NAME_SHAPE : null;
}

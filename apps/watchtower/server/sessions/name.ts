// What a session is *called*, and what hc is *told* to call it.
//
// Those are two different strings, and conflating them is how a name typed with
// spaces came out of the UI as `space-test-two-words` — readable in a terminal
// list, not in a session list. A person names a session the way they would name
// a document ("fix the login redirect"); hc wants an identifier that matches
// `[a-z][a-z0-9_-]{0,31}` because it is also how the terminal is addressed
// (`hc get <name>`, `hc send <name>`) and how an operator recognises it in
// `hc ls`. So the name is kept as typed (the row's `title`) and the slug is
// derived, behind the scenes, for hc.
//
// This module is pure and dependency-free on purpose: the client needs the same
// rule to *show* which name hc will get, and `src/lib/sessionName.ts` is its
// copy. `src/lib/sessionName.test.ts` asserts the two agree, so a change in one
// place cannot silently drift from the other.
//
// The rule itself is old (it used to live in lifecycle.ts as `agentNameFor`) and
// each step is load-bearing:
//   * lowercase, because `hc run --name Review` is refused;
//   * anything outside `[a-z0-9_-]` — spaces, dots, slashes, accents, emoji —
//     becomes `-`, so "fix: login" and "fix login" do not become two names;
//   * repeated dashes collapse, since hc itself collapses them when it stores a
//     name (`under-project-view-remove--4a39` arrives as `…remove-4a39`) and the
//     join on a terminal name compares the collapsed form;
//   * a leading run of non-letters is dropped — hc requires the first character
//     to be a letter, and "2fa setup" must not become an invalid `2fa-setup`;
//   * trailing separators are dropped;
//   * 32 characters at most, hc's limit for a terminal name;
//   * an empty result falls back to a unique `watchtower-xxxxxx`, because a name
//     of pure punctuation is still a session somebody asked for.
export function sessionSlug(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[^a-z]+/, '')
    .replace(/[-_]+$/, '')
    .slice(0, 32);
  return cleaned.length > 0 ? cleaned : `watchtower-${Date.now().toString(36).slice(-6)}`;
}

/**
 * The name as it is *shown*: what was typed, with the whitespace a phone
 * keyboard adds tidied away. Never the slug — the whole point is that the two
 * differ.
 */
export function sessionTitle(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/**
 * The name an existing row keeps when it is resumed.
 *
 * Old rows stored the slug as their title (before the split above), so a title
 * that is already a slug comes back unchanged through `sessionSlug`.
 */
export const agentNameFor = sessionSlug;

/**
 * The name hc is given for a session a person starts: `wt-<id>-<tag>`.
 *
 * It is an **assigned identifier, not the phrase typed** — the phrase is the
 * row's `title` and reaches hc as a `--label`. The change is the fix for a real
 * mix-up, not a style: the slug used to be the identity, so two sessions with
 * the same title (on one gateway, or on another gateway sharing the fleet; or
 * the project's default name reused a week later) were one hc name, and
 * `hc run` answers a taken name with `name_taken` — a create that fails for a
 * reason nobody can see from the app, or, worse, two sessions that look alike in
 * `hc ls` while their transcripts are told apart by guesswork.
 *
 * The three parts each carry a fact:
 *   * `wt` — this terminal is watchtower's, so an operator reading `hc ls`
 *     knows whose it is before reading the rest;
 *   * `<id>` — the row's own sqlite number, which is stable, survives a rename
 *     of the title, and is what a person quotes when asking about a session;
 *   * `<tag>` — four random characters, so two *gateways* cannot compose the
 *     same name for their own rows. A numeric id alone repeats across hosts:
 *     prod's row 22 and stage's row 22 are different sessions in one fleet.
 *
 * Pinned by `src/lib/sessionName.test.ts`: shape, charset, and hc's rules (a
 * leading letter, 32 characters at most).
 */
export function terminalName(seq: number, tag: string): string {
  const digits = Number.isFinite(seq) && seq > 0 ? String(Math.trunc(seq)) : '0';
  const tail = tag.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4);
  // A tag can only be empty if a caller passes one that is: never end a name on
  // a separator, because `wt-7-` reads as a name that was cut off.
  return (tail ? `wt-${digits}-${tail}` : `wt-${digits}`).slice(0, 32);
}

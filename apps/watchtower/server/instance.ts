// What this gateway *is*, as one line — read from `WATCHTOWER_INSTANCE`.
//
// One host runs more than one gateway (stage on 8075, prod on 8076, and an
// evaluation worktree on 8077), and they serve
// the *same page*: nothing in the UI could tell you which one you were typing
// into. "I archived that on stage" is the kind of afternoon that costs. So the
// process names itself, the value rides on `/api/health`, and the shell draws it
// in the site-wide header on every route.
//
// The value is `kind` or `kind:detail`:
//
//     WATCHTOWER_INSTANCE=worktree:session/eval-20261114
//     WATCHTOWER_INSTANCE=stage
//
// `kind` is the word on the badge — and the thing that decides its colour, since
// a worktree is not the fleet's own deployment and should read as one at a
// glance. `detail` is whatever tells two of them apart: a branch, a worktree
// path, a person's name.
//
// **Unset is the fleet's own**, and the shell draws nothing at all: a badge that
// is always there is a badge nobody reads.
//
// Parsed here rather than in the UI so the shape is one decision with one test
// (`server/instance.test.ts`), and so an older gateway — one that does not answer
// `instance` — reads as "unset", never as a broken value.
export interface InstanceTag {
  /** The word on the badge, normalised: lower case, `[a-z0-9_-]`, ≤ 24 chars. */
  kind: string;
  /** What this one is, e.g. a branch. Null when the env carried only a kind. */
  detail: string | null;
  /** The value as configured — for the tooltip and for `/api/health` readers. */
  label: string;
}

const MAX_KIND = 24;
const MAX_DETAIL = 96;

export function parseInstance(raw: string | null | undefined): InstanceTag | null {
  const label = (raw ?? '').trim();
  if (!label) return null;
  const at = label.indexOf(':');
  const kind = (at === -1 ? label : label.slice(0, at))
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, MAX_KIND);
  // The detail is a line of prose in practice (`session/fix-the-login-redirect`),
  // so it keeps its punctuation and only loses runs of whitespace — it is drawn in
  // mono and truncated by the badge, never re-parsed.
  const detail = (at === -1 ? '' : label.slice(at + 1)).trim().replace(/\s+/g, ' ').slice(0, MAX_DETAIL);
  // No word, no tag: the badge's whole job is to name the instance, and a value
  // like `:feat-x` (or a typo that is all punctuation) names nothing. Drawing an
  // empty pill would be worse than drawing none.
  if (!kind) return null;
  return { kind, detail: detail || null, label };
}

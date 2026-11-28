/**
 * The images card is a list of *entries*, not a list of pictures.
 *
 * A screenshot rarely travels alone: a before and an after, the same screen at
 * three widths, the error and the log that explains it. The lens keeps the note
 * above such a set as a `group` row (`project_meta`, type `group`) and every
 * picture names it in `groupId`, so one note and one removal cover the set —
 * see `apps/watchtower-lens/schema.sql` v12.
 *
 * A picture with no `groupId` is a lone image: it is the entry it always was,
 * and every picture added before entries existed reads that way. This module is
 * the read side of that rule, pure so the shape can be tested without a DOM.
 */

/** The largest description the lens accepts for one entry (`MAX_GROUP_NOTE`). */
export const IMAGE_NOTE_MAX = 2000;

/** The fields of a `project_meta` row this rule needs — not the whole row. */
export interface MetaLike {
  id: string;
  type: string;
  label: string | null;
  body: string | null;
  /** Image only: the entry it belongs to; `null`/absent is a lone picture. */
  groupId?: string | null;
  position?: number;
  createdAt?: number | null;
}

export interface ImageEntry {
  /** The group's id, or the picture's own id when it belongs to no entry. */
  id: string;
  /** The entry's description (the `group` row's body); null when nobody wrote one. */
  note: string | null;
  /** The entry's own title (the `group` row's label); null for a lone picture. */
  title: string | null;
  /** The pictures, in the order they were added. Empty while an upload is failing. */
  images: MetaLike[];
  createdAt: number | null;
  /**
   * True for a `group` row: the entry can be described, edited and have more
   * pictures added to it. A lone image only ever loses its own row.
   */
  group: boolean;
}

/** Position order, then time — the lens's own order within a type. */
function byPosition(a: MetaLike, b: MetaLike): number {
  return (a.position ?? 0) - (b.position ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0);
}

/**
 * Every entry of one project's images, newest first.
 *
 * An entry's age is its own row's, not its newest picture's: adding a picture to
 * an older entry must not move it to the top of the list, because the note it
 * carries is the thing being read. A group with no pictures is kept — a
 * description whose upload was refused is a row a person can still see, fix or
 * remove, and hiding it would make the refusal look like nothing happened.
 *
 * A picture naming a group that is not on the project (a group removed in
 * another tab between two reads) is drawn as a lone picture rather than dropped:
 * a row the lens has must not vanish from the page that shows them.
 */
export function imageEntries(meta: MetaLike[] | null | undefined): ImageEntry[] {
  const rows = meta ?? [];
  const groups = new Map<string, ImageEntry>();

  for (const row of rows) {
    if (row.type !== 'group') continue;
    groups.set(row.id, {
      id: row.id,
      note: row.body ?? null,
      title: row.label ?? null,
      images: [],
      createdAt: row.createdAt ?? null,
      group: true,
    });
  }

  const lone: ImageEntry[] = [];
  for (const row of rows) {
    if (row.type !== 'image') continue;
    const parent = row.groupId ? groups.get(row.groupId) : undefined;
    if (parent) {
      parent.images.push(row);
      continue;
    }
    lone.push({
      id: row.id,
      note: null,
      title: null,
      images: [row],
      createdAt: row.createdAt ?? null,
      group: false,
    });
  }

  const entries = [...groups.values(), ...lone];
  for (const entry of entries) entry.images.sort(byPosition);
  return entries.sort(
    (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** The entry a picture with no group is: one image, no note, its own row. */
export function isLoneEntry(entry: ImageEntry): boolean {
  return !entry.group;
}

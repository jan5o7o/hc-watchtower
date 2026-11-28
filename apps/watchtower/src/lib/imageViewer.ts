/**
 * The image viewer's rule: one flat gallery per card, and the step next/prev take.
 *
 * The card draws two shapes — a run of described entries, each a note with its
 * pictures under it, and a grid of pictures that were added alone — but a person
 * who taps a thumbnail wants to *look*, not to stay inside one entry's set. So
 * the viewer's gallery is every picture the card has, in the order the card
 * draws them (entries newest first, each entry's pictures in their own order),
 * and the picture that was tapped is simply where it opens.
 *
 * The entry is still carried with each picture, because the viewer's caption is
 * the note it belongs to: a screenshot with no caption is a picture of a screen,
 * and the note above it is the sentence that says which screen.
 *
 * Pure, so the order — the one thing a person would notice if it were wrong — is
 * pinned without a DOM, and the wrap-around is a decision rather than an
 * accident.
 */
import type { ImageEntry } from './imageEntries';

/** One picture in the viewer: its row, its name, and the entry it lives in. */
export interface GalleryImage {
  /** The picture's own `project_meta` row id. */
  id: string;
  /** The file name, for the caption and the thumbnail's title. */
  label: string;
  /** The entry this picture belongs to — its own id when it has no note. */
  entryId: string;
  /** The entry's optional title, shown as the caption's heading. */
  entryTitle: string | null;
  /** The entry's description, shown under the picture. */
  entryNote: string | null;
}

/**
 * Every picture of a card, in the order the card draws it.
 *
 * A group with no pictures contributes nothing (there is no picture to look at),
 * and a lone picture is its own one-picture entry — which is exactly how
 * `imageEntries` already reads the rows.
 */
export function imageGallery(entries: ImageEntry[]): GalleryImage[] {
  const images: GalleryImage[] = [];
  for (const entry of entries) {
    for (const image of entry.images) {
      images.push({
        id: image.id,
        label: image.label ?? 'image',
        entryId: entry.id,
        entryTitle: entry.title,
        entryNote: entry.note,
      });
    }
  }
  return images;
}

/** Where the picture with this id sits in the gallery, or -1 when it is not there. */
export function indexOfImage(
  images: ReadonlyArray<{ id: string }>,
  id: string | null | undefined,
): number {
  if (!id) return -1;
  return images.findIndex((image) => image.id === id);
}

/**
 * The index `delta` steps away, wrapping at both ends.
 *
 * Wrapping rather than stopping: a five-picture set on a phone should not make
 * the last picture a dead end you have to swipe back from one tap at a time. An
 * index outside the list is normalised first (a picture removed under an open
 * viewer must land on a real one), and an empty gallery is -1 — "nothing to
 * show", never 0.
 */
export function stepIndex(index: number, delta: number, count: number): number {
  if (!Number.isFinite(count) || count <= 0) return -1;
  const start = Number.isFinite(index) ? Math.trunc(index) : 0;
  const at = ((start % count) + count) % count;
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return (((at + step) % count) + count) % count;
}

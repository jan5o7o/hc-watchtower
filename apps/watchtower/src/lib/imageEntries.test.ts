// The images card's read rule: pictures become *entries*.
//
// The store keeps an entry's note as a `group` row and each picture points at it
// with `groupId` (schema v12). This is the shape the card draws, and it is pure
// so the three cases that decide what a person sees — a described set, a lone
// screenshot, a picture whose entry is gone — are pinned without a DOM.
import { describe, expect, it } from 'bun:test';
import { imageEntries, isLoneEntry, IMAGE_NOTE_MAX } from './imageEntries';

const group = (id: string, label: string | null, body: string | null, createdAt: number) => ({
  id,
  type: 'group',
  label,
  body,
  createdAt,
});

const image = (id: string, groupId: string | null, position: number, createdAt: number) => ({
  id,
  type: 'image',
  label: `${id}.png`,
  body: null,
  groupId,
  position,
  createdAt,
});

describe('a project’s images, read as entries', () => {
  it('puts the pictures under the note they were added with', () => {
    const entries = imageEntries([
      group('group_a', 'login at 420', 'the redirect drops ?next=', 100),
      image('img_1', 'group_a', 0, 101),
      image('img_2', 'group_a', 1, 102),
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: 'group_a',
      title: 'login at 420',
      note: 'the redirect drops ?next=',
      group: true,
    });
    expect(entries[0]!.images.map((row) => row.id)).toEqual(['img_1', 'img_2']);
  });

  it('keeps a picture with no group as the entry it is', () => {
    const entries = imageEntries([image('img_lone', null, 0, 50)]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: 'img_lone', title: null, note: null, group: false });
    expect(isLoneEntry(entries[0]!)).toBe(true);
    expect(entries[0]!.images).toHaveLength(1);
  });

  it('orders entries newest first by their own age, not their newest picture', () => {
    const entries = imageEntries([
      group('group_old', null, 'older note', 100),
      group('group_new', null, 'newer note', 200),
      // A picture added to the older entry later must not lift it to the top:
      // the note is what is being read, and it did not change.
      image('img_late', 'group_old', 0, 900),
      image('img_new', 'group_new', 0, 201),
    ]);
    expect(entries.map((entry) => entry.id)).toEqual(['group_new', 'group_old']);
  });

  it('keeps a described entry that has no pictures yet, so a failed upload is visible', () => {
    const entries = imageEntries([group('group_empty', null, 'upload was refused', 300)]);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.images).toEqual([]);
    expect(entries[0]!.note).toBe('upload was refused');
  });

  it('draws a picture whose entry is gone as a lone picture rather than dropping it', () => {
    const entries = imageEntries([image('img_orphan', 'group_missing', 0, 10)]);
    expect(entries.map((entry) => entry.id)).toEqual(['img_orphan']);
    expect(entries[0]!.images[0]!.id).toBe('img_orphan');
  });

  it('reads an absent list as no entries, and orders pictures by position', () => {
    expect(imageEntries(undefined)).toEqual([]);
    expect(imageEntries([])).toEqual([]);

    const entries = imageEntries([
      group('group_b', null, null, 10),
      image('img_second', 'group_b', 1, 12),
      image('img_first', 'group_b', 0, 11),
    ]);
    expect(entries[0]!.images.map((row) => row.id)).toEqual(['img_first', 'img_second']);
  });

  it('caps an entry’s note where the store does', () => {
    // The client copy exists because the gateway ships no `src/`; the number has
    // to be the store's `MAX_GROUP_NOTE` or a typed description is refused by a
    // field that said it was allowed.
    expect(IMAGE_NOTE_MAX).toBe(2000);
  });
});

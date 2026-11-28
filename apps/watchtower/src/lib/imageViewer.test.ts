// The images card's viewer rule: one gallery, and what next/prev do.
//
// The card draws entries (a note with pictures) and lone pictures (a grid), but
// the viewer steps through *every* picture on the card in the order the card
// draws them. This pins that order, the entry each picture keeps for its caption,
// and the wrap-around — the three things a person would notice if they were
// wrong, and the reason the rule is a module rather than a closure in the card.
import { describe, expect, it } from 'bun:test';
import { imageEntries } from './imageEntries';
import { imageGallery, indexOfImage, stepIndex } from './imageViewer';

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

describe('the gallery a tapped picture opens in', () => {
  it('walks every picture of the card, in the order the card draws it', () => {
    const entries = imageEntries([
      // Newest entry first, and it is a described set of two.
      group('group_new', 'login at 420', 'the redirect drops ?next=', 200),
      image('img_b', 'group_new', 1, 202),
      image('img_a', 'group_new', 0, 201),
      // Then the grid of pictures added alone: newest first, like the card.
      image('img_lone_new', null, 0, 150),
      image('img_lone_old', null, 0, 100),
    ]);

    expect(imageGallery(entries).map((row) => row.id)).toEqual([
      'img_a',
      'img_b',
      'img_lone_new',
      'img_lone_old',
    ]);
  });

  it('keeps the entry with its pictures, so the caption is the note they were added with', () => {
    const entries = imageEntries([
      group('group_a', 'login', 'the error, and the log that explains it', 100),
      image('img_1', 'group_a', 0, 101),
      image('img_2', null, 0, 102),
    ]);

    expect(imageGallery(entries)).toEqual([
      {
        id: 'img_2',
        label: 'img_2.png',
        entryId: 'img_2',
        entryTitle: null,
        entryNote: null,
      },
      {
        id: 'img_1',
        label: 'img_1.png',
        entryId: 'group_a',
        entryTitle: 'login',
        entryNote: 'the error, and the log that explains it',
      },
    ]);
  });

  it('counts nothing for an entry whose pictures never landed', () => {
    // A refused upload is a row on the card, with its note — it is not a picture
    // to look at, so it must not take a step in the viewer.
    const entries = imageEntries([group('group_empty', 'upload failed', 'see the error', 300)]);
    expect(imageGallery(entries)).toEqual([]);
  });
});

describe('the index the viewer shows', () => {
  it('finds the tapped picture, and says so when it is gone', () => {
    const images = [{ id: 'a' }, { id: 'b' }];
    expect(indexOfImage(images, 'b')).toBe(1);
    expect(indexOfImage(images, 'gone')).toBe(-1);
    expect(indexOfImage(images, null)).toBe(-1);
  });

  it('wraps at both ends, so the last picture still has a next', () => {
    expect(stepIndex(0, 1, 3)).toBe(1);
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(stepIndex(0, -1, 3)).toBe(2);
    expect(stepIndex(1, -1, 3)).toBe(0);
  });

  it('normalises an index the gallery no longer has, one picture and none', () => {
    expect(stepIndex(7, 0, 3)).toBe(1);
    // Wrapping applies to the index too: -1 is the last one, not an error.
    expect(stepIndex(-1, 0, 3)).toBe(2);
    expect(stepIndex(-1, 1, 3)).toBe(0);
    expect(stepIndex(0, 9, 3)).toBe(0);
    expect(stepIndex(0, 1, 1)).toBe(0);
    expect(stepIndex(0, 1, 0)).toBe(-1);
  });

  it('is never a number a caller can hand to an empty list', () => {
    expect(stepIndex(Number.NaN, Number.NaN, 4)).toBe(0);
    expect(stepIndex(0, 1, Number.NaN)).toBe(-1);
  });
});

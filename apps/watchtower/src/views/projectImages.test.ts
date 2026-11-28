// The details tab's images card: pictures are added, and read, as *entries*.
//
// The rule that decides what an entry is — a `group` row with its pictures under
// it, or a lone picture — is pure and pinned in `src/lib/imageEntries.test.ts`,
// and the writes are pinned where they run (`apps/watchtower-lens/src/
// server.test.ts`: the group row, the `?group=` upload, the edit, and a delete
// that takes its pictures). What this file pins is the *wiring*: an add form that
// writes both halves in order, an entry that is edited in place, and a removal
// that asks once because an entry can hold more than one picture. A component is
// not renderable in this suite (no DOM, no query cache), so this reads its own
// source the way `projectLinks.test.ts` and `projectsList.test.ts` do.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DETAIL = readFileSync(join(import.meta.dir, 'ProjectDetail.tsx'), 'utf8');
const VIEWS = readFileSync(join(import.meta.dir, 'ProjectsView.tsx'), 'utf8');
const VIEWER = readFileSync(join(import.meta.dir, '..', 'components', 'ImageViewer.tsx'), 'utf8');

/** The images card's own source: from its doc comment to the end of the file. */
function imagesCard(): string {
  const start = DETAIL.indexOf(" * The project's images: a list of *entries*");
  expect(start).toBeGreaterThan(-1);
  return DETAIL.slice(start);
}

describe('the details tab’s images card', () => {
  test('adds an entry first, then its pictures under it', () => {
    const source = imagesCard();
    // The note is a `group` row — one JSON write, with the type the lens knows.
    expect(source).toMatch(/JSON\.stringify\(\{ type: 'group', label: title\.trim\(\) \|\| null, body: note\.trim\(\) \}\)/);
    // Every picture names it, so one note covers the set.
    expect(source).toMatch(/\?name=\$\{encodeURIComponent\(file\.name\)\}/);
    expect(source).toMatch(/&group=\$\{encodeURIComponent\(groupId\)\}/);
    // And the picked files are held until the batch is through: a refusal can
    // keep them, because a person who chose four files should not re-choose four.
    expect(source).toMatch(/setFiles\(Array\.from\(event\.target\.files \?\? \[\]\)\)/);
  });

  test('reads the list as entries, and counts pictures rather than entries', () => {
    const source = imagesCard();
    expect(source).toMatch(/imageEntries\(project\.meta \?\? \[\]\)/);
    expect(source).toMatch(/const pictureCount = entries\.reduce/);
  });

  test('edits the entry in place, and Escape costs nothing', () => {
    const source = imagesCard();
    expect(source).toMatch(/metaRowUrl\(project\.id, entry\.id\)/);
    expect(source).toMatch(/method: 'PATCH'/);
    expect(source).toMatch(/JSON\.stringify\(\{ label: editTitle\.trim\(\) \|\| null, body: editNote\.trim\(\) \}\)/);
    expect(source).toMatch(/title="edit this entry's title and note"/);
    expect(source).toMatch(/aria-label="cancel editing this entry"/);
    expect(source).toMatch(/event\.key === 'Escape'/);
  });

  test('removing an entry asks once, because it can hold more than one picture', () => {
    const source = imagesCard();
    // The first tap arms, the second writes — no dialog, and no one-tap loss.
    expect(source).toMatch(/setConfirming\(entry\.id\)/);
    expect(source).toMatch(/onClick=\{\(\) => void remove\(entry\.id\)\}/);
    expect(source).toMatch(/aria-label="keep this entry"/);
    // A picture's own X removes that row only, so a set is editable one by one.
    expect(source).toMatch(/onClick=\{\(\) => void remove\(image\.id\)\}/);
  });

  test('an entry can take more pictures later, which is what makes a set a set', () => {
    expect(imagesCard()).toMatch(/void addTo\(entry, event\.target\.files\)/);
  });

  test('a tapped picture opens the viewer, from a grid and from an entry alike', () => {
    const source = imagesCard();
    // Both shapes draw a picture, and both must open the same viewer: a picture
    // in a set is not a different kind of thing from one added alone.
    expect(source.match(/onClick=\{\(\) => setViewing\(image\.id\)\}/g) ?? []).toHaveLength(2);
    // The gallery is the whole card, in the card's own order, and the viewer
    // opens on the picture that was tapped — found by id, never by position.
    expect(source).toMatch(/const gallery = imageGallery\(entries\)/);
    expect(source).toMatch(/const viewingIndex = indexOfImage\(gallery, viewing\)/);
    expect(source).toMatch(/const \[viewing, setViewing\] = useState<string \| null>\(null\)/);
    expect(source).toMatch(/<ImageViewer/);
    // The old door was a new tab, which is what the viewer replaced.
    expect(source).not.toContain('open the full image');
  });

  test('a picture that leaves the card closes the viewer instead of pointing at it', () => {
    expect(imagesCard()).toMatch(/if \(viewing !== null && viewingIndex < 0\) setViewing\(null\)/);
  });
});

describe('the viewer', () => {
  test('steps with next/prev and with the arrow keys', () => {
    expect(VIEWER).toMatch(/stepIndex\(at, 1, count\)/);
    expect(VIEWER).toMatch(/stepIndex\(at, -1, count\)/);
    expect(VIEWER).toMatch(/aria-label="previous image"/);
    expect(VIEWER).toMatch(/aria-label="next image"/);
    expect(VIEWER).toMatch(/event\.key === 'ArrowRight' \? 1 : -1/);
    expect(VIEWER).toMatch(/event\.key === 'Escape'/);
  });

  test('draws every picture as a thumbnail, and marks the one on screen', () => {
    expect(VIEWER).toMatch(/\{images\.map\(\(image, i\) => \(/);
    expect(VIEWER).toMatch(/aria-current=\{i === at \? 'true' : undefined\}/);
    expect(VIEWER).toMatch(/scrollIntoView\(\{ block: 'nearest', inline: 'center' \}\)/);
    // One gallery for the card, so the count in the header is the strip's length.
    expect(VIEWER).toMatch(/\{at \+ 1\} \/ \{count\}/);
  });

  test('is a dialog of its own, portalled and scroll-locked like the other sheets', () => {
    expect(VIEWER).toMatch(/createPortal\(/);
    expect(VIEWER).toMatch(/aria-modal="true"/);
    expect(VIEWER).toMatch(/document\.body\.style\.overflow = 'hidden'/);
  });
});

describe('the projects read that feeds the card', () => {
  test('keeps a group row and its note, and keeps `groupId` on the pictures', () => {
    // `toMeta` drops a row whose type it does not know: a `group` missing from
    // that check is silently a note nobody can see, with its pictures drawn as
    // if they had never been described. The parse is where that would happen.
    expect(VIEWS).toMatch(/type !== 'image' && type !== 'group'/);
    expect(VIEWS).toMatch(/groupId: asNullableString\(row\.groupId\)/);
    expect(VIEWS).toMatch(/type: 'note' \| 'link' \| 'image' \| 'group'/);
  });
});

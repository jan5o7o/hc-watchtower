// The project's links are editable in place.
//
// A link row was add-and-remove only: a dashboard that moved, or a label that was
// a typo, meant deleting the row and typing it again — a different row with a
// different id, and a list that reads as if the link had been replaced rather
// than corrected. The lens already answers `PATCH {label, body}` on a
// `project_meta` row (and re-normalises the address there), so the gap was the
// details tab's own wiring.
//
// The rule is pinned where it runs (`apps/watchtower-lens/src/server.test.ts`:
// an edit keeps the row's id and type, normalises the address, and falls back to
// it when the label is cleared); what this file pins is the *wiring*, because a
// write nobody sends is not a feature and no pure function can see it. The
// component is not renderable in this suite (no DOM, no query cache), so this
// reads its own source the way `projectsList.test.ts` and `typeScale.test.ts`
// do.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DETAIL = readFileSync(join(import.meta.dir, 'ProjectDetail.tsx'), 'utf8');

/** The `ProjectLinks` component's own source, from its doc comment to the next
 * top-level function — the image card follows it. */
function linksCard(): string {
  const start = DETAIL.indexOf('function ProjectLinks(');
  expect(start).toBeGreaterThan(-1);
  const end = DETAIL.indexOf('function ProjectImages(', start);
  expect(end).toBeGreaterThan(start);
  return DETAIL.slice(start, end);
}

describe('the details tab’s links card', () => {
  test('edits a row through the lens’s own PATCH, not by remove-and-retype', () => {
    const source = linksCard();
    // The one write an edit is: the row's own address, `PATCH`, the two fields.
    expect(source).toMatch(/method: 'PATCH'/);
    expect(source).toMatch(/metaRowUrl\(project\.id, link\.id\)/);
    expect(source).toMatch(/JSON\.stringify\(\{ label: editLabel\.trim\(\) \|\| null, body: href \}\)/);
  });

  test('offers the edit on the row, beside remove, and a way out of it', () => {
    const source = linksCard();
    // A pencil on every row: the control a person looks for on the thing itself.
    expect(source).toMatch(/title="edit this link"/);
    expect(source).toMatch(/title="save this link"/);
    // Escape and a cancel button, because an abandoned edit must cost nothing.
    expect(source).toMatch(/aria-label="cancel editing this link"/);
    expect(source).toMatch(/event\.key === 'Escape'/);
    // The edit is in place — the same two fields the form adds with.
    expect(source).toMatch(/aria-label="link label"/);
    expect(source).toMatch(/aria-label="link url"/);
  });

  test('believes the answer, not the click: save is disabled with no address', () => {
    expect(linksCard()).toMatch(/disabled=\{saving === link\.id \|\| !editUrl\.trim\(\)\}/);
  });
});

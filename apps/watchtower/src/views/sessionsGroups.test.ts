// A project's sessions fold under its own name.
//
// The sessions index groups rows by project, and the name above each group was a
// `<p>` — a heading with no control in it. At ten sessions per project there is
// no sane reading of the index that does not start by putting most of it away,
// and scrolling was the only way to do that.
//
// The rule is the app's: one disclosure shape (`Collapsible`), chevron on the
// left, open state held by the view and keyed by the group so a poll cannot
// reopen what a person shut. What this pins is the *wiring* — the group label is
// that control, the count stays on the row so a shut group still says what it
// holds, and the state is keyed rather than the row's own. A row is not
// renderable in this suite (no DOM, no query cache, one fetch per read), so this
// reads the component's source the way `typeScale.test.ts` and
// `projectsList.test.ts` do.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCE = readFileSync(join(import.meta.dir, 'SessionsView.tsx'), 'utf8');

describe('a project group in the sessions index', () => {
  test('is a disclosure, not a heading', () => {
    expect(SOURCE).toContain("import Collapsible from '../components/Collapsible';");
    // The shape that must not come back: a plain paragraph naming the project,
    // with nothing to tap.
    expect(SOURCE).not.toMatch(/<p\s+title=\{group\.label\}/);
  });

  test('is open unless a person shut it, and the view owns that', () => {
    // Default open is the opposite of the machines page's default because here
    // the rows are the page; "collapsed" is the set a reader builds by hand.
    expect(SOURCE).toMatch(/useState<ReadonlySet<string>>\(\(\) => new Set\(\)\)/);
    // Controlled and keyed by the group, so a re-derived list (every poll) does
    // not reopen a group somebody folded.
    expect(SOURCE).toMatch(/open=\{!collapsedGroups\.has\(group\.key\)\}/);
    expect(SOURCE).toMatch(/onOpenChange=\{\(open\) => setGroupOpen\(group\.key, open\)\}/);
  });

  test('says how many sessions it holds while shut', () => {
    // A folded group with no count is a claim that there is nothing under it.
    expect(SOURCE).toMatch(/trailing=\{\s*<span\s+title=\{`\$\{group\.rows\.length\}/);
  });
});

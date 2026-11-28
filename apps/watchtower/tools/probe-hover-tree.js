// The drawer tree's byte count — the *second* `group-hover:` rule, and the one
// that cannot be measured on an empty panel: the size span is rendered only for a
// file row, so it does not exist until a directory has actually been read.
//
//   node tools/cdp-probe.mjs http://127.0.0.1:8076/sessions/<id> tools/probe-hover-tree.js 1280 900
//
// The rule is `opacity-0 transition-opacity group-hover:opacity-100
// group-focus-visible:opacity-100` on that span, inside the row's `group` button.
// Resting it is invisible; under the pointer it fades in. Both halves matter, so
// this check reads the computed opacity twice — `0` with the mouse parked in the
// far corner, `1` with it on the row — and a span that was already visible at rest
// fails just as a span that never appeared does. `probe-hover-group.js` measures
// the *other* group rule (the split seam's line) on the same drawer; this one is
// the surface that needs a listing first, which is why it takes its row from a
// real tree read rather than from a fixed selector.
//
// Why the row is chosen by `setup` and not by a selector in `hover=`: a file row
// has no stable name (`README.md` today, gone tomorrow) and the first child of an
// expanded directory is exactly the row that a tree read *at depth* produced —
// which is the claim worth proving. So `setup` opens the drawer's own `Files` tab,
// expands directory rows with the page's own handler until one of them reveals a
// file, marks that row `data-probe-hover="1"`, and returns what it found: the
// workspace root, how many rows the read returned, which directories it opened and
// the row it settled on. The pointer then goes on the marked row and the paint is
// read on the marked row's size span — the `hover=<point> => <measure>` half of
// the directive, since the class is on the child and the pointer is on the group.
// If no listing arrives, `setup` marks nothing and the probe stops at
// `hover: no element matched …` — a drawer with no tree is a missing *surface*,
// never a missing group rule, which is the distinction the message is for.
//
// A nested row is preferred and a root-level one is the fallback: the assertion is
// the same either way, but `depth` in the printout says which of the two was
// actually proved. The pointer lands on the row's centre, where the name span is,
// so the size span reads `hoveredHovered: false` in the block below — it has no
// `:hover` of its own and its reveal can only have come from the group's rule,
// which is the claim `groupOwnsReveal` states.
//
// probe: setup=(async () => { const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const tabs = [...document.querySelectorAll('[role="tablist"][aria-label="session view"] [role="tab"]')]; const filesTab = tabs.find((t) => t.textContent.trim() === 'Files'); filesTab?.click?.(); const rows = () => [...document.querySelectorAll('[aria-label="session files"] button')]; const listed = () => rows().filter((b) => b.querySelector(':scope > span.tabular-nums')); const dirs = () => rows().filter((b) => b.hasAttribute('aria-expanded')); const depthOf = (b) => Math.round((parseFloat(b.style.paddingLeft || '8') - 8) / 14); for (let i = 0; i < 20 && listed().length === 0 && dirs().length === 0; i += 1) await wait(150); const opened = []; let nested = null; for (const dir of dirs().slice(0, 5)) { if (dir.getAttribute('aria-expanded') === 'true') continue; if (nested) break; dir.click(); opened.push(dir.textContent.trim()); for (let i = 0; i < 12; i += 1) { await wait(150); nested = listed().find((b) => depthOf(b) > 0) || null; if (nested) break; } } const row = nested || listed()[0] || null; row?.setAttribute('data-probe-hover', '1'); const size = row?.querySelector(':scope > span.tabular-nums') || null; const rootEl = document.querySelector('[aria-label="session files"] .font-mono'); return { tabOpened: Boolean(filesTab), root: rootEl ? rootEl.textContent.trim() : null, listedFiles: listed().length, dirRows: dirs().length, opened, row: row ? row.textContent.trim() : null, depth: row ? depthOf(row) : null, size: size ? size.textContent.trim() : null, marked: Boolean(row) }; })()
// probe: settle=400
// probe: hover=[data-probe-hover="1"] => [data-probe-hover="1"] > span.tabular-nums

(() => {
  const ROW = '[data-probe-hover="1"]';
  const SIZE = `${ROW} > span.tabular-nums`;
  const row = document.querySelector(ROW);
  const span = document.querySelector(SIZE);
  const setup = (window.__cdpProbe && window.__cdpProbe.setup && window.__cdpProbe.setup.value) || null;
  const probe = (window.__cdpProbe && window.__cdpProbe.hover) || null;

  // The tree can be re-read between `setup` and this expression (`refresh`), and a
  // listing that emptied is then a surface question, not a rule question.
  if (!row || !span) {
    return {
      pass: false,
      reason: 'the marked tree row left the DOM between the hover and this expression',
      setup,
      drawerOpen: Boolean(document.querySelector('[aria-label="session files"]')),
    };
  }
  if (!probe) return { pass: false, reason: 'the probe measured no hover target', setup };

  // A file row, not a directory one: the size exists nowhere else, and a directory
  // that grew a byte count would be a different component.
  const isFileRow = !row.hasAttribute('aria-expanded');
  const size = span.textContent.trim();
  const sizeFormat = /^\d+(\.\d+)? (B|KB|MB)$/.test(size);

  // Read off the two class lists rather than assumed: the row must still be the
  // `group`, and the span must take its visibility from the group's rule only — a
  // `hover:` on the span itself would repaint it without the pointer ever reaching
  // the row, which is the bug this check exists to tell apart.
  const groupOwnsReveal =
    /(^|\s)group(\s|$)/.test(row.className) &&
    span.className.includes('opacity-0') &&
    span.className.includes('group-hover:opacity-100') &&
    !/(^|\s)hover:/.test(span.className);

  const restingOpacity = probe.resting.opacity;
  const hoveredOpacity = probe.hovered.opacity;
  // Both halves: invisible at rest, visible under the pointer. A rule that never
  // applied leaves `1` resting and `1` hovered, and reads as a pass on a single
  // reading — hence two.
  const reveal =
    parseFloat(restingOpacity) === 0 && parseFloat(hoveredOpacity) === 1;

  return {
    drawerOpen: Boolean(document.querySelector('[aria-label="session files"]')),
    tree: setup,
    row: {
      selector: probe.selector,
      label: row.textContent.trim(),
      isFileRow,
      hasGroupClass: /(^|\s)group(\s|$)/.test(row.className),
    },
    span: {
      selector: probe.measure,
      classes: span.className,
      size,
      sizeFormat,
      groupOwnsReveal,
    },
    restingOpacity,
    hoveredOpacity,
    changed: probe.changed,
    hit: probe.hit,
    unsupported: !probe.supported,
    pass:
      probe.supported &&
      probe.hit.onElement &&
      isFileRow &&
      sizeFormat &&
      groupOwnsReveal &&
      reveal,
  };
})()

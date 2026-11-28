// `group-hover:` — the pointer on one element, the paint read on another.
//
//   node tools/cdp-probe.mjs "http://127.0.0.1:8076/sessions/<session-id>?tab=files" tools/probe-hover-group.js 1280 900
//
// A `group-hover:` rule is the one hover a single-element probe cannot see: the
// pointer rests on the *group*, and the class that changes lives on a child, so a
// check that measures where the mouse is reads the parent's own `hover:` (or
// nothing) and reports the group rule absent. Hence a hover directive with two
// halves: `hover=<point> => <measure>`. The mouse goes to the point, the computed
// styles are compared on the measure.
//
// The surfaces are the two `group-hover:` rules this app has, both in a session's
// file drawer: the tree row's byte count (`group-hover:opacity-100`) and the split
// seam's 1px line (`group-hover:bg-ring`). The seam is the one checked here because
// it needs no read to be interesting — the tree's byte count needs a listed
// directory over ssh, and `probe-hover-tree.js` is the check that does that read —
// the seam is there when the drawer is.
//
// The drawer is a tab of a session page, and the tab is in the URL: `?tab=files`
// mounts it on the page's own load, with no click and no `setup=` step that
// searches the tab row for the `Files` button and presses it. That is what makes
// this check an address rather than a search — the URL under test *is* the state
// being measured, and it survives a reload. Any session works; the URL is the
// only thing this check needs from you. If `?tab=files` opened nothing, the probe
// stops at `hover: no element matched …` before this expression runs — a drawer
// that is not there reads as a missing *surface*, never as a missing group rule,
// which is the distinction the message is for.
//
// The point is the seam (a 12px hit area with a 1px line down its middle), the
// measure is the line inside it. The line has no `hover:` class of its own, so the
// only rule that can repaint it is the group's — which is what `groupOwnsPaint`
// below states, read off the child's className rather than assumed.
//
// probe: hover=[role="separator"][aria-label="resize the file tree"] => [role="separator"][aria-label="resize the file tree"] > span

(() => {
  const SEAM = '[role="separator"][aria-label="resize the file tree"]';
  const LINE = `${SEAM} > span`;
  const seam = document.querySelector(SEAM);
  const line = document.querySelector(LINE);
  const setup = (window.__cdpProbe && window.__cdpProbe.setup) || null;
  const probe = (window.__cdpProbe && window.__cdpProbe.hover) || null;

  // `?tab=files` is what opened the drawer, so a drawer that never opened has
  // already stopped the probe at the hover prep. This is the narrower case — the
  // seam was there for the measurement and left before the expression — and it is
  // not a missing group-hover rule either.
  if (!seam || !line) {
    return {
      pass: false,
      reason: 'the drawer seam left the DOM between the measurement and this expression',
      setup,
      drawerOpen: Boolean(document.querySelector('[aria-label="session files"]')),
    };
  }
  if (!probe) return { pass: false, reason: 'the probe measured no hover target', setup };

  const groupOwnsPaint =
    seam.className.includes('group') &&
    line.className.includes('group-hover:bg-ring') &&
    // The child has no hover rule of its own: that is what makes the repaint the
    // group's rather than the pointer's.
    !/(^|\s)hover:/.test(line.className);
  // The pointer is on the seam, so the child is hovered too (`:hover` follows the
  // chain) — `hoveredHovered` is expected to be true in both halves of this pair;
  // what must move is the background, and only because the group matched.
  const paintChanged = probe.resting.backgroundColor !== probe.hovered.backgroundColor;

  return {
    drawerOpen: Boolean(document.querySelector('[aria-label="session files"]')),
    setup,
    group: { selector: probe.selector, hasGroupClass: seam.className.includes('group') },
    child: {
      selector: probe.measure,
      classes: line.className,
      groupOwnsPaint,
    },
    // `bg-border` resting, `bg-ring` under the pointer — the seam colouring in.
    restingFill: probe.resting.backgroundColor,
    hoveredFill: probe.hovered.backgroundColor,
    restingOpacity: probe.resting.opacity,
    hoveredOpacity: probe.hovered.opacity,
    changed: probe.changed,
    hit: probe.hit,
    unsupported: !probe.supported,
    pass: probe.supported && probe.hit.onElement && groupOwnsPaint && paintChanged,
  };
})()

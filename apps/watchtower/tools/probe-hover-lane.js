// A hover inside a scrolled surface — the board's own two: the five-lane strip is
// `overflow-x-auto`, so on a phone the lanes past the fold are only reachable by
// scrolling it sideways, and a long lane pushes its last card below the page.
//
//   node tools/cdp-probe.mjs http://127.0.0.1:8076/projects/13/board tools/probe-hover-lane.js 390 844
//
// Every other check moves the mouse to a point that was already on screen, which
// is the case that cannot fail: the rect, the scroll position and the hover chain
// all agree because nothing moved. Here something moves between the rect and the
// move, so the block records it — `wasVisible` (was the point in the viewport
// before), `scrolled` (which scrollable ancestors changed, and by how much). A
// hover that painted on a card the strip had just scrolled to is the finding; a
// hover that painted on a card that never needed scrolling is not.
//
// Two targets, one per direction, because they are different bugs: hovering a card
// in the fourth lane scrolls the **strip** sideways (`movedX`), and hovering the
// last card of a twenty-card lane scrolls the **page** down (`movedY`). The second
// selector is `:last-of-type` — the last `div` in the lane, which is its last card
// — because the card that proves the vertical case is the one at the bottom, not
// the one at the top.
//
// The width matters: at 1280 the strip fits five lanes and does not scroll at all,
// so `scrolled` comes back empty and the horizontal half of this check measures
// nothing. It is a phone-width check for that reason.
//
// probe: hover=[data-card][data-card-state="review"]
// probe: hover=[data-card][data-card-state="backlog"]:last-of-type

(() => {
  if (innerWidth >= 700) {
    return { pass: false, reason: `run this at a phone width (390x844); ${innerWidth}px leaves the strip with nothing to scroll` };
  }
  const probe = window.__cdpProbe && window.__cdpProbe.hovers;
  if (!probe || probe.length === 0) return { pass: false, reason: 'the probe measured no hover targets' };

  const lanes = probe.map((block) => {
    // The edge is what a card gives a hover: `runEdge`'s green on a running card,
    // `hover:border-foreground/30` on every other — both read as a border colour,
    // and both repaint all four sides (`border-color` is one property here).
    const edgeChanged =
      block.resting.borderTopColor !== block.hovered.borderTopColor &&
      block.resting.borderLeftColor !== block.hovered.borderLeftColor;
    const moved = block.scrolled.reduce((sum, s) => sum + Math.abs(s.movedX) + Math.abs(s.movedY), 0);
    return {
      card: block.selector,
      // The surface it lives in, so the printout says which scroll the hover needed.
      surface: block.scrolled.map((s) => ({ className: s.className, movedX: s.movedX, movedY: s.movedY })),
      wasOffscreenFirst: !block.wasVisible,
      scrolledPixels: moved,
      hit: block.hit,
      restingEdge: block.resting.borderTopColor,
      hoveredEdge: block.hovered.borderTopColor,
      edgeChanged,
      changed: block.changed,
      pass: block.supported && block.hit.onElement && !block.wasVisible && moved > 0 && edgeChanged,
    };
  });

  return {
    viewport: { w: innerWidth, h: innerHeight },
    // One target for each direction, so a strip that no longer scrolls cannot hide
    // behind a page that does.
    horizontal: lanes[0] ? { pass: lanes[0].pass, lane: lanes[0] } : null,
    vertical: lanes[1] ? { pass: lanes[1].pass, lane: lanes[1] } : null,
    unsupported: probe.some((block) => !block.supported),
    pass: lanes.length === 2 && lanes.every((lane) => lane.pass),
  };
})()

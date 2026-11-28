// Measures a running card's hover edge — `hover:border-success/70`, the green a
// card wears while an agent is on it, deepened while the pointer is on the card.
//
//   node tools/cdp-probe.mjs http://127.0.0.1:8076/projects/13/board tools/probe-hover.js 1280 900
//
// This is the expression file for `tools/cdp-probe.mjs`, and the `probe: hover=`
// line below is what makes that probe usable here at all: `hover:` utilities are
// written by Tailwind inside `@media (hover: hover)`, a headless Chromium has no
// pointer and answers `(hover: none)`, and no CDP call changes that — so the probe
// starts its own pointer-capable browser and moves a real mouse onto the card
// before this runs. See the hover section in `tools/cdp-probe.mjs`.
//
// What it reports is computed style on the card that is *actually there*: the
// resting colour from before the pointer arrived (`__cdpProbe.hover.resting`), the
// colour under it now, and whether anything changed at all. A card drawn in the
// doing lane is the one whose run wears `runEdge`'s green; a board with nothing
// running falls back to any card, whose edge answers the plain
// `hover:border-foreground/30`, so a quiet board still measures a hover rule
// instead of measuring nothing.
//
// probe: hover=[data-card][data-card-state="doing"]

(() => {
  const cards = [...document.querySelectorAll('[data-card]')];
  const running = cards.find((c) => c.getAttribute('data-card-state') === 'doing');
  const card = running || cards[0] || null;
  const probe = (window.__cdpProbe && window.__cdpProbe.hover) || null;
  if (!card) return { card: null, reason: 'no [data-card] on the board' };

  const cs = getComputedStyle(card);
  const resting = probe && probe.resting ? probe.resting : null;
  const hovered = probe && probe.hovered ? probe.hovered : null;
  return {
    card: card.getAttribute('data-card'),
    lane: card.getAttribute('data-card-state'),
    // The rule under test, as the stylesheet sees it — the one `runEdge` gives a
    // `working` run. Its absence is the finding, not a reason to measure another.
    classes: card.className,
    hasRunningHover: card.className.includes('hover:border-success/70'),
    hit: probe ? probe.hit : null,
    // Both from the probe's own before/after pair, so the comparison is of one
    // element across one mouse move rather than of two page loads.
    restingBorder: resting ? resting.borderTopColor : null,
    hoverBorder: hovered ? hovered.borderTopColor : cs.borderTopColor,
    edgeChanged: Boolean(resting && hovered && resting.borderTopColor !== hovered.borderTopColor),
    changedProps: probe ? probe.changed : null,
    sides: hovered ? [hovered.borderRightColor, hovered.borderBottomColor, hovered.borderLeftColor] : null,
  };
})()

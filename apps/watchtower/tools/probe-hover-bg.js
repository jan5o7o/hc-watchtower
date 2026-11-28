// The fill a control takes under the pointer — `hover:bg-accent`, the class this
// app uses more than any other hover and the one `probe-hover.js` never touched
// (it measures a card's *edge*, a border colour).
//
//   node tools/cdp-probe.mjs http://127.0.0.1:8076/projects/13/board tools/probe-hover-bg.js 1280 900
//
// The probe's pointer work is the same as the card's: park the real mouse in the
// furthest corner, record the resting computed styles, move onto the element,
// record them again. What is different is the property under test — a `hover:bg-*`
// rule is a *fill*, so the finding is `backgroundColor` on the control and `color`
// on its label, and a rule that never applied paints `rgba(0, 0, 0, 0)` under the
// pointer, which is exactly what a rule that did apply to an inert element looks
// like. Both are read, not assumed.
//
// `archived` and not `tasks`: the toggle for the list on screen already wears the
// accent fill, so its resting background *is* the hovered one and the check would
// read `changed: []` on a correct page. `/projects/13/board` opens on `tasks`, so
// the archive label rests unfilled.
//
// probe: hover=[data-action="show-archived"]

(() => {
  const SELECTOR = '[data-action="show-archived"]';
  const el = document.querySelector(SELECTOR);
  const probe = (window.__cdpProbe && window.__cdpProbe.hover) || null;
  if (!el) return { pass: false, reason: `no ${SELECTOR} on the board` };
  if (!probe) return { pass: false, reason: 'the probe measured no hover target' };

  const fillChanged = probe.resting.backgroundColor !== probe.hovered.backgroundColor;
  const labelChanged = probe.resting.color !== probe.hovered.color;
  return {
    control: el.getAttribute('data-action'),
    label: (el.textContent || '').trim(),
    // The rule the fill is supposed to come from, as the stylesheet sees it.
    hasHoverBg: el.className.includes('hover:bg-accent'),
    restingFill: probe.resting.backgroundColor,
    hoveredFill: probe.hovered.backgroundColor,
    restingLabel: probe.resting.color,
    hoveredLabel: probe.hovered.color,
    // Names only: a `hover:bg-*` also repaints `currentColor` borders, so the
    // useful answer is whether the fill is among the properties that moved.
    changed: probe.changed,
    // A fill is only a finding if the pointer really landed on the control.
    hit: probe.hit,
    // Everything above is a measurement on a browser with no pointer: it says
    // nothing about the rule, only about the browser.
    unsupported: !probe.supported,
    pass: probe.supported && fillChanged && labelChanged && probe.hit.onElement,
  };
})()

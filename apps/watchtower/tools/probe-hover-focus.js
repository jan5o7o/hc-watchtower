// Focus and hover at the same time — the sidebar's fold header, which carries
// both `hover:bg-accent/40` and `focus-visible:ring-2 focus-visible:ring-ring`.
//
//   node tools/cdp-probe.mjs http://127.0.0.1:8076/projects/13/board tools/probe-hover-focus.js 1280 900
//
// Two rules on one element are easy to check separately and never together: hover
// it and see the fill, Tab to it and see the ring, and the screen a person
// actually gets — focused *and* under the pointer — is still unmeasured. So
// `probe: focus=` puts real focus on the header before the resting sample, and the
// pair the probe records is (focused, pointer away) then (focused, pointer on it):
// the ring has to be there in both, the fill only in the second. Without the
// directive this measures a plain hover and cannot tell a `hover:` rule from one
// that holds only while focused.
//
// `focus({ focusVisible: true })` is the lever, not `element.focus()`: the latter
// does not match `:focus-visible` for a button, so the ring would never paint and
// the check would report the focus rule missing. The expression then blurs the
// header and reads its ring once more — that is what says the ring is *focus's*
// paint rather than a hover artifact.
//
// probe: focus=[aria-controls="nav-group-projects"]
// probe: hover=[aria-controls="nav-group-projects"]

(() => {
  const SELECTOR = '[aria-controls="nav-group-projects"]';
  const el = document.querySelector(SELECTOR);
  const probe = (window.__cdpProbe && window.__cdpProbe.hover) || null;
  if (!el) return { pass: false, reason: `no ${SELECTOR} in the sidebar at this width` };
  if (!probe) return { pass: false, reason: 'the probe measured no hover target' };

  const focus = probe.focus || null;
  const fillChanged = probe.resting.backgroundColor !== probe.hovered.backgroundColor;
  const ringAtRest = probe.resting.boxShadow;
  const ringHovered = probe.hovered.boxShadow;
  // The one reading the probe's pair cannot make for itself: the same element,
  // same pointer, focus gone. `getComputedStyle` recalculates on demand, so this
  // is the blurred paint and not a cached one.
  el.blur();
  const ringBlurred = getComputedStyle(el).boxShadow;

  return {
    control: el.getAttribute('aria-controls'),
    label: (el.textContent || '').trim(),
    // What the stylesheet is supposed to give it, read off the element.
    classes: { hoverFill: el.className.includes('hover:bg-accent/40'), focusRing: el.className.includes('focus-visible:ring-2') },
    // The focus the probe applied, and whether it is still the focus owner while
    // the pointer rests on it.
    focus,
    focusedAtRest: probe.restingFocusVisible,
    focusedWhileHovered: probe.hoveredFocusVisible,
    activeWhileHovered: probe.hovered.active,
    restingFill: probe.resting.backgroundColor,
    hoveredFill: probe.hovered.backgroundColor,
    // The ring, three times: focused and away, focused and hovered, blurred.
    ringAtRest,
    ringHovered,
    ringBlurred,
    ringKeptWhileHovering: ringAtRest !== 'none' && ringAtRest === ringHovered,
    ringOnlyWhileFocused: ringBlurred !== ringHovered,
    changed: probe.changed,
    hit: probe.hit,
    unsupported: !probe.supported,
    // Both states at once: the focus ring survives the hover, and the hover fill
    // appears on an element that already has focus.
    pass:
      probe.supported &&
      probe.hit.onElement &&
      probe.restingFocusVisible &&
      probe.hoveredFocusVisible &&
      ringAtRest !== 'none' &&
      ringAtRest === ringHovered &&
      ringBlurred !== ringHovered &&
      fillChanged,
  };
})()

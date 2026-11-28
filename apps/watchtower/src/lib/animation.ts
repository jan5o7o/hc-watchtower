/**
 * The one animation constant the app imports.
 *
 * The vendored SmoothUI components each carry their own copy of these springs —
 * copying them verbatim is the rule — so this module only holds what *our* code
 * passes to `motion`: the breadcrumb's stagger spring and the board's card
 * enter/exit/reflow spring.
 */
export const SPRING_DEFAULT = {
  bounce: 0.1,
  duration: 0.25,
  type: "spring" as const,
};

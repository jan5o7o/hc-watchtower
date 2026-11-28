// The custodian's three questions, in one place.
//
// They are labels here and *questions* on the server (`PRESET_QUESTIONS` in
// `server/custodian.ts`): the button says `state of play`, the prompt says what
// that means. The id is the only thing that travels between them.
//
// Shared because two surfaces render the same three things — the panel above the
// tabs, which asks, and the custodian log, which reads back what was asked. Two
// copies of a label is how a tab ends up naming a preset the panel does not have.
export interface CustodianPresetInfo {
  id: string;
  label: string;
  hint: string;
}

export const CUSTODIAN_PRESETS: CustodianPresetInfo[] = [
  { id: 'state', label: 'state of play', hint: 'board, live runs, recent commits' },
  { id: 'stale', label: "what's stale", hint: 'cards that have not moved, idle terminals' },
  { id: 'next', label: 'what next', hint: 'up to three proposals, each with a done-test' },
];

/**
 * What to call a stored preset id.
 *
 * `free` is not a preset: it is the person's own question, and it has no label
 * because the question itself is the label. An id this build does not know (an
 * older or newer gateway) falls back to itself rather than to a guess.
 */
export function presetLabel(id: string): string {
  if (id === 'free') return 'asked';
  return CUSTODIAN_PRESETS.find((preset) => preset.id === id)?.label ?? id;
}

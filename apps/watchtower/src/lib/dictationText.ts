// Where a transcript goes: after what is already typed, on one space.
//
// The rule is tiny and has one trap — dictating twice must not produce a double
// space, and dictating into an empty box must not produce a leading one — so it
// lives here, tested, instead of inline in the chat's state updater.
export function appendDictation(previous: string, spoken: string): string {
  const said = spoken.trim();
  if (!said) return previous;
  const typed = previous.replace(/\s+$/, '');
  return typed ? `${typed} ${said}` : said;
}

/**
 * The same rule, aimed at one field of a form.
 *
 * A board card has several text fields and one microphone at a time, so the
 * transcript has to land in the field it was tapped beside — not in whichever
 * one happens to be focused. Returns the same object when nothing was said, so
 * silence is not a render and not a "changed" state.
 */
export function dictationInto<D>(draft: D, field: keyof D, spoken: string): D {
  const value = draft[field];
  if (typeof value !== 'string') return draft;
  const next = appendDictation(value, spoken);
  if (next === value) return draft;
  return { ...draft, [field]: next } as D;
}

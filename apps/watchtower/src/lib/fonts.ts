// Typography: one face for the app, one for code — and the rule that decides
// which one is in effect.
//
// Two preferences, both stored locally next to the palette and the text size,
// because all three answer the same question ("how do I read this screen") and
// all three are replayed by the inline bootstrap in the route document so a
// reload does not flash a font the reader did not choose.
//
// **Why these faces.** The palette list is curated to ten and ten for a reason
// (see `themes.ts`), and a font list has the same failure mode: thirty families
// that differ in one terminal is a menu, not a choice. So each list is small and
// each entry is a face coders actually meet — Inter (the ubiquitous UI face),
// Geist (the geometric grotesk that ships with Next.js dashboards), Source Sans 3
// (humanist, narrower at the same size), Atkinson Hyperlegible (the one option
// chosen for legibility rather than taste), and for mono JetBrains Mono (the
// face this app already vendored for the Omarchy shelf), Fira Code, Source Code
// Pro and Geist Mono. Every one is OFL-1.1, vendored as **one latin variable
// woff2** (22–48 KB) in `public/fonts/`, exactly like the JetBrains file the
// easter egg brought: nothing is fetched from a third party at runtime, and a
// face is only downloaded when a stack naming it is in use (`font-display:
// swap`, so a slow one never blocks the shell).
//
// **One mono control, not two.** Code blocks, ids, counts and status pills all
// draw the same token, and "the monospaced face this app uses" is one setting. A
// second control splitting code from chrome would be two settings for one
// decision, and the panel is 320 px wide.
//
// **A choice always beats a palette, and a palette beats nothing.** An Omarchy
// palette (the picker's easter egg) is a theme whose *terminal* font is JetBrains
// Mono — the shelf was designed against it, which is why it sets the mono stack
// itself. That default stands until the reader picks a face of their own; after
// that the pick wins, on every palette, because a preference that a theme change
// silently reverts is not a preference. (Judged rather than assumed:
// palette_until_chosen 1.00.)

import { OMARCHY } from './omarchy';

export interface FontOption {
  id: string;
  label: string;
  /** A CSS font-family list. Kept in TS, not only in CSS, because xterm needs the
   *  real stack: it takes a family string and no variables. */
  stack: string;
}

/**
 * The stack the app is measured against — `index.css` declares the same list as
 * `--font-sans`, and the picker's "system" entry removes the inline property so
 * the two can never disagree about the default.
 */
export const SYSTEM_SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** The system mono stack (Tailwind's own default for `--font-mono`). */
export const SYSTEM_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

/** A vendored web face in front of the system stack, so a slow load still draws. */
function web(family: string, base: string): string {
  return `"${family}", ${base}`;
}

export const SANS_FONTS: FontOption[] = [
  { id: 'system', label: 'System UI', stack: SYSTEM_SANS },
  { id: 'inter', label: 'Inter', stack: web('Inter Web', SYSTEM_SANS) },
  { id: 'geist', label: 'Geist', stack: web('Geist Web', SYSTEM_SANS) },
  { id: 'source-sans-3', label: 'Source Sans 3', stack: web('Source Sans 3 Web', SYSTEM_SANS) },
  { id: 'atkinson', label: 'Atkinson Hyperlegible', stack: web('Atkinson Hyperlegible Web', SYSTEM_SANS) },
];

export const MONO_FONTS: FontOption[] = [
  { id: 'system', label: 'System mono', stack: SYSTEM_MONO },
  { id: 'jetbrains', label: 'JetBrains Mono', stack: web('JetBrains Mono Web', SYSTEM_MONO) },
  { id: 'fira-code', label: 'Fira Code', stack: web('Fira Code Web', SYSTEM_MONO) },
  { id: 'source-code-pro', label: 'Source Code Pro', stack: web('Source Code Pro Web', SYSTEM_MONO) },
  { id: 'geist-mono', label: 'Geist Mono', stack: web('Geist Mono Web', SYSTEM_MONO) },
];

export const SANS_KEY = 'watchtower-font-sans';
export const MONO_KEY = 'watchtower-font-mono';

/** "A font choice was applied" — one event, so every mounted copy agrees. */
export const FONTS_CHANGED = 'watchtower:fonts-changed';

/**
 * What is stored under each key: the id **and the stack that is in effect**.
 *
 * The stack is stored beside the id for the inline bootstrap only. That script
 * runs before any bundle and therefore cannot import this table, and duplicating
 * ten stacks into a string is how the two copies drift; storing the answer when
 * it is applied keeps one table. For mono it is the *resolved* stack, not the
 * chosen option's — otherwise a reload would replay the system mono while an
 * Omarchy palette is active and correct itself a moment later. Only the stack is
 * read back there, so an edited localStorage can name a font that does not
 * exist — a font, not markup.
 */
interface SavedFont {
  id: string;
  stack: string;
}

function optionFor(options: FontOption[], id: string): FontOption {
  return options.find((option) => option.id === id) ?? options[0];
}

function readChoice(key: string, options: FontOption[]): FontOption {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return options[0];
    const parsed = JSON.parse(raw) as Partial<SavedFont>;
    // An id this build no longer carries — a retired face — is the system one,
    // never a family nobody vendored.
    if (typeof parsed.id !== 'string') return options[0];
    return optionFor(options, parsed.id);
  } catch {
    return options[0];
  }
}

/** The stored sans id (`'system'` when nothing was chosen). */
export function readSansFont(): string {
  return readChoice(SANS_KEY, SANS_FONTS).id;
}

/** The stored mono id (`'system'` when nothing was chosen). */
export function readMonoFont(): string {
  return readChoice(MONO_KEY, MONO_FONTS).id;
}

export function sansStackFor(id: string): string {
  return optionFor(SANS_FONTS, id).stack;
}

/**
 * The mono stack in effect: the reader's choice, or — while they have never made
 * one — the active palette's own terminal font, if it has one.
 */
export function monoStackFor(id: string, schemeId = ''): string {
  const option = optionFor(MONO_FONTS, id);
  if (option.id !== 'system') return option.stack;
  // The shelf's themes are Omarchy's, and Omarchy installs JetBrains Mono as its
  // terminal font; the curated palettes have no opinion and keep the system one.
  return OMARCHY[schemeId] ? optionFor(MONO_FONTS, 'jetbrains').stack : option.stack;
}

/** The scheme id the root currently carries ('' for the app's own modes). */
function currentSchemeId(): string {
  try {
    return document.documentElement.getAttribute('data-theme') ?? '';
  } catch {
    return '';
  }
}

function announce(): void {
  try {
    window.dispatchEvent(new Event(FONTS_CHANGED));
  } catch {
    /* no window (prerender): there is no second copy to tell */
  }
}

function save(key: string, id: string, stack: string): void {
  try {
    localStorage.setItem(key, JSON.stringify({ id, stack }));
  } catch {
    /* private mode: the face still applies for this session */
  }
}

/** Write a stack as the root's inline variable, or clear it for the default one. */
function setStack(property: string, stack: string, fallback: string): void {
  const root = document.documentElement;
  if (stack === fallback) root.style.removeProperty(property);
  else root.style.setProperty(property, stack);
}

export function applySansFont(id: string): void {
  const option = optionFor(SANS_FONTS, id);
  setStack('--font-sans', option.stack, SYSTEM_SANS);
  save(SANS_KEY, option.id, option.stack);
  announce();
}

/**
 * Apply a mono choice. `schemeId` is passed by `applyScheme` because that runs
 * while `data-theme` is being written; elsewhere the root's own attribute is the
 * answer.
 */
export function applyMonoFont(id: string, schemeId = currentSchemeId()): void {
  const option = optionFor(MONO_FONTS, id);
  const stack = monoStackFor(option.id, schemeId);
  setStack('--font-mono', stack, SYSTEM_MONO);
  save(MONO_KEY, option.id, stack);
  announce();
}

/**
 * Re-resolve both variables from storage. Called on mount and after a palette is
 * applied — the mono answer depends on which palette is active, so a scheme
 * change has to re-run this even though no font was chosen.
 */
export function applyFonts(schemeId = currentSchemeId()): void {
  applySansFont(readSansFont());
  applyMonoFont(readMonoFont(), schemeId);
}

/** The mono stack in effect right now — xterm takes a family list, not a var. */
export function monoStack(): string {
  return monoStackFor(readMonoFont(), currentSchemeId());
}

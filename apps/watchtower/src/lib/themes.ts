// Base24 palettes: ten dark, ten light, and no two of them the same theme twice.
//
// The shape is this project's own theme engine — same keys, same
// object — so a scheme can be pasted between the two. The *palettes* are that
// project's for the schemes it already carried, and
// `tinted-theming/schemes` (base16) for the rest; the values are copied, never
// invented.
//
// **The curation rule, because a wall of twenty near-identical themes is what this
// replaced:** a scheme earns a slot for being one coders actually use (VS Code
// Marketplace installs, GitHub standing for the nvim-world ones), and it keeps the
// slot only if it is visually distinct from every other scheme in its mode. Two
// palettes that differ in one background step are one theme, not two — that is
// why this list has one Tokyo Night, one Catppuccin dark and one Catppuccin light,
// and why Monokai's adaptation is not here at all (its surface measured 10 from
// GitHub Dark's: the same near-black, which on a dashboard of surfaces and badges
// reads as the same theme). `themes.test.ts` now fails if two schemes are closer
// than the floor, so the pair that started this cannot come back by accident.
//
// Ten and ten is the other half of it: the picker draws two columns, and a mode
// that lists fourteen against six is a lopsided menu rather than a choice.
//
// Slot meanings, per the Base24 spec:
//   base00 background - base01 alt background - base02 selection - base03 comments
//   base04 dark foreground - base05 foreground - base06 light foreground - base07 lightest
//   base08 red - base09 orange - base0A yellow - base0B green - base0C cyan
//   base0D blue - base0E purple - base0F brown

import { applyFonts } from './fonts';
import { OMARCHY } from './omarchy';

export interface Scheme {
  label: string;
  /** Some entries carry null: the engine treats those as "follow the system". */
  mode: 'dark' | 'light' | null;
  pair?: string | null;
  p: Record<string, string>;
}

/**
 * Base24 slots onto this app's tokens.
 *
 * The app's own palettes map the same slots onto their twelve names; the palettes are
 * shared, the token vocabulary is not, so this table is the only part that had to
 * be rewritten rather than copied.
 *
 * A token maps to a slot, or to a function of the scheme when one slot is not
 * enough — `--color-mark` is the only one that needs a rule, and `markSlot` is
 * that rule.
 */
type Slot = string | ((scheme: Scheme) => string);

const TOKENS: Record<string, Slot> = {
  '--color-background': 'base00',
  '--color-card': 'base01',
  '--color-popover': 'base01',
  '--color-muted': 'base02',
  '--color-accent': 'base02',
  '--color-border': 'base02',
  '--color-input': 'base02',
  '--color-secondary': 'base02',
  '--color-ring': 'base03',
  '--color-muted-foreground': 'base04',
  '--color-foreground': 'base05',
  '--color-card-foreground': 'base05',
  '--color-accent-foreground': 'base05',
  '--color-secondary-foreground': 'base05',
  '--color-primary': 'base0D',
  '--color-primary-foreground': 'base00',
  '--color-destructive': 'base08',
  '--color-destructive-foreground': 'base00',
  '--color-success': 'base0B',
  '--color-warning': 'base0A',
  '--color-orange': 'base09',
  // The wordmark's beacon (SiteHeader): each palette's yellow slot is the light
  // in the tower's window.
  // Decorative, so there is no contrast rule like the mark's — but it is still a
  // token, because a fixed yellow is a sticker a scheme cannot repaint.
  '--color-beam': 'base0A',
  // The binoculars mark: the palette's magenta, resolved per scheme because a
  // couple of palettes put that slot almost on top of their background.
  '--color-mark': markSlot,
};

// --- the mark's colour -----------------------------------------------------
//
// The mark is the one element carrying a brand hue, and a pinned pink was the one
// thing on screen a scheme could not repaint: on gruvbox it clashed, and a pink
// logo on a monokai page reads as a sticker rather than part of the app. So it
// takes `base0E` — every palette's magenta/purple slot, which is where each one
// keeps its nearest analogue to the brand pink (dracula's base0E is literally
// `#ff79c6`).
//
// One exception, measured rather than felt: material-dark's magenta (`#550087` on
// `#222221`) is 1.32:1, i.e. an invisible logo. Below 3:1 — WCAG's floor for
// non-text graphics — the scheme's *foreground* takes over. A mark that cannot be
// seen is not a colour choice.
const MARK_SLOT = 'base0E';
const MARK_FALLBACK_SLOT = 'base05';
const MARK_MIN_CONTRAST = 3;

/** `#rgb`/`#rrggbb` → relative luminance, or `null` for anything else. */
function luminance(hex: string): number | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const digits = match[1];
  const full = digits.length === 3 ? digits.split('').map((d) => d + d).join('') : digits;
  const channel = (i: number) => {
    const v = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/**
 * WCAG contrast ratio between two hex colours, `null` when either is unreadable.
 * Exported because the mark's rule is a claim about legibility, and a claim is
 * only worth making if a test can check it.
 */
export function contrastRatio(a: string, b: string): number | null {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return null;
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** The slot a scheme paints the mark with: magenta, unless it would vanish. */
export function markSlot(scheme: Scheme): string {
  const accent = scheme.p[MARK_SLOT];
  const background = scheme.p.base00;
  if (!accent || !background) return MARK_FALLBACK_SLOT;
  const ratio = contrastRatio(accent, background);
  // An unparseable palette (not hex) keeps the accent: the fallback is a fix for
  // a measured problem, not a default.
  if (ratio === null || ratio >= MARK_MIN_CONTRAST) return MARK_SLOT;
  return MARK_FALLBACK_SLOT;
}

export const THEME_STORAGE_KEY = 'watchtower-theme-vars';

/**
 * "A theme change was applied" — one event, so every picker copy agrees.
 *
 * The picker lives in the site-wide header, but the *settings* are read by more
 * than one node (the panel's copy, and whatever reads a scheme's tokens), and
 * each holds its own label state. Without a signal a copy that did not make the
 * change keeps showing the old scheme until a reload — which is the difference
 * between "the palette changed" and "the palette will change next time".
 */
export const THEME_CHANGED = 'watchtower:theme-changed';

function announceThemeChange(): void {
  try {
    window.dispatchEvent(new Event(THEME_CHANGED));
  } catch {
    /* no window (prerender): there is no second copy to tell */
  }
}

/** The CSS variables a scheme implies, keyed by this app's token names. */
export function varsFor(id: string): Record<string, string> {
  const scheme = schemeFor(id);
  if (!scheme) return {};
  const vars: Record<string, string> = {};
  for (const [token, slot] of Object.entries(TOKENS)) {
    const value = scheme.p[typeof slot === 'function' ? slot(scheme) : slot];
    if (value) vars[token] = value;
  }
  return vars;
}

/**
 * The scheme behind an id: the curated list first, then Omarchy's shelf (the
 * easter egg in the picker — see `lib/omarchy.ts`). Everything that resolves a
 * saved id goes through here, so a hidden palette behaves exactly like a listed
 * one: tokens, mode, the mark rule, and surviving a reload.
 */
export function schemeFor(id: string): Scheme | undefined {
  return SCHEMES[id] ?? OMARCHY[id];
}

/** The label to show for an id, whatever shelf it came from. */
export function schemeLabel(id: string): string {
  return schemeFor(id)?.label ?? id;
}

export function modeFor(id: string): 'dark' | 'light' {
  const scheme = schemeFor(id);
  if (!scheme) return 'dark';
  if (scheme.mode) return scheme.mode;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyScheme(id: string): void {
  const root = document.documentElement;
  const vars = varsFor(id);
  for (const [token, value] of Object.entries(vars)) root.style.setProperty(token, value);
  const mode = modeFor(id);
  root.setAttribute('data-theme', id);
  root.style.colorScheme = mode;
  // Typography is a preference of its own, and one half of it depends on the
  // palette: the Omarchy shelf carries JetBrains Mono as its terminal font until
  // the reader picks a mono face. `applyFonts` owns that rule (`lib/fonts.ts`) and
  // writes the root's `--font-sans` / `--font-mono` — the wordmark's geometry is
  // not in either, which is why this is safe.
  applyFonts(id);
  // The app's own `.dark` palette must not fight the scheme's variables, which
  // are inline and therefore already win; the class is only kept for the smoothui
  // token blocks that key off `.dark`.
  root.classList.toggle('dark', mode === 'dark');
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify({ id, mode, vars }));
  } catch {
    /* private mode: the theme just will not persist */
  }
  announceThemeChange();
}

/**
 * The app's own modes, listed before any scheme.
 *
 * These are the palettes in `index.css` — the ones this app shipped with — and
 * they stay the default: a scheme is an opt-in skin, not a replacement. Applying
 * one clears the inline variables a scheme would have set.
 */
export type AppMode = 'light' | 'dark' | 'system';

export function applyAppMode(mode: AppMode): void {
  const root = document.documentElement;
  for (const token of Object.keys(varsFor(Object.keys(SCHEMES)[0] ?? ''))) {
    root.style.removeProperty(token);
  }
  const dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  root.classList.toggle('dark', dark);
  root.removeAttribute('data-theme');
  root.style.colorScheme = dark ? 'dark' : 'light';
  // No palette, so no palette's terminal font: the mono preference resolves on
  // its own (the choice, else the system stack).
  applyFonts('');
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify({ id: '', mode, vars: {}, appMode: mode }));
  } catch {
    /* ignore */
  }
  announceThemeChange();
}

export interface SavedTheme {
  /** Scheme id, or '' when one of the app's own modes is active. */
  id: string;
  mode: 'dark' | 'light';
  appMode?: AppMode;
}

export function readSaved(): SavedTheme | null {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedTheme>;
    if (typeof parsed.id !== 'string' || (parsed.mode !== 'dark' && parsed.mode !== 'light')) return null;
    // A scheme id that no longer exists — the curated list retired some — must boot
    // into the app's own palette, not into a `data-theme` naming a palette nobody
    // has: no variables, a label reading the raw id, and no way back but the picker.
    if (parsed.id && !schemeFor(parsed.id)) return null;
    return { id: parsed.id, mode: parsed.mode, appMode: parsed.appMode };
  } catch {
    return null;
  }
}

export const SCHEMES: Record<string, Scheme> = {
  "github-dark": { label: "GitHub Dark", mode: "dark", pair: "github-light-high-contrast",
    p: {"base00":"#0d1117","base01":"#151b23","base02":"#2f3742","base03":"#656c76","base04":"#9198a1","base05":"#d1d7e0","base06":"#f0f6fc","base07":"#ffffff","base08":"#ff7b72","base09":"#ffa657","base0A":"#d29922","base0B":"#3fb950","base0C":"#39c5cf","base0D":"#58a6ff","base0E":"#be8fff","base0F":"#ffa198"} },
  "one-dark": { label: "One Dark", mode: "dark", pair: "one-light",
    p: {"base00":"#282c34","base01":"#3f4451","base02":"#4f5666","base03":"#545862","base04":"#9196a1","base05":"#abb2bf","base06":"#e6e6e6","base07":"#ffffff","base08":"#e05561","base09":"#d18f52","base0A":"#e6b965","base0B":"#8cc265","base0C":"#42b3c2","base0D":"#4aa5f0","base0E":"#c162de","base0F":"#bf4034"} },
  "dracula": { label: "Dracula", mode: "dark", pair: null,
    p: {"base00":"#282a36","base01":"#21222c","base02":"#44475a","base03":"#6272a4","base04":"#9ea8c7","base05":"#f8f8f2","base06":"#f8f8f2","base07":"#ffffff","base08":"#ff5555","base09":"#ffb86c","base0A":"#f1fa8c","base0B":"#50fa7b","base0C":"#8be9fd","base0D":"#bd93f9","base0E":"#ff79c6","base0F":"#993333"} },
  "night-owl": { label: "Night Owl", mode: "dark", pair: null,
    p: {"base00":"#011627","base01":"#0b2942","base02":"#1d3b53","base03":"#4b6479","base04":"#7e96ad","base05":"#d6deeb","base06":"#e3e9f2","base07":"#ffffff","base08":"#ef5350","base09":"#f78c6c","base0A":"#ffcb8b","base0B":"#addb67","base0C":"#7fdbca","base0D":"#82aaff","base0E":"#c792ea","base0F":"#986ee2"} },
  "tokyo-night-dark": { label: "Tokyo Night", mode: "dark", pair: "tokyo-night-light",
    p: {"base00":"#1a1b26","base01":"#16161e","base02":"#2f3549","base03":"#444b6a","base04":"#787c99","base05":"#a9b1d6","base06":"#cbccd1","base07":"#d5d6db","base08":"#c0caf5","base09":"#a9b1d6","base0A":"#0db9d7","base0B":"#9ece6a","base0C":"#b4f9f8","base0D":"#2ac3de","base0E":"#bb9af7","base0F":"#f7768e"} },
  "gruvbox-dark": { label: "Gruvbox Dark", mode: "dark", pair: "gruvbox-light",
    p: {"base00":"#282828","base01":"#3c3836","base02":"#504945","base03":"#665c54","base04":"#928374","base05":"#ebdbb2","base06":"#fbf1c7","base07":"#f9f5d7","base08":"#cc241d","base09":"#d65d0e","base0A":"#d79921","base0B":"#98971a","base0C":"#689d6a","base0D":"#458588","base0E":"#b16286","base0F":"#9d0006"} },
  "nord": { label: "Nord", mode: "dark", pair: null,
    p: {"base00":"#2e3440","base01":"#3b4252","base02":"#434c5e","base03":"#4c566a","base04":"#d8dee9","base05":"#e5e9f0","base06":"#eceff4","base07":"#8fbcbb","base08":"#bf616a","base09":"#d08770","base0A":"#ebcb8b","base0B":"#a3be8c","base0C":"#88c0d0","base0D":"#81a1c1","base0E":"#b48ead","base0F":"#5e81ac"} },
  "solarized-dark-patched": { label: "Solarized Dark", mode: "dark", pair: "solarized-light",
    p: {"base00":"#001e26","base01":"#002731","base02":"#465a61","base03":"#6e7c7b","base04":"#979e96","base05":"#c0c0b0","base06":"#e9e2cb","base07":"#fcf4dc","base08":"#d01b24","base09":"#a57705","base0A":"#708183","base0B":"#728905","base0C":"#259185","base0D":"#2075c7","base0E":"#c61b6e","base0F":"#680d12"} },
  "catppuccin-mocha": { label: "Catppuccin Mocha", mode: "dark", pair: "catppuccin-latte",
    p: {"base00":"#1e1e2e","base01":"#181825","base02":"#313244","base03":"#45475a","base04":"#585b70","base05":"#cdd6f4","base06":"#f5e0dc","base07":"#b4befe","base08":"#f38ba8","base09":"#fab387","base0A":"#f9e2af","base0B":"#a6e3a1","base0C":"#94e2d5","base0D":"#89b4fa","base0E":"#cba6f7","base0F":"#f2cdcd"} },
  "everforest": { label: "Everforest Dark", mode: "dark", pair: "everforest-light-soft",
    p: {"base00":"#2d353b","base01":"#343f44","base02":"#475258","base03":"#859289","base04":"#9da9a0","base05":"#d3c6aa","base06":"#e6e2cc","base07":"#fdf6e3","base08":"#e67e80","base09":"#e69875","base0A":"#dbbc7f","base0B":"#a7c080","base0C":"#83c092","base0D":"#7fbbb3","base0E":"#d699b6","base0F":"#9da9a0"} },
  "github-light-high-contrast": { label: "GitHub Light", mode: "light", pair: "github-dark",
    p: {"base00":"#ffffff","base01":"#f6f8fa","base02":"#d1d9e0","base03":"#818b98","base04":"#59636e","base05":"#454c54","base06":"#25292e","base07":"#010409","base08":"#a0111f","base09":"#702c00","base0A":"#603700","base0B":"#024c1a","base0C":"#1b7c83","base0D":"#0349b4","base0E":"#622cbc","base0F":"#86061d"} },
  "one-light": { label: "One Light", mode: "light", pair: "one-dark",
    p: {"base00":"#e7e7e9","base01":"#dfdfe1","base02":"#cacace","base03":"#a0a1a7","base04":"#696c77","base05":"#383a42","base06":"#202227","base07":"#090a0b","base08":"#ca1243","base09":"#c18401","base0A":"#febb2a","base0B":"#50a14f","base0C":"#0184bc","base0D":"#4078f2","base0E":"#a626a4","base0F":"#986801"} },
  "ayu-light": { label: "Ayu Light", mode: "light", pair: null,
    p: {"base00":"#f8f9fa","base01":"#edeff1","base02":"#d2d4d8","base03":"#a0a6ac","base04":"#8a9199","base05":"#5c6166","base06":"#4e5257","base07":"#404447","base08":"#f07171","base09":"#fa8d3e","base0A":"#f2ae49","base0B":"#6cbf49","base0C":"#4cbf99","base0D":"#399ee6","base0E":"#a37acc","base0F":"#e6ba7e"} },
  "solarized-light": { label: "Solarized Light", mode: "light", pair: "solarized-dark-patched",
    p: {"base00":"#fdf6e3","base01":"#eee8d5","base02":"#93a1a1","base03":"#839496","base04":"#657b83","base05":"#586e75","base06":"#073642","base07":"#002b36","base08":"#dc322f","base09":"#cb4b16","base0A":"#b58900","base0B":"#859900","base0C":"#2aa198","base0D":"#268bd2","base0E":"#6c71c4","base0F":"#d33682"} },
  "tokyo-night-light": { label: "Tokyo Night Light", mode: "light", pair: "tokyo-night-dark",
    p: {"base00":"#d5d6db","base01":"#cbccd1","base02":"#dfe0e5","base03":"#9699a3","base04":"#4c505e","base05":"#343b59","base06":"#1a1b26","base07":"#1a1b26","base08":"#343b59","base09":"#965027","base0A":"#166775","base0B":"#485e30","base0C":"#3e6968","base0D":"#34548a","base0E":"#5a4a78","base0F":"#8c4351"} },
  "gruvbox-light": { label: "Gruvbox Light", mode: "light", pair: "gruvbox-dark",
    p: {"base00":"#fbf1c7","base01":"#ebdbb2","base02":"#d5c4a1","base03":"#bdae93","base04":"#7c6f64","base05":"#3c3836","base06":"#282828","base07":"#1d2021","base08":"#cc241d","base09":"#d65d0e","base0A":"#d79921","base0B":"#98971a","base0C":"#689d6a","base0D":"#458588","base0E":"#b16286","base0F":"#9d0006"} },
  "rose-pine-dawn": { label: "Rosé Pine Dawn", mode: "light", pair: null,
    p: {"base00":"#faf4ed","base01":"#fffaf3","base02":"#f2e9de","base03":"#9893a5","base04":"#797593","base05":"#575279","base06":"#575279","base07":"#cecacd","base08":"#b4637a","base09":"#ea9d34","base0A":"#d7827e","base0B":"#286983","base0C":"#56949f","base0D":"#907aa9","base0E":"#ea9d34","base0F":"#cecacd"} },
  "everforest-light-soft": { label: "Everforest Light", mode: "light", pair: "everforest",
    p: {"base00":"#f3ead3","base01":"#eae4ca","base02":"#ddd8be","base03":"#939f91","base04":"#829181","base05":"#5c6a72","base06":"#4d5960","base07":"#333c43","base08":"#f85552","base09":"#f57d26","base0A":"#dfa000","base0B":"#8da101","base0C":"#35a77c","base0D":"#3a94c5","base0E":"#df69ba","base0F":"#829181"} },
  "catppuccin-latte": { label: "Catppuccin Latte", mode: "light", pair: "catppuccin-mocha",
    p: {"base00":"#eff1f5","base01":"#e6e9ef","base02":"#ccd0da","base03":"#bcc0cc","base04":"#acb0be","base05":"#4c4f69","base06":"#dc8a78","base07":"#7287fd","base08":"#d20f39","base09":"#fe640b","base0A":"#df8e1d","base0B":"#40a02b","base0C":"#179299","base0D":"#1e66f5","base0E":"#8839ef","base0F":"#dd7878"} },
  "papercolor-light": { label: "PaperColor Light", mode: "light", pair: null,
    p: {"base00":"#eeeeee","base01":"#c4c4c4","base02":"#9e9e9e","base03":"#858585","base04":"#6b6b6b","base05":"#5e5e5e","base06":"#525252","base07":"#444444","base08":"#d70000","base09":"#d75f00","base0A":"#d75f00","base0B":"#008700","base0C":"#0087af","base0D":"#005f87","base0E":"#8700af","base0F":"#af0000"} },
};

// --- text size -------------------------------------------------------------
//
// A multiplier on the root font size, not a per-component size token. Every
// Tailwind size in this app is in rem, so scaling <html> scales type, spacing
// and radii together — the same thing the browser's zoom does, and the only
// option that reaches the vendored smoothui components without editing them.
//
// Kept next to the theme because it is the same kind of preference: stored
// locally, applied before first paint, and never sent to the server.

export const FONT_SCALE_KEY = 'watchtower-font-scale';

/** 90% … 160% in 5% steps. 100% is the default and removes the inline style. */
export const FONT_SCALE_STEPS = [
  0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.45, 1.5, 1.55, 1.6,
] as const;

export function readFontScale(): number {
  try {
    const raw = Number(localStorage.getItem(FONT_SCALE_KEY));
    if (Number.isFinite(raw) && raw >= 0.8 && raw <= 1.6) return raw;
  } catch {
    /* storage unavailable: the default is correct */
  }
  return 1;
}

export function applyFontScale(scale: number): void {
  const root = document.documentElement;
  if (Math.abs(scale - 1) < 0.001) {
    root.style.removeProperty('font-size');
    announceThemeChange();
    return;
  }
  root.style.fontSize = `${(16 * scale).toFixed(2)}px`;
  announceThemeChange();
}

export function saveFontScale(scale: number): void {
  try {
    localStorage.setItem(FONT_SCALE_KEY, String(scale));
  } catch {
    /* storage unavailable: the size still applies for this session */
  }
}

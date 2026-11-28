# Themes

Twenty schemes — ten dark, ten light — plus the app's own light/dark pair, which
is the default. A scheme is an opt-in skin, never a replacement: `index.css` keeps
the app's palettes, and picking a scheme sets inline custom properties that win
over them.

| Piece | Where |
|---|---|
| the palettes, the token mapping, the mark rule, apply/read/announce | `apps/watchtower/src/lib/themes.ts` |
| the picker (mode, text size, scheme list) | `components/ThemePicker.tsx` + `components/ThemeControls.tsx` |
| the app's own two palettes | `index.css` (`@theme` and `.dark`) |
| the invariants | `src/lib/themes.test.ts` |

## The list

Chosen for what coders actually run, and then pruned so that no two of them are
the same theme twice. Both halves have to hold: a list of ten that are all
grey-blue is worse than ten that are popular *and* different.

| dark | light |
|---|---|
| GitHub Dark | GitHub Light |
| One Dark | One Light |
| Dracula | Ayu Light |
| Night Owl | Solarized Light |
| Tokyo Night | Tokyo Night Light |
| Gruvbox Dark | Gruvbox Light |
| Nord | Rosé Pine Dawn |
| Solarized Dark | Everforest Light |
| Catppuccin Mocha | Catppuccin Latte |
| Everforest Dark | PaperColor Light |

Install standing, from the 2024 Marketplace round-ups (One Dark Pro ~9–9.8M,
GitHub themes ~11.8–14M, Dracula ~6.7–7.6M, Night Owl ~2.4–2.7M, Ayu ~2.3M,
Tokyo Night ~1.4–1.6M, Nord ~0.9–1M, Catppuccin ~0.4M rising fast). The nvim-world
schemes (Gruvbox, Everforest, Rosé Pine, Solarized) are there on GitHub standing
rather than Marketplace installs, which is where that half of the audience lives.

### What is not there, and why

- **One Tokyo Night, one Catppuccin per mode.** The list used to carry
  `tokyo-night-storm` (a background step off `tokyo-night-dark`) and both
  Catppuccin Mocha and Macchiato. Those are one theme written twice, which is
  what "some of the dark ones look the same" was about.
- **No Monokai.** Its adaptation (`monokai-vivid`) measured **10** from GitHub
  Dark — the same near-black surface. In an editor that difference is in the
  syntax colours; in this app the surface *is* most of the screen, so it reads as
  the same theme.
- **No `material-dark`, `zenburn`, `kanagawa-dragon`, `rose-pine`, `ayu-dark`.**
  Each was either further down the popularity list or too close to a scheme that
  stays. Ayu survives in the light half; Rosé Pine as Dawn.

### The distance metric

Two palettes are compared on three things, weighted 0.45 / 0.35 / 0.20:

1. **Surface** — RGB distance between the two `base00` values (scaled 0–100). The
   background is most of the screen; a dashboard is surfaces, borders, dots and
   badges, not a syntax rainbow.
2. **Accent hue spread** — the seven accent slots (red, orange, yellow, green,
   cyan, blue, purple) sorted by hue, compared pairwise, RMS'd. This is what
   separates two schemes that share a surface.
3. **Accent saturation** — the mean HSV saturation of those seven. Nord and One
   Dark share a steel-blue surface and roughly the same hues; nord's accents are
   *desaturated*, which is the whole of its character.

The floor is **8**. The retired duplicates scored **5**; the closest pair in the
current list scores **10** (`github-light-high-contrast ~ catppuccin-latte`,
`one-light ~ catppuccin-latte`, `gruvbox-light ~ everforest-light-soft`).
`themes.test.ts` recomputes this on every run, so a near-copy fails there before
it reaches the picker.

The metric is deliberately *not* colour-science ΔE: ΔE compresses near white, and
with it every light scheme looks equally distinct — which is how a list ends up
with five white themes in it.

## Palettes and their source

The object shape is this project's own theme engine (Base24: `base00`–`base0F`), so a
scheme can be pasted between the two projects. Values are copied from there for
the schemes it already carried, and from
[`tinted-theming/schemes`](https://github.com/tinted-theming/schemes) (base16
YAML) for the ones added here — Solarized Light, Rosé Pine Dawn, Everforest (both
modes), PaperColor Light, Nord. Night Owl is the widely used base16 mapping of
Sarah Drasner's palette. Nothing here is hand-mixed.

To add a scheme: paste the 16 slots and a `mode`, give it a `pair` if the other
mode has a sibling, and check it is not already here —

```bash
cd apps/watchtower && bun test src/lib/themes.test.ts
```

A scheme that fails the floor is worth a look at the two palettes side by side
before relaxing anything. Since the list is exactly ten a side, adding one means
retiring one, and the retired ids are the next section.

## Tokens, and the mark's exception

`TOKENS` in `themes.ts` is the only place a Base24 slot becomes this app's
vocabulary (`--color-background` ← `base00`, `--color-primary` ← `base0D`, …).
`--color-mark` is the one that needs a rule: the mark takes each palette's
`base0E` (its magenta — dracula's is literally `#ff79c6`), *unless* that slot is
under 3:1 against the scheme's own background, in which case the foreground takes
over. Below 3:1 a graphic is not a colour choice, it is a mark nobody can see.

On a light palette the failure mode is a *pale* magenta rather than a dark one,
so the rule fires there: `rose-pine-dawn` and `everforest-light-soft` paint the
mark in their `base05`. Both are asserted by name in the test.

## Storage, and ids that go away

The active scheme is a `localStorage` record (`watchtower-theme-vars`): the id,
the resolved mode, and the variables it set — so a first paint can apply the
palette without a flash. `THEME_CHANGED` (a `window` event) tells the other copy
of the picker that a change happened; without it, the copy that did not make the
change keeps showing the old label until a reload.

**A saved id that no longer exists is discarded** (`readSaved()` returns null) and
the app boots into its own palette. Retiring `material-dark` and `zenburn` would
otherwise have left affected browsers in a `data-theme` naming a palette nobody
has: no variables applied, the raw id as the label, and nothing to fix it but the
picker. There is a test for that path too.

## The picker

One popover, in the site header, at every width — the palette being judged is the
one on screen behind it. 320 px wide, two columns: it has to hold "Catppuccin
Mocha" and "PaperColor Light" without truncating, and at 420 px it clamps to
x 88…408 (measured). Pressing a palette closes the panel; **stepping the text size
does not**, because the new size is the preview. The same holds for the two font
selects.

## Fonts: one for text, one for code

The panel's third and fourth controls are native `<select>`s — `all` and `code` —
styled like every other field in the app (`min-h-9`, `border-border`,
`bg-background`). Picking applies immediately and does not close the popover, for
the same reason the text-size stepper does not: the app behind the panel *is* the
preview, and there is no other way to compare two faces.

| list | entries |
|---|---|
| `all` (`--font-sans`) | System UI · Inter · Geist · Source Sans 3 · Atkinson Hyperlegible |
| `code` (`--font-mono`) | System mono · JetBrains Mono · Fira Code · Source Code Pro · Geist Mono |

- **Curated like the palette list.** Five and five, each a face people meet (VS
  Code / GitHub / Next.js dashboards), and the two lists answer two different
  questions. A wall of thirty near-identical families is the same failure a wall
  of twenty themes was.
- **One mono control, not two.** Code blocks, ids, counts and status pills all
  draw `--font-mono`; "the monospaced face this app uses" is one setting. (Judged:
  one control 0.97.)
- **A choice beats a palette, and a palette beats nothing.** An Omarchy palette
  sets JetBrains Mono itself, because that shelf is Omarchy's and Omarchy installs
  JetBrains Mono as its terminal font. That default stands until the reader picks
  a mono face; after that the pick wins on every palette, because a preference a
  theme change silently reverts is not a preference. (Judged:
  `palette_until_chosen` 1.00.)
- **The system entry removes the inline variable** instead of writing a stack
  equal to the default: the default lives in `index.css` (`--font-sans`,
  `--font-mono` in `@theme`), and a copy in JS would be a second place it can be
  wrong. `fonts.test.ts` pins that the two lists and the stylesheet agree.
- **The web faces are vendored, not fetched.** Seven woff2 files in
  `public/fonts/` (JetBrains Mono was already there), one latin variable subset
  each, 22–48 KB, weight range 400–700 — the four weights this app uses — all
  OFL-1.1, downloaded once from Google Fonts' static CDN and served from this
  host. A `@font-face` is fetched only when a stack names it, so the default still
  ships no extra font; `font-display: swap` keeps a slow one from blocking.
- **The terminal follows.** xterm cannot read a CSS variable, so `monoStack()`
  hands it the resolved family list, and `LiveTerminal`'s existing root-style
  observer refits the grid when the face changes (the pty learns the new size in
  the same breath — a TUI drawing at the old width is the bug that refit exists
  for).
- **Storage is the id plus the stack in effect** (`watchtower-font-sans`,
  `watchtower-font-mono`). The stack is there for the inline bootstrap in
  `__root.tsx`, which runs before any bundle and cannot import the table; storing
  the *resolved* mono stack is what keeps an Omarchy reload from flashing the
  system mono first. An id this build no longer carries reads back as `system`.
- **Not in the mono stack: the wordmark.** Its geometry is measured px (see
  `Wordmark.tsx`), so it must not move with a reader's font.

## The easter egg: Omarchy's shelf

**Three taps on the picker's "theme" label** (inside 1.5 s) open a shelf of
Omarchy's own 23 themes. It is not a menu: nothing about the label looks like a
button, and the burst has to be deliberate — `registerTap` in `lib/easterEgg.ts`
keeps the timestamps, forgets anything older than the window, and fires on the
third. Two taps, a pause, and one more is *not* three taps.

What a pick does, in order:

1. **The palette** — Omarchy's `colors.toml`, mapped onto the same Base24 slots as
   everything else (`lib/omarchy.ts`), applied through `applyScheme` exactly like a
   listed scheme. The mark's 3:1 rule applies; on the five light palettes it
   already fires once (`catppuccin-latte`).
2. **The typeface** — `--font-mono` becomes **JetBrains Mono**, one 31 KB variable
   woff2 (latin subset) in `public/fonts/`, because that is what Omarchy installs
   (`ttf-jetbrains-mono-nerd-basic` in its base packages) and it is OFL-1.1 and on
   Google Fonts, so carrying it is allowed. It is *only* set while an Omarchy theme
   is active: the curated list is measured against the system mono, and
   `--font-mono` is counts, pills and ids — never the wordmark's geometry.
3. **The wallpaper** — the login screen (`views/Login.tsx`) wears that theme's
   wallpaper, 1280 × 720 at q0.7 in `public/omarchy/<slug>.jpg`, with a 55 % scrim
   of `--color-background` over it so the card stays readable on a sunset, a snow
   field or a ship at sea. Only the active theme's file is ever fetched. No saved
   theme, or a curated scheme → no wallpaper, just the app's surface.

**A theme carries no font in Omarchy.** Fonts are a global setting there
(`omarchy font set <family>`, chosen from installed monospace families), so there
is nothing per theme to copy; JetBrains Mono is the one Omarchy itself ships and
the one its screenshots are taken in. The repo also carries `omarchy.ttf`, an
*icon* font of 24 private-use glyphs for agent marks — not used here.

### Where the shelf's data comes from

- `themes/<slug>/colors.toml` in [basecamp/omarchy](https://github.com/basecamp/omarchy)
  (MIT). Two shapes, both kept honest rather than rewritten: five themes already
  speak Base24 (`background`, `lighter_background`, `selection`, `muted`,
  `dark_foreground`, `foreground`, `light_foreground`, `bright_foreground` + accent
  names, plus their own `mode`); eighteen are ANSI terminal palettes, and mapping
  those needed three decisions, all recorded in `lib/omarchy.ts`: `base02` is ANSI's
  bright black rather than `selection_background` (terminal selections are vivid,
  and `base02` here is the muted wash and the border), `base0D` is the theme's
  `accent`, and `base09` falls back to bright red because ANSI has no orange.
- The wallpapers are the first file in each theme's `backgrounds/` directory,
  downscaled here (the originals run to 5 K and 4 MB) with the headless Chromium
  that verifies UI in this repo — there is no imagemagick on the box. 1.8 MB for all
  twenty-three; the art belongs to whoever made it, and the shelf's footer credits
  Omarchy and links [omarchy.org/themes](https://omarchy.org/themes/).

### Pinned

`src/lib/omarchy.test.ts`: 23 palettes × 16 hex slots, no id collides with the
curated ten-and-ten (every shelf id is `omarchy-<slug>`), each `mode` matches its
own background's lightness, every palette's mark clears 3:1, and every theme's
wallpaper file exists and is bigger than a placeholder. `easterEgg.test.ts` pins
the three-taps-in-1.5-s rule.

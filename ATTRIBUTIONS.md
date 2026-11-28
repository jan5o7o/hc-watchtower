# Attributions

hc-watchtower is licensed under the Apache License 2.0 (see [`LICENSE`](./LICENSE)).
It bundles, vendors or derives from the third-party material below. These facts
were verified on 2026-11-21.

## Watchtower icon

"Watchtower" by Delapouite — https://game-icons.net/1x1/delapouite/watchtower.html
Obtained via SVG Repo (id 323619) — https://www.svgrepo.com/svg/323619/watchtower
Licensed under CC BY 3.0 — https://creativecommons.org/licenses/by/3.0/

Changes: the in-app mark
([`apps/watchtower/src/components/WatchtowerMark.tsx`](./apps/watchtower/src/components/WatchtowerMark.tsx))
renders the same path in `currentColor` instead of black;
[`apps/watchtower/public/favicon.svg`](./apps/watchtower/public/favicon.svg) is a
cropped, recoloured derivative of
[`apps/watchtower/public/watchtower.svg`](./apps/watchtower/public/watchtower.svg);
`public/watchtower.svg` is the unmodified asset.

Used as an identity mark, not a trademark; this project claims no exclusive right
to it.

## Theme palettes

Base24 schemes from tinted-theming/schemes (MIT); Omarchy palettes from Omarchy
(MIT) — https://github.com/basecamp/omarchy. See
[`docs/themes.md`](./docs/themes.md) for the curated list and where each palette
comes from.

## Wallpapers

[`apps/watchtower/public/omarchy/`](./apps/watchtower/public/omarchy/)`*.jpg` are
downscaled copies of the backgrounds shipped in the MIT-licensed Omarchy
repository (same theme names). The subjects are public-domain paintings; the
downscaling and re-encoding are ours.

## Typefaces

Inter, Geist, Geist Mono, Source Sans 3, Source Code Pro, Fira Code, JetBrains
Mono, Atkinson Hyperlegible — SIL Open Font License 1.1. The licence text ships
beside the files at
[`apps/watchtower/public/fonts/OFL.txt`](./apps/watchtower/public/fonts/OFL.txt).

**SO7O BRUT** (five cuts: Slab, Square, Condensed, Wide, Light) by Jan So7o —
https://github.com/jan5o7o/so7o-brut. SIL Open Font License 1.1 with Reserved
Font Name "So7o Brut". Vendored unmodified for the experimental page
[`site/brut.html`](./site/brut.html), with the licence beside the files at
[`site/fonts/so7o-brut/OFL.txt`](./site/fonts/so7o-brut/OFL.txt). No font is
renamed, modified, or sold; the typeface's own site (MIT) is not copied —
`brut.html` has its own stylesheet.

## Vendored UI components

[`apps/watchtower/src/components/ui/`](./apps/watchtower/src/components/ui/)`*`
are copied verbatim from the smoothui.dev registry — MIT,
https://github.com/educlopez/smoothui. See
[`SOURCES.md`](./apps/watchtower/src/components/ui/SOURCES.md) for the
per-component registry URLs and fetch dates (the only permitted change is the
`cn` import path).

---

## Licence texts

### MIT

The Base24 schemes, the Omarchy palettes and wallpapers, and the smoothui.dev
components are used under the MIT License, reproduced here with each upstream
copyright line:

```
Copyright (c) 2022 Tinted Theming (https://github.com/tinted-theming)
Copyright (c) David Heinemeier Hansson
Copyright (c) 2024 Eduardo Calvo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### SIL Open Font License 1.1

The full text is at
[`apps/watchtower/public/fonts/OFL.txt`](./apps/watchtower/public/fonts/OFL.txt).

### CC BY 3.0

The Watchtower icon is licensed under Creative Commons Attribution 3.0
Unported — https://creativecommons.org/licenses/by/3.0/.

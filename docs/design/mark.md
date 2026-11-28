# The mark: what it is, and whether to draw our own

**Decision, 2026-11-21: keep the game-icons tower.** It is the identity the app
already has, it is legally clear with attribution, and it is the most recognisable
of the nine marks measured. The letterform idea is recorded below as a *rejected
alternative with its reasons*, so it is not re-litigated — it is a real option,
just not this release's.

**Finding: a brutalist *tower* does not survive 16 px; a brutalist *letterform*
does.** Evidence and costs below, measured on 2026-11-21.

## 1. Where we stand

`public/watchtower.svg` is the "watchtower" glyph from **game-icons.net by
Delapouite**, reached through SVG Repo (id 323619), licensed **CC BY 3.0**.
Redistributable with attribution — see the `ATTRIBUTIONS.md` block in
[`../public-release-checklist.md`](../public-release-checklist.md). So the
licence is *closed*: nothing forces a replacement.

What the code requires of any mark is the real constraint, and it is four things:

| requirement | where |
|---|---|
| one **filled** path whose counters are **holes** (opposite winding), because the beacon's glow is painted *behind* the mark and shows only through the panes | `components/WatchtowerMark.tsx`, `index.css` |
| a **right-hand window** whose left edge is the light's source: `clip-path` starts at 14.5 px, which is viewBox x 272 | `index.css` `.wordmark-shine` |
| an ink **foot** that stands on the word's baseline — the box is nudged `-translate-y-[2.1px]` because the ink bottom is viewBox y 489.9 | `components/Wordmark.tsx` |
| **no curves** — the test rasterises only `M m L l H h V v Z` | `components/WatchtowerMark.test.ts` |

That last one is a happy accident: the existing test cannot even parse a curved
path, so a brutalist (curve-free) mark is checked for free.

## 2. What was tried, and what it read as at 16 px

Seven silhouettes, each rendered at 16 / 20 / 24 / 32 / 64 px on light and dark,
and in the wordmark row with the real beam geometry. The question asked of every
one was *"what is this, at 16 px, with no caption?"*

| candidate | grammar | reads as, at 16 px |
|---|---|---|
| two flares, hard corners | slab | an **I-beam** / the numeral 1 |
| chamfered cap | 45° chamfer | the same I-beam, softer |
| tall octagon | 45° chamfer | a **pill** — chamfers this small read as *curves*, the opposite of the rule |
| pure square monolith | hard 90° | a **rectangle** (no information) |
| lantern block, flush base | slab | a **hammer** / "T" |
| monolith + punched windows | slab + counters | a **calculator** / floppy disk |
| wide lantern slit | slab + counters | a **staple** / π |
| **"W" from So7o Brut Square** | the typeface itself | **a W** |

The pattern is not a coincidence. A tower is recognised at small size by its
*lattice and flare* — the thing the current glyph has and a brutalist mass
removes. A flare plus a narrow shaft *is* the letter I; a solid block with two
counters is a device. Brutalist mass buys legibility of *edges*, not of *identity*.

The letterform is the only candidate that is unambiguous, because that is what a
typeface is engineered for. And it is genuinely "brutalist inspired" for the best
possible reason: it *is* the grammar — zero curves, 45° chamfers, slab stems,
punched counters — rather than a drawing that imitates it.

## 3. What a letterform mark costs

The typeface is the operator's own: **So7o Brut**, five cuts, 102 glyphs, OFL-1.1
with **Reserved Font Name "So7o Brut"** (a modified font must be renamed; set type
is unaffected). So there is no attribution problem, and the mark and the word can
share one skeleton.

- [ ] **Mark = `W`** from `So7oBrutSquare-Regular.ttf`, inlined as a path (not as
      text — the mark must take `currentColor` and must not depend on a font load).
      Cap height is 700/1000, so a 16 px ink box is ~23 px of type; the box needs
      re-deriving, not the current 16.
- [ ] **The beacon loses its window.** A `W` has no counter to shine through, so
      the beam's source moves to the stem's right edge. The mechanism
      (`clip-path` + a reversed copy of the word) is unchanged; the *story* is
      "the light crosses the letter", not "out of the window". Decide whether that
      is acceptable before drawing anything.
- [ ] **The wordmark is re-measured end to end.** `wordmark-shine` is 130 × 30.5 px
      with the baseline at 20.4, the reversed copy landing on the real word, and
      the beam's hypotenuse at the 'o' (88.8 px). Uppercase "WATCHTOWER" in a slab
      face is a different word at a different width, with a different 'o' — and
      `siteTrail`/the rail row (240 px) have to hold it. This is the single largest
      item, and it is measurement, not drawing.
- [ ] `WatchtowerMark.test.ts` — the five point probes are this glyph's geometry;
      replace them with the new keyhole probes (and keep the "mark === favicon"
      byte pin).
- [ ] Rows R in the exploratory render were drawn with the **old** beam geometry,
      so they show the idea, not a proof. Nothing here has been verified at
      420/840/1280.

Estimate: ~1 day including the geometry pass, versus ~15 minutes to add the
attribution and keep what we have.

## 4. Decision

**Keep the game-icons tower. Add its attribution. Ship.**

That is the whole of the work: the `ATTRIBUTIONS.md` block in the checklist. No
code changes, no re-measured light, no test rewrite — and the app keeps the mark
it has had on the tab, the header and the login since the first release.

Recorded so it is not reopened:

- **The letterform is the only good alternative** — mark `W` from So7o Brut Square,
  wordmark set in the same face, light re-measured (~1 day). It is a genuine
  identity upgrade and a *deliberate* one; it is not an icon swap, and doing the
  mark alone would put a brutalist W next to a system-ui lowercase word.
- **Do not** replace the tower with another mass-and-chamfer silhouette. Eight
  attempts across two rounds, each wrong in a different way, is enough data.
- **The one thing to watch:** a CC BY icon cannot be an exclusive mark. If this
  ever becomes a product with a brand, the letterform (or a commissioned mark) is
  the path — and that decision is cheaper before a logo is printed than after.

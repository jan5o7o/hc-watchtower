// The binoculars mark's colour is a rule, not a hardcoded hue, so it gets a test.
//
// Two things can silently break it: a palette with no mark colour (the Tailwind
// token would fall back to the inherited text colour and the mark would stop
// following the theme), and a palette whose magenta sits on top of its own
// background (an invisible logo — material-dark measured 1.32:1). Neither shows
// up in a typecheck, and neither is visible in a screenshot of the *default* theme,
// which is exactly why this file exists.
import { describe, expect, test } from 'bun:test';
import { SCHEMES, THEME_STORAGE_KEY, contrastRatio, markSlot, readSaved, varsFor } from './themes';

/**
 * How far apart two palettes look, in points: the surface (that is what a
 * dashboard is mostly made of), the *hues* of the seven accents, and how saturated
 * they are — nord and one dark share a steel-blue surface but nord's accents are
 * desaturated, which is the whole of its character.
 */
const NEAR_DUPLICATE_FLOOR = 8;

function schemeDistance(a: Record<string, string>, b: Record<string, string>): number {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const hsv = (hex: string) => {
    const [r, g, b] = rgb(hex).map((v) => v / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    const hue = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (hue * 60 + 360) % 360, s: max === 0 ? 0 : d / max };
  };
  const surface = (() => {
    const A = rgb(a.base00);
    const B = rgb(b.base00);
    return (Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]) / 255) * 100;
  })();
  const keys = ['base08', 'base09', 'base0A', 'base0B', 'base0C', 'base0D', 'base0E'];
  const hues = (p: Record<string, string>) => keys.map((k) => hsv(p[k]).h).sort((x, y) => x - y);
  const meanSat = (p: Record<string, string>) => (keys.reduce((sum, k) => sum + hsv(p[k]).s, 0) / keys.length) * 100;
  const ha = hues(a);
  const hb = hues(b);
  const spread = Math.sqrt(ha.reduce((sum, v, i) => sum + (((v - hb[i] + 540) % 360) - 180) ** 2, 0) / ha.length);
  return Math.round(0.45 * surface + 0.35 * spread + 0.2 * Math.abs(meanSat(a) - meanSat(b)));
}

describe('the mark follows the theme', () => {
  const ids = Object.keys(SCHEMES);

  test('every scheme paints the mark', () => {
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const vars = varsFor(id);
      expect({ id, mark: vars['--color-mark'] }).toEqual({ id, mark: SCHEMES[id].p[markSlot(SCHEMES[id])] });
      expect(vars['--color-mark']).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  test('the mark is legible on every scheme background', () => {
    for (const id of ids) {
      const vars = varsFor(id);
      const ratio = contrastRatio(vars['--color-mark'], vars['--color-background']);
      expect({ id, legible: ratio !== null && ratio >= 3 }).toEqual({ id, legible: true });
    }
  });

  test('the magenta is used unless it would vanish — the pale light schemes fall back', () => {
    const fellBack = ids.filter((id) => markSlot(SCHEMES[id]) !== 'base0E');
    // Both are light schemes whose purple slot sits too close to their paper for a
    // 3:1 graphic; on a light palette that is a *pale* magenta, not a broken one.
    expect(fellBack).toEqual(['rose-pine-dawn', 'everforest-light-soft']);
    // …and there it is the foreground that takes over, not an arbitrary hue.
    expect(markSlot(SCHEMES['everforest-light-soft'])).toBe('base05');
  });

  test('ten dark and ten light — the picker draws two columns', () => {
    const byMode = { dark: 0, light: 0 };
    for (const id of ids) byMode[SCHEMES[id].mode === 'light' ? 'light' : 'dark'] += 1;
    expect(byMode).toEqual({ dark: 10, light: 10 });
  });

  test('every pair points at a real scheme of the other mode', () => {
    for (const id of ids) {
      const pair = SCHEMES[id].pair;
      if (!pair) continue;
      expect({ id, pairExists: Boolean(SCHEMES[pair]) }).toEqual({ id, pairExists: true });
      expect({ id, pairMode: SCHEMES[pair].mode }).toEqual({ id, pairMode: SCHEMES[id].mode === 'dark' ? 'light' : 'dark' });
    }
  });

  test('no two schemes in a mode are the same theme twice', () => {
    // The complaint this list was rebuilt for: tokyo night dark and its "storm"
    // variant measured 5, and catppuccin mocha and macchiato 5 — the same theme
    // with one background step between them. The floor is 8, and the closest pair
    // now sits at 10, so a near-copy fails here before it reaches the picker.
    const close: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = SCHEMES[ids[i]];
        const b = SCHEMES[ids[j]];
        if (a.mode !== b.mode) continue;
        const d = schemeDistance(a.p, b.p);
        if (d < NEAR_DUPLICATE_FLOOR) close.push(`${ids[i]} ~ ${ids[j]} = ${d}`);
      }
    }
    expect(close).toEqual([]);
  });

  test('app palettes declare the tokens the header paints with in both modes', async () => {
    const css = await Bun.file(new URL('../index.css', import.meta.url)).text();
    const theme = css.slice(css.indexOf('@theme'), css.indexOf('.dark {'));
    const dark = css.slice(css.indexOf('.dark {'));
    expect(theme).toContain('--color-mark:');
    expect(dark).toContain('--color-mark:');
    // The wordmark's beacon: a fixed yellow would be the one hue no scheme could
    // repaint, which is the bug the mark's token exists to prevent.
    expect(theme).toContain('--color-beam:');
    expect(dark).toContain('--color-beam:');
  });

  test('every scheme paints the beacon with its own yellow slot', () => {
    for (const id of ids) {
      const vars = varsFor(id);
      expect({ id, beam: vars['--color-beam'] }).toEqual({ id, beam: SCHEMES[id].p.base0A });
      expect(vars['--color-beam']).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe('a saved scheme', () => {
  test('a retired id boots into the app palette instead of a name nobody has', () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as unknown as Storage;
    // `material-dark` and `zenburn` are palettes this list used to carry.
    store.set(THEME_STORAGE_KEY, JSON.stringify({ id: 'zenburn', mode: 'dark', vars: {} }));
    expect(readSaved()).toBeNull();
    // A live id still reads back.
    store.set(THEME_STORAGE_KEY, JSON.stringify({ id: 'one-dark', mode: 'dark', vars: {} }));
    expect(readSaved()?.id).toBe('one-dark');
  });
});

describe('contrastRatio', () => {
  test('is the WCAG ratio, and handles both hex lengths', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#000', '#fff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
  });

  test('says nothing rather than guessing at a non-hex colour', () => {
    expect(contrastRatio('oklch(0.5 0.1 200)', '#fff')).toBeNull();
    expect(contrastRatio('#gggggg', '#fff')).toBeNull();
  });
});

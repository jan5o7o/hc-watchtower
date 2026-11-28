// Two things about the font picker can break without looking broken.
//
// 1. **The rule** — a mono choice always wins, and an Omarchy palette keeps its
//    own terminal font only until the reader has chosen one. Inverted, a theme
//    change silently reverts a preference, which is a font that changes back on
//    reload and looks like a bug nobody can reproduce.
// 2. **The bootstrap's copy** — the inline script in `__root.tsx` replays a stack
//    out of localStorage, so what `applyMonoFont` stores must be the *resolved*
//    stack (JetBrains on an Omarchy palette), not the chosen option's. Store the
//    wrong one and a reload flashes the system mono and then fixes itself.
//
// Neither is visible in a typecheck or in a screenshot of the default theme, which
// is why they are pinned here.
import { beforeEach, describe, expect, test } from 'bun:test';
import { OMARCHY } from './omarchy';
import {
  FONTS_CHANGED,
  MONO_FONTS,
  MONO_KEY,
  SANS_FONTS,
  SANS_KEY,
  SYSTEM_MONO,
  SYSTEM_SANS,
  applyFonts,
  applyMonoFont,
  applySansFont,
  monoStackFor,
  readMonoFont,
  readSansFont,
  sansStackFor,
} from './fonts';

/** A localStorage and a root element, which is all these functions touch. */
function stubDom(): { root: Map<string, string>; store: Map<string, string> } {
  const root = new Map<string, string>();
  const store = new Map<string, string>();
  const element = {
    style: {
      setProperty: (k: string, v: string) => void root.set(k, v),
      removeProperty: (k: string) => void root.delete(k),
    },
    getAttribute: (name: string) => (name === 'data-theme' ? (root.get('data-theme') ?? null) : null),
    setAttribute: (name: string, value: string) => void root.set(name, value),
    removeAttribute: (name: string) => void root.delete(name),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = { documentElement: element };
  g.window = { dispatchEvent: () => true };
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  };
  return { root, store };
}

const omarchyId = Object.keys(OMARCHY)[0];

beforeEach(() => {
  stubDom();
});

describe('the two lists', () => {
  test('are curated and short, and the first entry of each is the system one', () => {
    expect(SANS_FONTS[0].id).toBe('system');
    expect(MONO_FONTS[0].id).toBe('system');
    // A wall of near-identical families is the failure this replaced; five and
    // five is the list, and adding a sixth is a curation decision, not a patch.
    expect(SANS_FONTS.length).toBe(5);
    expect(MONO_FONTS.length).toBe(5);
  });

  test('have unique ids and a vendored family in front of the system stack', () => {
    for (const [list, base] of [
      [SANS_FONTS, SYSTEM_SANS],
      [MONO_FONTS, SYSTEM_MONO],
    ] as const) {
      expect(new Set(list.map((font) => font.id)).size).toBe(list.length);
      for (const font of list) {
        if (font.id === 'system') {
          expect(font.stack).toBe(base);
          continue;
        }
        // `"Family Web", ui-…` — a quoted vendored face, then the fallback, so a
        // slow woff2 never leaves the app without a font.
        expect(font.stack).toMatch(/^"[^"]+ Web", /);
        expect(font.stack.endsWith(base)).toBe(true);
      }
    }
  });

  test('the system stacks are the ones index.css declares', async () => {
    const css = await Bun.file(new URL('../index.css', import.meta.url)).text();
    expect(css).toContain(`--font-sans: ${SYSTEM_SANS};`);
    expect(css).toContain(`--font-mono: ${SYSTEM_MONO};`);
    // Every non-system face has an @font-face to fetch; a name with no face is a
    // pick that silently does nothing.
    for (const font of [...SANS_FONTS, ...MONO_FONTS]) {
      if (font.id === 'system') continue;
      const family = font.stack.slice(1, font.stack.indexOf('"', 1));
      expect({ family, declared: css.includes(`font-family: '${family}';`) }).toEqual({ family, declared: true });
    }
  });
});

describe('which mono face is in effect', () => {
  test('a choice wins over any palette, including an Omarchy one', () => {
    expect(monoStackFor('fira-code', omarchyId)).toBe(monoStackFor('fira-code', ''));
    expect(monoStackFor('fira-code', omarchyId)).not.toBe(SYSTEM_MONO);
  });

  test('an Omarchy palette keeps JetBrains Mono until a choice is made', () => {
    expect(monoStackFor('system', omarchyId)).toBe(monoStackFor('jetbrains'));
    expect(monoStackFor('system', 'gruvbox-dark')).toBe(SYSTEM_MONO);
    expect(monoStackFor('system', '')).toBe(SYSTEM_MONO);
  });

  test('an id this build does not carry is the system face, not a missing one', () => {
    expect(sansStackFor('comic-sans')).toBe(SYSTEM_SANS);
    expect(monoStackFor('comic-sans')).toBe(SYSTEM_MONO);
    expect(monoStackFor('comic-sans', omarchyId)).toBe(monoStackFor('jetbrains'));
  });
});

describe('what is stored for the inline bootstrap', () => {
  test('the resolved mono stack, not the option that was picked', () => {
    const { store } = stubDom();
    applyMonoFont('system', omarchyId);
    const saved = JSON.parse(store.get(MONO_KEY) ?? '{}');
    expect(saved.id).toBe('system');
    // The bootstrap replays `stack` verbatim, so a system stack here would flash
    // the wrong face on every reload of an Omarchy palette.
    expect(saved.stack).toBe(monoStackFor('jetbrains'));
  });

  test('the sans stack, and a reload reads the choice back', () => {
    const { store } = stubDom();
    applySansFont('inter');
    expect(JSON.parse(store.get(SANS_KEY) ?? '{}')).toEqual({ id: 'inter', stack: sansStackFor('inter') });
    expect(readSansFont()).toBe('inter');
    expect(readMonoFont()).toBe('system');
  });

  test('an id that was retired boots into the system face instead of a raw id', () => {
    const { store } = stubDom();
    store.set(SANS_KEY, JSON.stringify({ id: 'helvetica-neue-9', stack: 'Nope' }));
    store.set(MONO_KEY, 'not json');
    expect(readSansFont()).toBe('system');
    expect(readMonoFont()).toBe('system');
  });
});

describe('applying the stored choice', () => {
  test('writes each stack as an inline variable and clears it for the default', () => {
    const { root } = stubDom();
    applySansFont('geist');
    applyMonoFont('geist-mono', '');
    expect(root.get('--font-sans')).toBe(sansStackFor('geist'));
    expect(root.get('--font-mono')).toBe(monoStackFor('geist-mono', ''));

    applySansFont('system');
    applyMonoFont('system', 'gruvbox-dark');
    // Removed, not written: the default belongs to `index.css`, and a copy here
    // would be a second place the default can be wrong.
    expect(root.has('--font-sans')).toBe(false);
    expect(root.has('--font-mono')).toBe(false);
  });

  test('applyFonts is the single reader: storage in, both variables out', () => {
    const { root, store } = stubDom();
    store.set(SANS_KEY, JSON.stringify({ id: 'atkinson', stack: sansStackFor('atkinson') }));
    store.set(MONO_KEY, JSON.stringify({ id: 'source-code-pro', stack: '' }));
    applyFonts('');
    expect(root.get('--font-sans')).toBe(sansStackFor('atkinson'));
    expect(root.get('--font-mono')).toBe(monoStackFor('source-code-pro', ''));
    // And the stored mono stack is corrected on the way, for the bootstrap.
    expect(JSON.parse(store.get(MONO_KEY) ?? '{}').stack).toBe(monoStackFor('source-code-pro', ''));
  });

  test('a change is announced, so every mounted copy agrees', () => {
    const seen: string[] = [];
    (globalThis as unknown as { window: { dispatchEvent: (e: Event) => boolean } }).window = {
      dispatchEvent: (event: Event) => {
        seen.push(event.type);
        return true;
      },
    };
    applySansFont('inter');
    applyMonoFont('fira-code');
    expect(seen).toEqual([FONTS_CHANGED, FONTS_CHANGED]);
  });
});

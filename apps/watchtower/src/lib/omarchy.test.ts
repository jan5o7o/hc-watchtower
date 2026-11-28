// Omarchy's shelf — the picker's easter egg — pinned like any other palette source.
//
// Three things can quietly go wrong here: a palette that is not 16 slots (the
// token map silently drops tokens), an id that collides with the curated list (the
// picker's ten-and-ten stops being ten), and a wallpaper that the login screen
// asks for and the build does not carry (a 404 behind a 55 % scrim reads as "the
// feature is broken", not as "the file is missing").
import { describe, expect, test } from 'bun:test';
import { OMARCHY, omarchyWallpaper } from './omarchy';
import { SCHEMES, contrastRatio, varsFor } from './themes';

const ids = Object.keys(OMARCHY);

describe('the omarchy shelf', () => {
  test('twenty-three themes, sixteen slots each, all hex', () => {
    expect(ids.length).toBe(23);
    for (const id of ids) {
      const p = OMARCHY[id].p;
      expect({ id, slots: Object.keys(p).length }).toEqual({ id, slots: 16 });
      for (const [slot, value] of Object.entries(p)) {
        expect({ id, slot, hex: /^#[0-9a-f]{6}$/.test(value) }).toEqual({ id, slot, hex: true });
      }
    }
  });

  test('none of them is in the curated list', () => {
    for (const id of ids) {
      expect({ id, curated: Boolean(SCHEMES[id]) }).toEqual({ id, curated: false });
      expect(id.startsWith('omarchy-')).toBe(true);
    }
  });

  test('each mode matches its own background', () => {
    for (const id of ids) {
      const { mode, p } = OMARCHY[id];
      // a light surface is the one black sits farthest from
      const light = (contrastRatio('#000000', p.base00) ?? 0) > (contrastRatio('#ffffff', p.base00) ?? 0);
      expect({ id, mode }).toEqual({ id, mode: light ? 'light' : 'dark' });
    }
  });

  test('the mark is visible on every one of them', () => {
    for (const id of ids) {
      const mark = varsFor(id)['--color-mark'];
      const ratio = contrastRatio(mark, OMARCHY[id].p.base00);
      expect({ id, visible: Boolean(ratio && ratio >= 3) }).toEqual({ id, visible: true });
    }
  });

  test('every theme has its wallpaper, and only omarchy ids resolve to one', async () => {
    expect(omarchyWallpaper('one-dark')).toBeNull();
    expect(omarchyWallpaper('')).toBeNull();
    for (const id of ids) {
      const path = omarchyWallpaper(id);
      expect({ id, path }).toEqual({ id, path: `/omarchy/${id.replace('omarchy-', '')}.jpg` });
      const file = Bun.file(new URL(`../../public${path}`, import.meta.url));
      expect({ id, exists: await file.exists(), size: (await file.exists()) ? file.size : 0 }).toMatchObject({ id, exists: true });
      // a placeholder would pass `exists`; the real downscaled wallpapers run
      // 13 KB (catppuccin-latte's colour fade) to 188 KB (gruvbox's painting)
      expect({ id, big: file.size > 8_000 }).toEqual({ id, big: true });
    }
  });
});

// Small type is rem, never px.
//
// The appearance panel's text size multiplies the *root* font size
// (`lib/themes.ts` → `applyFontScale`), which is the one mechanism that reaches
// every size in the app — the vendored smoothui files included, which is why the
// mechanism is `<html>`'s font size and not a per-component token. A
// `text-[10px]` opts out of it: the badges, pills, counts, the run's model and
// its token split stay 10 px at 160 %, which is exactly the small text a person
// raised the size in order to read.
//
// So the micro tiers are rem (`text-[0.625rem]` is 10 px at 100 %) and this fails
// if a px size under 14 px comes back. Measured before the change: 187 px sizes
// across 30 files, none of which followed the preference.
//
// The wordmark's row is the one px size left, and it is deliberate rather than an
// oversight: 15 px there is not a text tier, it is the size the logo's light was
// measured against (`index.css` → `.wordmark-shine`, a `clip-path` in px, with the
// reversed word landing on the real one). Scaling the word without the slab would
// put the light on the wrong letters, so the logo is a picture whose typography is
// pinned.
//
// The second half of the file pins the rest of that contract: a micro rem literal
// has to be a whole number of px at the default root size, or the "10 px tier" has
// quietly become 9.92 px everywhere it is used.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(import.meta.dir, '..');
/** Verbatim smoothui copies: not restyled, and not this file's to police. */
const VENDORED = join(SRC, 'components', 'ui');
/** Below the body tier (`text-sm` = 14 px): badges, pills, counts, metadata. */
const SMALL_PX_LIMIT = 14;

interface Hit {
  file: string;
  line: number;
  match: string;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (path === VENDORED) continue;
      sourceFiles(path, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      // A test does not render, and this file quotes the ban it enforces.
      out.push(path);
    }
  }
  return out;
}

function scan(pattern: RegExp): Hit[] {
  const hits: Hit[] = [];
  for (const path of sourceFiles(SRC)) {
    const lines = readFileSync(path, 'utf8').split('\n');
    lines.forEach((text, i) => {
      for (const match of text.matchAll(pattern)) {
        hits.push({ file: relative(SRC, path), line: i + 1, match: match[0] });
      }
    });
  }
  return hits;
}

describe('type scale', () => {
  test('no small text is pinned to px, so the appearance panel reaches it', () => {
    const offenders = scan(/\b(?:text|leading|tracking)-\[[0-9.]+px\]/g).filter((hit) => {
      const size = Number(hit.match.replace(/^.*\[/, '').replace('px]', ''));
      return size < SMALL_PX_LIMIT;
    });
    const report = offenders.map((h) => `${h.file}:${h.line} ${h.match}`).join('\n');
    expect(report).toBe('');
  });

  test('every micro rem size is a whole px at the root size', () => {
    // 16 px is the root size `applyFontScale` multiplies (`FONT_SCALE_STEPS`'s 1
    // removes the inline style and lands back on the browser's default).
    const broken: string[] = [];
    for (const hit of scan(/\btext-\[([0-9.]+)rem\]/g)) {
      const rem = Number(hit.match.replace(/^.*\[/, '').replace('rem]', ''));
      if (rem >= 0.875) continue; // the body tiers (text-sm and up) are Tailwind's
      const px = rem * 16;
      if (Math.abs(px - Math.round(px)) > 0.001) broken.push(`${hit.file}:${hit.line} ${hit.match} = ${px}px`);
    }
    expect(broken.join('\n')).toBe('');
  });

  test('the tiers this app actually uses are rem and scale with the root', () => {
    // A representative of each small tier: pills/badges (10 px), the 11 px label,
    // markdown prose (13 px). One hit per size is enough — the scan above proves
    // there are no others — and this is what fails if a refactor rewrites them
    // back to "px because it looked the same".
    const sizes = new Set(scan(/\btext-\[[0-9.]+rem\]/g).map((hit) => hit.match));
    expect(sizes.has('text-[0.625rem]')).toBe(true); // 10 px — pills, counts, usage
    expect(sizes.has('text-[0.6875rem]')).toBe(true); // 11 px — labels
    expect(sizes.has('text-[0.8125rem]')).toBe(true); // 13 px — rendered markdown
  });
});

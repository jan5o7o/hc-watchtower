// The mark is the tab favicon, and the header's beacon leans on its windows.
//
// Two claims, neither of which a typecheck or a screenshot of *some* build would
// catch:
//
// 1. The inlined `d` is the same glyph as `public/watchtower.svg`. It drifted
//    once — the inlined copy was missing the right window pane and the railing's
//    last slot, and because every subpath below them is a *relative* move the
//    whole lattice shifted left with them. The mark was a mangled tower that
//    still compiled, still rendered, and still looked like "a mark" at 16 px.
// 2. The lantern's window panes are *holes* in the fill. `index.css` paints the
//    beacon's glow behind the mark, so the panes are the only part of the tower
//    it shows through — that is what makes the light come out of the window
//    rather than sit on the roof. Swap in a solid tower and the glow silently
//    becomes backlighting again.
//
// So this file rasterises the tiny subset of path commands the asset uses
// (`M m L l H h V v Z`, no curves) and asks the nonzero winding rule about five
// points. Measured, not assumed — the same reason `themes.test.ts` exists.
import { describe, expect, test } from 'bun:test';

type Point = [number, number];

const assetUrl = new URL('../../public/watchtower.svg', import.meta.url);
const componentUrl = new URL('./WatchtowerMark.tsx', import.meta.url);

async function pathIn(url: URL): Promise<string> {
  const text = await Bun.file(url).text();
  const match = /d="([^"]+)"/.exec(text);
  if (!match) throw new Error(`no path data in ${url.pathname}`);
  return match[1];
}

/** The asset's subpaths, as closed or open polylines in viewBox units. */
function subpaths(d: string): Point[][] {
  const subs: Point[][] = [];
  let cur: Point[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cmd: string | null = null;
  const tokens = d.match(/[MmLlHhVvZz]|-?\d*\.?\d+/g) ?? [];
  let i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    const token = tokens[i];
    if (/[MmLlHhVvZz]/.test(token)) {
      cmd = token;
      i++;
    }
    if (cmd === 'M' || cmd === 'm') {
      let nx = num();
      let ny = num();
      if (cmd === 'm') {
        nx += x;
        ny += y;
      }
      cur = [[nx, ny]];
      subs.push(cur);
      x = nx;
      y = ny;
      sx = nx;
      sy = ny;
      cmd = cmd === 'M' ? 'L' : 'l';
    } else if (cmd === 'L' || cmd === 'l') {
      let nx = num();
      let ny = num();
      if (cmd === 'l') {
        nx += x;
        ny += y;
      }
      cur.push([nx, ny]);
      x = nx;
      y = ny;
    } else if (cmd === 'H' || cmd === 'h') {
      let nx = num();
      if (cmd === 'h') nx += x;
      cur.push([nx, y]);
      x = nx;
    } else if (cmd === 'V' || cmd === 'v') {
      let ny = num();
      if (cmd === 'v') ny += y;
      cur.push([x, ny]);
      y = ny;
    } else if (cmd === 'Z' || cmd === 'z') {
      cur.push([sx, sy]);
      x = sx;
      y = sy;
      cmd = null;
    } else {
      i++;
    }
  }
  return subs;
}

/** Nonzero winding: is the point inside the glyph's fill? */
function filled(subs: Point[][], [px, py]: Point): boolean {
  let winding = 0;
  for (const poly of subs) {
    for (let k = 0; k < poly.length - 1; k++) {
      const [x1, y1] = poly[k];
      const [x2, y2] = poly[k + 1];
      const side = (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1);
      if (y1 <= py) {
        if (y2 > py && side < 0) winding++;
      } else if (y2 <= py && side > 0) {
        winding--;
      }
    }
  }
  return winding !== 0;
}

describe('the watchtower mark', () => {
  test('is the same glyph as the favicon', async () => {
    const [mark, favicon] = await Promise.all([pathIn(componentUrl), pathIn(assetUrl)]);
    expect(mark).toBe(favicon);
  });

  test('the lantern has two window panes cut out of a solid wall', async () => {
    const subs = subpaths(await pathIn(componentUrl));
    // Pane centres, the wall between them, then the railing (a slot and a bar).
    // Coordinates are the glyph's own: the panes are `x` 208–240 / 272–304,
    // `y` 96–144, and the railing slots sit between 169 and 183.
    expect({
      leftPane: filled(subs, [224, 120]),
      wallBetween: filled(subs, [256, 120]),
      rightPane: filled(subs, [288, 120]),
      railingSlot: filled(subs, [176, 176]),
      railingBar: filled(subs, [192, 176]),
    }).toEqual({
      leftPane: false,
      wallBetween: true,
      rightPane: false,
      railingSlot: false,
      railingBar: true,
    });
  });
});

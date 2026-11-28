// Verify a UI change in a real browser, on this device.
//
// `tsc` and a successful build prove nothing about layout, and screenshots time
// out here (`Page.captureScreenshot`), so the check is geometry and DOM state
// through CDP. It needs no packages.
//
//   node tools/cdp-probe.mjs <url> <expr-file> [width] [height] [waitMs] [user:pass] [failUrlSubstring] [holdUrlSubstring]
//
// `<expr-file>` holds one JS expression, evaluated in the page with
// `returnByValue`; it may be an async IIFE. Example, the shape that found the
// collapsed detail column:
//
//   (() => {
//     const r = (el) => el ? { x: el.getBoundingClientRect().x,
//                              w: el.getBoundingClientRect().width } : null;
//     return { viewport: innerWidth, panel: r(document.querySelector('[aria-label="session files"]')) };
//   })()
//
// Two things about this environment:
//   * The engine is the device's Android WebView (`the device WebView`), reached
//     by running `chromium-browser --headless=new --remote-debugging-port=9334`
//     — the Termux package is a launcher for it, not a desktop Chromium.
//   * **It refuses cleartext HTTP** (`ERR_CLEARTEXT_NOT_PERMITTED`), so the dev
//     gateway on 127.0.0.1:5270 cannot be probed this way. Verify against prod
//     (https://watchtower.example.com) instead: static files are read from disk per
//     request, so shipping `dist` alone is enough and needs no restart.
//
// The Authorization header is set at the network layer, never in the URL: a
// page whose URL carries credentials cannot call `fetch` (Chrome rejects the
// Request), which reads like an app bug. Pass the prod password as `user:pass`.
//
// `failUrlSubstring` makes error paths testable without breaking a machine: the
// request is intercepted and answered 500. Used to prove the file drawer still
// offers its tab, its error and its refresh when the tree read fails. `FAIL_DELAY_MS`
// (default 0) holds that failure first, so the *pending* state a refusal replaces
// is measurable — the one window an optimistic write lives in.
//
// `holdUrlSubstring` does the same for *loading* states, which are otherwise
// unmeasurable: a local read answers in milliseconds, so a skeleton is gone
// before any probe can look at it. The matching request is held for `HOLD_MS`
// (default 20 s) — long past the evaluation — and then continued, so the page
// still loads after the check. Kept apart from `failUrlSubstring` because a
// held read is pending, not broken, and those are different screens.
//
// `CDP_PORT` (default 9334) picks the debugging port, so the browser under test
// can live on another machine reached by an ssh tunnel — a dev box that already
// has a headless browser on 9334 is not a reason to stop probing (and never a
// reason to drive someone else's tab).
//
// ---------------------------------------------------------------------------
// Hover and pointer: the `probe: hover=` directive.
//
// Tailwind v4 writes every `hover:` utility inside `@media (hover: hover)`, and a
// headless Chromium has no pointer device, so it answers `(hover: none)` and
// `(pointer: none)` and every hover utility is inert — including
// `hover:border-success/70` on a running card. Nothing reachable over CDP changes
// that: `Emulation.setEmulatedMedia` with `hover`/`pointer` features (with and
// without a `media` type), `Emulation.setTouchEmulationEnabled` and
// `CSS.forcePseudoState` were each measured on this box, and none of them moved
// `matchMedia('(hover: hover)')`. The pseudo-class was applied all the same —
// `el.matches(':hover')` went true while the border colour did not change, which
// is exactly the silent "the hover rule does nothing" a probe must not report as
// "the hover rule is wrong". The pointer/hover *types* are Blink settings, fixed
// when the renderer is created, so the only working lever is the command line:
//
//   --blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4
//
// So an expression file may declare, in a comment line anywhere in it,
//
//   // probe: hover=<css selector>                  where the mouse must rest
//   // probe: hover=<point> => <measure>             …and whose paint is compared
//   // probe: focus=<css selector>                   real focus, before the samples
//   // probe: setup=<js expression>                  things to open first, awaited
//   // probe: settle=<ms>                            how long to let `setup` land
//
// and this probe then guarantees a pointer before it measures. If the attached
// browser already reports `(hover: hover)` and `(pointer: fine)` it is used as it
// is. Otherwise the probe starts **its own** headless Chromium with the settings
// above (a free port, a throwaway profile under `$TMPDIR`, killed when the run
// ends) and works there — the attached browser is not navigated, resized or
// reconfigured, so a dev's own tab is never part of the measurement. The binary
// is `CHROME_BIN` if set, else Playwright's cached Chromium, else `chromium` /
// `chromium-browser` / `google-chrome` on PATH; each candidate is tried in turn.
// `CDP_NO_SPAWN=1` forbids the second browser and says what the attached one is
// missing instead.
//
// The moving is the probe's job, so the expression only reports what it sees:
// the element is scrolled into view, the real mouse (`Input.dispatchMouseEvent`)
// is parked in the viewport corner furthest from it and the *resting* computed
// styles are recorded, then the mouse is moved onto its centre and the hovered
// ones are recorded. Both reach the expression as `window.__cdpProbe.hover`, and
// the printed object gains `hoverSupported` plus `hover` — `selector`, `rect`,
// the `hit` test (`document.elementFromPoint` at the centre, and whether that is
// the element or inside it), `resting`, `hovered` and `changed`, the property
// names that differ. Keys the expression returns itself always win, so an
// expression can still override any of them.
//
// The three extra directives exist because a hover is not always one element:
//
//  * `hover=<point> => <measure>` points the mouse at one element and compares the
//    computed styles of another, which is the only way to see a `group-hover:`
//    rule — the class is on the child, the pointer is on the group.
//  * `focus=` focuses an element with `focus({ focusVisible: true })` *before* the
//    resting sample, so the pair is (focused, away) and (focused, hovered) and a
//    `hover:` rule that only holds while focused cannot be read as a plain hover.
//    (Plain `element.focus()` does not match `:focus-visible` on a button, so the
//    ring would never paint.)
//  * `setup=` evaluates one awaited expression before any pointer work — how a
//    check opens the surface it measures with the page's own handler (a tab, a
//    disclosure) instead of inventing a URL for it. `settle=` waits out the mount.
//
// `hover=` is repeatable: one measurement per line, each in `hovers` and the first
// also in `hover`, so a one-target expression reads exactly as it did. Every block
// also carries `wasVisible` (was the point in the viewport before), `scrolled`
// (which scrollable ancestors moved, and by how much — a hover inside a scrolled
// lane is a different claim from a hover on something already on screen),
// `restingActive`/`restingFocusVisible` and the same pair for the hovered sample.
//
// Read `resting`/`hovered` as computed style, not class names: `hover:border-*` is
// a paint, and a rule that never matched looks exactly like a rule that matched
// and lost. If a browser really has no pointer of any kind, `hoverSupported` comes
// back false and the probe says so on stderr instead of reporting a hover rule as
// broken; `CDP_DEBUG=1` prints a stack for a failure instead of one `#` line.
import { readFileSync, readdirSync, mkdtempSync, rmSync, accessSync, constants as fsConstants } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';

const ATTACHED = `http://127.0.0.1:${process.env.CDP_PORT || '9334'}`;

const [, , url, exprFile, widthArg, heightArg, waitArg, authArg, failArg, holdArg] = process.argv;
if (!url || !exprFile) {
  console.error(
    'usage: node tools/cdp-probe.mjs <url> <expr-file> [width] [height] [waitMs] [user:pass] [failUrlSubstring] [holdUrlSubstring]',
  );
  process.exit(2);
}
const width = Number(widthArg ?? 1280);
const height = Number(heightArg ?? 900);
const waitMs = Number(waitArg ?? 9000);
const holdMs = Number(process.env.HOLD_MS ?? 20_000);
const failDelayMs = Number(process.env.FAIL_DELAY_MS ?? 0);
const expression = readFileSync(exprFile, 'utf8');
const mobile = width < 700;

// ---- expression directives -------------------------------------------------
// `// probe: key=value` in the expression file. Four keys exist:
//
//   hover=<point>[ => <measure>]   where the real mouse must rest, and — if it
//                                  differs — the element whose computed styles
//                                  are compared. The second half is what makes a
//                                  `group-hover:` rule measurable: the pointer
//                                  goes on the group, the paint is read on the
//                                  child the group rule recolours. Repeatable, one
//                                  measurement per line (see the hover section).
//   focus=<selector>               put real focus on an element before the
//                                  resting sample, so focus+hover is one pair of
//                                  readings rather than two page loads
//                                  (`focus({focusVisible:true})`, which is what
//                                  makes `focus-visible:` match without a key).
//   setup=<js expression>          run once, before any pointer work, awaited —
//                                  how a check opens the surface it measures (a
//                                  tab, a disclosure) without inventing a URL.
//   settle=<ms>                    how long to wait after `setup` before measuring
//                                  (default 300, for a mount + its transition).
const DIRECTIVE = /^\s*\/\/\s*probe:\s*([a-z-]+)\s*=\s*(.+?)\s*$/i;
const directives = new Map();
const hoverSpecs = [];
for (const line of expression.split('\n')) {
  const m = DIRECTIVE.exec(line);
  if (!m) continue;
  const key = m[1].toLowerCase();
  // Repeatable, in file order: a check may measure a still lane and a scrolled one.
  if (key === 'hover') hoverSpecs.push(m[2]);
  else if (!directives.has(key)) directives.set(key, m[2]);
}
const hoverTargets = hoverSpecs.map((spec) => {
  const [point, measure] = spec.split('=>').map((part) => part.trim());
  return { point, measure: measure || point };
});
const wantHover = hoverTargets.length > 0;
const focusSelector = directives.get('focus') || null;
const setupExpression = directives.get('setup') || null;
const settleMs = Number(directives.get('settle') ?? 300);

// ---- a CDP session over one browser's first page target --------------------
const session = async (base) => {
  const targets = async () => (await fetch(`${base}/json/list`)).json();

  let list = (await targets()).filter((t) => t.type === 'page');
  if (list.length === 0) {
    await fetch(`${base}/json/new?url=about:blank`, { method: 'PUT' });
    list = (await targets()).filter((t) => t.type === 'page');
  }
  if (list.length === 0) throw new Error(`no page target on ${base} — is the browser running?`);

  const ws = new WebSocket(list[0].webSocketDebuggerUrl);
  const pending = new Map();
  let nextId = 1;

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params;
      // Held first: a request can match both, and "still loading" is the state
      // worth showing when a check asks for both.
      if (holdArg && request.url.includes(holdArg)) {
        setTimeout(() => {
          ws.send(JSON.stringify({ id: nextId++, method: 'Fetch.continueRequest', params: { requestId } }));
        }, holdMs);
        return;
      }
      const fail = failArg && request.url.includes(failArg);
      const answer = () =>
        ws.send(
          JSON.stringify({
            id: nextId++,
            method: fail ? 'Fetch.fulfillRequest' : 'Fetch.continueRequest',
            params: fail
              ? {
                  requestId,
                  responseCode: 500,
                  responseHeaders: [{ name: 'content-type', value: 'application/json' }],
                  body: Buffer.from(JSON.stringify({ error: 'simulated failure' })).toString('base64'),
                }
              : { requestId },
          }),
        );
      // A failure that lands in the same frame as the tap cannot show what the page
      // was doing in between — an optimistic paint followed by a revert is exactly
      // that window, so a failure may be held for `FAIL_DELAY_MS` first.
      if (fail && failDelayMs > 0) setTimeout(answer, failDelayMs);
      else answer();
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  return { base, ws, send };
};

// ---- a pointer-capable browser, when the attached one has no pointer --------
// The two media queries a `hover:` utility depends on. Read only; no enabling and
// no navigation, so this is safe on a browser someone else is using.
const readPointer = async (send) => {
  const r = await send('Runtime.evaluate', {
    expression: `({
      hover: matchMedia('(hover: hover)').matches,
      pointer: matchMedia('(pointer: fine)').matches,
      anyHover: matchMedia('(any-hover: hover)').matches,
      anyPointer: matchMedia('(any-pointer: fine)').matches,
      ua: navigator.userAgent,
    })`,
    returnByValue: true,
  });
  return r.result.value;
};

// Blink's HoverType::kHover = 2, PointerType::kFine = 4; the `available*` pair is
// what makes the queries answer, the `primary*` pair is what a real pointer would
// have set. Fixed at renderer creation, hence a fresh browser rather than CDP.
const POINTER_SETTINGS =
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4';

const canExec = (path) => {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
};
const onPath = (name) =>
  (process.env.PATH || '')
    .split(':')
    .filter(Boolean)
    .map((dir) => join(dir, name))
    .find(canExec);
const playwrightChrome = () => {
  const root = join(homedir(), '.cache', 'ms-playwright');
  try {
    return readdirSync(root)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse()
      .map((d) => join(root, d, 'chrome-linux64', 'chrome'))
      .find(canExec);
  } catch {
    return undefined;
  }
};
const chromeCandidates = () => {
  if (process.env.CHROME_BIN) return [process.env.CHROME_BIN];
  return [
    playwrightChrome(),
    onPath('chromium'),
    onPath('chromium-browser'),
    onPath('google-chrome'),
    onPath('google-chrome-stable'),
  ].filter((bin, i, all) => bin && all.indexOf(bin) === i);
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

const waitForDevtools = async (base, timeoutMs = 15_000) => {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const r = await fetch(`${base}/json/version`);
      if (r.ok) return true;
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
};

const stopChrome = async (owned) => {
  try {
    owned.child.kill('SIGTERM');
  } catch {
    /* already gone */
  }
  await new Promise((r) => setTimeout(r, 300));
  try {
    owned.child.kill('SIGKILL');
  } catch {
    /* already gone */
  }
  try {
    rmSync(owned.profile, { recursive: true, force: true });
  } catch {
    /* the profile is in $TMPDIR; leaving it is not worth failing a check */
  }
};

const startPointerChrome = async () => {
  const candidates = chromeCandidates();
  if (candidates.length === 0) {
    throw new Error(
      'no Chromium binary found to provide a pointer — set CHROME_BIN, or start the ' +
        `browser you want probed with ${POINTER_SETTINGS}`,
    );
  }
  const tried = [];
  for (const bin of candidates) {
    const port = await freePort();
    const profile = mkdtempSync(join(tmpdir(), 'cdp-probe-hover-'));
    const child = spawn(
      bin,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
        '--noerrdialogs',
        '--no-first-run',
        '--ozone-platform=headless',
        '--use-angle=swiftshader-webgl',
        POINTER_SETTINGS,
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    let exitNote = null;
    child.once('exit', (code, signal) => {
      exitNote = `exit ${code ?? signal}`;
    });
    const base = `http://127.0.0.1:${port}`;
    if (await waitForDevtools(base)) {
      return { base, child, profile, bin };
    }
    tried.push(`${bin} (${exitNote ?? 'no devtools endpoint'})`);
    await stopChrome({ child, profile });
  }
  throw new Error(
    `could not start a pointer-capable Chromium with ${POINTER_SETTINGS}: ${tried.join('; ')} — ` +
      'set CHROME_BIN to a working binary, or start the browser under test with that flag',
  );
};

let owned = null;
const cleanup = async () => {
  if (!owned) return;
  const mine = owned;
  owned = null;
  await stopChrome(mine);
};

// ---- what the probe measures after the mouse moves -------------------------
// The properties a hover rule in this app actually changes (an edge, a fill, a
// lifted shadow, an underlined affordance). Compared, not asserted: the caller
// reads `changed`.
const HOVER_STYLE_PROPS = [
  'borderTopColor',
  'borderRightColor',
  'borderBottomColor',
  'borderLeftColor',
  'backgroundColor',
  'color',
  'opacity',
  'boxShadow',
  'outlineColor',
  'transform',
  'textDecorationLine',
];

const styleExpr = (selector) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return { found: false };
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const styles = {};
  for (const p of ${JSON.stringify(HOVER_STYLE_PROPS)}) styles[p] = cs[p];
  return {
    found: true,
    hovered: el.matches(':hover'),
    // Focus, recorded with the styles it produces: a focus: + hover: pair has
    // to be shown to be *both*, not one read as the other.
    active: document.activeElement === el,
    focusVisible: el.matches(':focus-visible'),
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    styles,
  };
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Scroll the point into view and report the scroll that took — a hover inside a
// scrolled surface is the case a stale rect gets wrong, so whether a surface
// moved, and how far, is part of the measurement rather than an assumption. Every
// scrollable ancestor is reported, not just the nearest: a card deep in a lane
// scrolls the strip sideways *and* the page vertically, and a check that named
// only the first would say `movedY: 0` about a scroll that happened.
const prepExpr = (selector) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return { found: false };
  const scrollers = [];
  for (let p = el.parentElement; p && scrollers.length < 4; p = p.parentElement) {
    const cs = getComputedStyle(p);
    const x = (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && p.scrollWidth > p.clientWidth + 1;
    const y = (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && p.scrollHeight > p.clientHeight + 1;
    if (x || y) scrollers.push({ el: p, overflowX: x, overflowY: y });
  }
  const read = () => scrollers.map((s) => ({ left: s.el.scrollLeft, top: s.el.scrollTop }));
  const before = read();
  const r0 = el.getBoundingClientRect();
  const wasVisible = r0.top >= 0 && r0.left >= 0 && r0.bottom <= innerHeight && r0.right <= innerWidth;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const after = read();
  return {
    found: true, x: r.x, y: r.y, w: r.width, h: r.height, wasVisible,
    scrollers: scrollers.map((s, i) => ({
      className: String(s.el.className || '').slice(0, 120),
      overflowX: s.overflowX,
      overflowY: s.overflowY,
      before: before[i],
      after: after[i],
      movedX: Math.round(after[i].left - before[i].left),
      movedY: Math.round(after[i].top - before[i].top),
    })),
  };
})()`;

const runHover = async (send, target) => {
  const { point, measure } = target;
  const media = await readPointer(send);
  const supported = Boolean(media.hover && media.pointer);

  const prep = await send('Runtime.evaluate', {
    expression: prepExpr(point),
    returnByValue: true,
  });
  if (!prep.result.value || !prep.result.value.found) {
    throw new Error(`hover: no element matched ${JSON.stringify(point)}`);
  }
  const rect = prep.result.value;
  const cx = Math.round(rect.x + rect.w / 2);
  const cy = Math.round(rect.y + rect.h / 2);

  // Focus before the resting sample, so the pair is (focused, focused + hovered)
  // rather than (blurred, hovered) — a check for a `hover:` rule that only holds
  // while an element is focused cannot be told apart from a plain hover otherwise.
  let focus = null;
  if (focusSelector) {
    const applied = await send('Runtime.evaluate', {
      expression: `(() => {
        const el = document.querySelector(${JSON.stringify(focusSelector)});
        if (!el) return { found: false };
        el.focus({ focusVisible: true });
        return { found: true };
      })()`,
      returnByValue: true,
    });
    if (!applied.result.value?.found) throw new Error(`focus: no element matched ${JSON.stringify(focusSelector)}`);
    // The state itself is read from the resting sample below, not here: whether
    // `:focus-visible` has landed is a rendering question, and a reading taken in
    // the turn that called focus() answers false on an element that is about to
    // wear its ring. `resting.focusVisible` is the answer, measured with the same
    // style read as everything else.
    focus = { selector: focusSelector };
  }

  // The park point must not be the element: a resting measurement taken with the
  // pointer still on the card is the hovered one, and the check would pass on a
  // rule that never applied. Furthest viewport corner, so the shortest possible
  // visit to whatever else lives at that corner.
  const corners = [
    { x: 2, y: 2 },
    { x: width - 3, y: 2 },
    { x: 2, y: height - 3 },
    { x: width - 3, y: height - 3 },
  ];
  const park = corners.reduce((best, c) =>
    Math.hypot(c.x - cx, c.y - cy) > Math.hypot(best.x - cx, best.y - cy) ? c : best,
  );
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: park.x, y: park.y, button: 'none', pointerType: 'mouse' });
  await sleep(120);
  const resting = (await send('Runtime.evaluate', { expression: styleExpr(measure), returnByValue: true })).result.value;

  const hit = (
    await send('Runtime.evaluate', {
      expression: `(() => {
        const el = document.querySelector(${JSON.stringify(point)});
        const at = document.elementFromPoint(${cx}, ${cy});
        return {
          inViewport: ${cx} >= 0 && ${cy} >= 0 && ${cx} < innerWidth && ${cy} < innerHeight,
          onElement: Boolean(at && (at === el || el.contains(at))),
          at: at ? { tag: at.tagName, cls: String(at.className || '').slice(0, 120) } : null,
        };
      })()`,
      returnByValue: true,
    })
  ).result.value;

  // A real mouse move, twice: Blink updates the hover chain on the move, and a
  // second one at the same point is what a hand resting on a card produces.
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none', pointerType: 'mouse' });
  await sleep(60);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none', pointerType: 'mouse' });
  await sleep(180);
  const hovered = (await send('Runtime.evaluate', { expression: styleExpr(measure), returnByValue: true })).result.value;
  if (!resting.found || !hovered.found) {
    throw new Error(`hover: ${JSON.stringify(measure)} left the DOM while the pointer was moving`);
  }

  const changed = HOVER_STYLE_PROPS.filter((p) => resting.styles[p] !== hovered.styles[p]);
  const block = {
    selector: point,
    // Only when it differs: a check that reads `measure` on its own element is
    // the common case and should not grow two more keys in every printout.
    ...(measure === point ? {} : { measure }),
    supported,
    media: { hover: media.hover, pointer: media.pointer, anyHover: media.anyHover, anyPointer: media.anyPointer },
    centre: { x: cx, y: cy },
    park,
    hit,
    // The scroll that put the point under the mouse: a nonzero `movedX`/`movedY`
    // is a hover inside a scrolled surface, which is the case a stale rect gets
    // wrong. `wasVisible` is whether the point was fully in the viewport first.
    wasVisible: rect.wasVisible,
    scrolled: (rect.scrollers ?? []).filter((s) => s.movedX !== 0 || s.movedY !== 0),
    scrollers: rect.scrollers ?? [],
    ...(focus ? { focus } : {}),
    resting: resting.styles,
    hovered: hovered.styles,
    // Names only, so an expression can ask "did the edge change" without diffing.
    changed,
    restingHovered: resting.hovered,
    hoveredHovered: hovered.hovered,
    restingActive: resting.active,
    hoveredActive: hovered.active,
    restingFocusVisible: resting.focusVisible,
    hoveredFocusVisible: hovered.focusVisible,
    attached: Boolean(owned) ? `own browser (${owned.bin})` : 'the attached browser',
  };
  const named = measure === point ? point : `${point} => ${measure}`;
  if (!supported) {
    console.error(
      `# hover: this browser reports (hover: none)/(pointer: none) — every hover: utility is ` +
        `inert here; start it with ${POINTER_SETTINGS}, or unset CDP_NO_SPAWN`,
    );
  } else if (changed.length === 0) {
    console.error(`# hover: ${named} painted identically with the pointer on it — nothing changed`);
  }
  if (focus && !resting.focusVisible) {
    console.error(`# focus: ${focusSelector} took focus but not :focus-visible — a focus: utility is inert here`);
  }
  return block;
};

// ---- run -------------------------------------------------------------------
let active = null;
try {
  active = await session(ATTACHED);
  if (wantHover) {
    const media = await readPointer(active.send);
    if (!(media.hover && media.pointer)) {
      if (process.env.CDP_NO_SPAWN === '1') {
        throw new Error(
          `${ATTACHED} has no pointer: (hover: ${media.hover ? 'hover' : 'none'}), ` +
            `(pointer: ${media.pointer ? 'fine' : 'none'}), and CDP_NO_SPAWN=1 forbids starting ` +
            `one. Start that browser with ${POINTER_SETTINGS}.`,
        );
      }
      console.error(
        `# hover: ${ATTACHED} reports (hover: ${media.hover ? 'hover' : 'none'}), ` +
          `(pointer: ${media.pointer ? 'fine' : 'none'}) — starting a pointer-capable headless Chrome`,
      );
      // Leave the attached browser exactly as it was: this one has no pointer, so
      // the measurement moves to a browser that does.
      active.ws.close();
      owned = await startPointerChrome();
      console.error(`# hover: own browser on ${owned.base} (${owned.bin})`);
      active = await session(owned.base);
    }
  }

  await active.send('Page.enable');
  await active.send('Runtime.enable');
  await active.send('Network.enable');
  if (failArg || holdArg) await active.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  if (authArg) {
    await active.send('Network.setExtraHTTPHeaders', {
      headers: { Authorization: `Basic ${Buffer.from(authArg).toString('base64')}` },
    });
  }
  await active.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
  });
  await active.send('Page.navigate', { url });
  // The fleet read is a few hundred ms; the model catalogue can take ~11 s cold.
  await sleep(waitMs);

  // `setup` is how a check opens the surface it measures — a tab, a disclosure —
  // with the page's own handler rather than a synthesised URL. It runs before any
  // pointer work, and its answer is handed to the expression so a check can say
  // whether the surface actually opened.
  let setup = null;
  if (setupExpression) {
    const ran = await active.send('Runtime.evaluate', {
      expression: setupExpression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (ran.exceptionDetails) {
      throw new Error(`setup threw: ${ran.exceptionDetails.exception?.description ?? ran.exceptionDetails.text}`);
    }
    setup = { expression: setupExpression, value: ran.result.value ?? null };
    await sleep(settleMs);
  }

  const hovers = [];
  for (const target of hoverTargets) hovers.push(await runHover(active.send, target));
  if (hovers.length > 0 || setup) {
    // Handed to the expression rather than only printed, so a check can compare
    // the resting colour with the one under the pointer without knowing how the
    // pointer got there (or that a browser had to be started for it). `hover` is
    // the first target, so a one-target expression keeps reading the same key.
    await active.send('Runtime.evaluate', {
      expression: `window.__cdpProbe = ${JSON.stringify({ hover: hovers[0], hovers, setup })};`,
      returnByValue: true,
    });
  }

  const result = await active.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) {
    console.error('EVAL THREW:', JSON.stringify(result.exceptionDetails, null, 2));
    process.exitCode = 1;
  } else {
    const value = result.result.value;
    let printed = value;
    if (hovers.length > 0) {
      // Every target has to be on a pointer-capable browser, or one of the
      // measurements below is a lie about a rule that simply never applied.
      const added = { hoverSupported: hovers.every((block) => block.supported), hover: hovers[0] };
      if (hovers.length > 1) added.hovers = hovers;
      printed = value && typeof value === 'object' && !Array.isArray(value) ? { ...added, ...value } : { ...added, result: value };
    }
    console.log(JSON.stringify(printed, null, 2));
  }
} catch (error) {
  // One line, not a stack: these are checks that could not run (no page target,
  // no pointer, a selector that matched nothing), not crashes in the probe.
  if (process.env.CDP_DEBUG === '1') console.error(error);
  else console.error(`# ${error.message}`);
  process.exitCode = 1;
} finally {
  if (active) active.ws.close();
  await cleanup();
}

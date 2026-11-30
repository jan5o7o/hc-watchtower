// The site's theme picker — the app's, in miniature.
//
// It reads the list the generator wrote (`themes.json`) and applies a scheme by
// putting `data-theme` on <html>, because `themes.css` carries one block per
// scheme with the app's own token names. Nothing here knows a palette value; that
// is the point, and it is what keeps this page from drifting away from the app.
//
// Two behaviours are copied deliberately, both from `lib/themes.ts`:
//
//   * the saved choice is `{ id, mode, vars }` under `watchtower-theme-vars`, the
//     same key and the same shape the app writes — so a scheme picked here is the
//     one the app would have picked, and a stale payload is ignored rather than
//     half-applied;
//   * the Omarchy shelf is **hidden**, and revealed by tapping the word “theme”
//     three times. Twenty-three palettes is a shelf, not a menu.
const STORAGE_KEY = 'watchtower-theme-vars';

const root = document.documentElement;
const button = document.getElementById('theme-btn');
const label = document.getElementById('theme-label');
const picker = document.getElementById('picker');
const curatedEl = document.getElementById('picker-modes');
const darkCol = document.getElementById('picker-dark');
const lightCol = document.getElementById('picker-light');
const omDarkCol = document.getElementById('omarchy-dark');
const omLightCol = document.getElementById('omarchy-light');
const panelCurated = document.getElementById('panel-curated');
const panelOmarchy = document.getElementById('panel-omarchy');
const curatedHead = document.getElementById('curated-head');
const curatedHint = document.getElementById('curated-hint');
const shelfHead = document.getElementById('shelf-head');
const shelfHint = document.getElementById('shelf-hint');
const modeEl = document.getElementById('picker-mode');
const footer = document.getElementById('footer-theme');

const themes = await fetch('./themes.json').then((r) => r.json()).catch(() => null);
const curated = themes?.curated ?? [];
const hidden = themes?.hidden ?? [];

/** A palette's chip: its background, with its primary as the corner — so two
 *  near-identical darks are still told apart. The values come from `themes.json`
 *  (the generator reads them off the palette itself); asking the DOM for a
 *  `[data-theme=…]` element found nothing, because a palette is a CSS rule. */
function swatch(theme) {
  if (!theme?.swatch?.bg) return 'transparent';
  return `linear-gradient(135deg, ${theme.swatch.bg} 60%, ${theme.swatch.fg ?? theme.swatch.bg} 60%)`;
}

// The app's own three modes, listed before any scheme (they are the palettes in
// `index.css`, and they stay the default — a scheme is an opt-in skin).
const APPMODES = {
  '': { label: 'watchtower', mode: 'dark' },
  'app:system': { label: 'follow the system', mode: null },
  'app:light': { label: 'watchtower light', mode: 'light' },
};

function apply(id) {
  root.removeAttribute('data-theme');
  root.removeAttribute('data-appmode');
  if (id && !APPMODES[id]) root.setAttribute('data-theme', id);
  if (id === 'app:light') root.setAttribute('data-appmode', 'light');
  if (id === 'app:system') {
    const wantsLight = window.matchMedia('(prefers-color-scheme: light)').matches;
    root.setAttribute('data-appmode', wantsLight ? 'light' : 'dark');
  }

  const scheme = [...curated, ...hidden].find((t) => t.id === id);
  const appmode = APPMODES[id];
  const mode = scheme?.mode ?? appmode?.mode ?? 'dark';
  root.style.setProperty('color-scheme', mode === 'light' ? 'light' : 'dark');
  const name = scheme?.label ?? appmode?.label ?? 'theme';
  label.textContent = scheme ? scheme.label : 'theme';
  button.title = `${name} — click to change`;
  modeEl.textContent = scheme?.mode ?? (id === 'app:light' ? 'light' : id === 'app:system' ? 'auto' : 'default');
  if (footer) footer.textContent = `theme: ${name}`;

  for (const el of picker.querySelectorAll('button.theme')) {
    el.setAttribute('aria-pressed', String(el.dataset.id === (id ?? '')));
  }

  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ id: id ?? null, mode, vars: {} }),
    );
  } catch {
    /* private mode: the choice just will not survive a reload */
  }
}

function row(theme) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'theme';
  el.dataset.id = theme.id;
  el.setAttribute('aria-pressed', 'false');
  el.innerHTML = `<span class="swatch"></span><span>${theme.label}</span>`;
  el.querySelector('.swatch').style.background = swatch(theme);
  el.addEventListener('click', () => {
    apply(theme.id);
    flashLight();
    close();
  });
  return el;
}

// The first entry is the app's own default palette — the page as it ships.
function modeRow(id, label, gradient) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'theme';
  el.dataset.id = id;
  el.setAttribute('aria-pressed', 'false');
  el.innerHTML = `<span class="swatch"></span><span>${label}</span>`;
  el.querySelector('.swatch').style.background = gradient;
  el.addEventListener('click', () => {
    apply(id);
    flashLight();
    close();
  });
  return el;
}
const DARK_CHIP = 'linear-gradient(135deg,#141519 60%,#f0f0f0 60%)';
const LIGHT_CHIP = 'linear-gradient(135deg,#ffffff 60%,#363638 60%)';
curatedEl.append(
  modeRow('', 'watchtower (this app\'s own palette)', DARK_CHIP),
  modeRow('app:system', 'follow the system', `linear-gradient(135deg,#141519 50%,#ffffff 50%)`),
  modeRow('app:light', 'watchtower light', LIGHT_CHIP),
);
// Two columns, by mode — the app's picker rule: a mode that lists fourteen against
// six is a lopsided menu rather than a choice.
for (const theme of curated) {
  (theme.mode === 'light' ? lightCol : darkCol).append(row(theme));
}
// The shelf is two columns too, but not by mode: five light against eighteen dark
// leaves one column half empty. So the dark group splits — the first half fills the
// dark column, the rest goes under the five light ones after a hairline, which is
// what says the rows below it are not light. Balanced on the number of rows rather
// than guessed: 12 rows in each column, the hairline counted as one.
if (omLightCol && omDarkCol) {
  const light = hidden.filter((t) => t.mode === 'light');
  const dark = hidden.filter((t) => t.mode !== 'light');
  const half = Math.ceil((light.length + dark.length + 1) / 2);
  const inDarkColumn = Math.min(dark.length, half);

  for (const theme of light) omLightCol.append(row(theme));
  for (const theme of dark.slice(0, inDarkColumn)) omDarkCol.append(row(theme));

  const rest = dark.slice(inDarkColumn);
  if (rest.length) {
    const rule = document.createElement('div');
    rule.className = 'colrule';
    rule.setAttribute('aria-hidden', 'true');
    omLightCol.append(rule);
    for (const theme of rest) omLightCol.append(row(theme));
  }
}

// The app's beacon, on a page's own trigger: the wordmark's light, replayed each
// time a theme is chosen (`site.css` carries the shape, ported from the app).
//
// A finished CSS animation restarts only when the element is new or the class is
// dropped and re-added — and re-adding it in the same frame is not a change the
// browser sees. Reading `offsetWidth` between the two forces the style flush that
// makes the second `add` a real start. `prefers-reduced-motion` is handled in CSS
// (the light stays off), so there is no branch for it here.
const flashes = [
  [document.querySelector('.brand-shine'), 'brand-shine-run'],
  [document.querySelector('.beam'), 'beam-run'],
];
function flashLight() {
  // The logo's beacon and the hero's are one gesture at two scales, so a new
  // scheme lights both. Each element carries its own run class: they share the
  // keyframes, not the hook. A finished animation restarts only on a remount or a
  // real class change, hence the forced reflow between the two calls.
  for (const [el, cls] of flashes) {
    if (!el) continue;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }
}

// Text size: the app's own scale (`apps/watchtower/src/lib/themes.ts`), 90%–160%
// in 5% steps, written as the root font size. Both pages are rem-based, so one
// property scales the type; 100% removes the inline style rather than writing
// 16px back, which is what the app does too.
const FONT_SCALE_KEY = 'watchtower-font-scale';
const FONT_SCALE_STEPS = [0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.45, 1.5, 1.55, 1.6];

function readFontScale() {
  try {
    const raw = Number(localStorage.getItem(FONT_SCALE_KEY));
    if (Number.isFinite(raw) && raw >= 0.8 && raw <= 1.6) return raw;
  } catch {
    /* storage unavailable: 100% is the right answer */
  }
  return 1;
}

function mountFontScale() {
  const panel = document.getElementById('picker');
  if (!panel) return;
  const row = document.createElement('div');
  row.className = 'fontsize';
  row.innerHTML = `
    <span class="label">text size</span>
    <span class="stepper">
      <button type="button" data-step="-1" aria-label="smaller text">A−</button>
      <output class="value" title="reset to 100%">100%</output>
      <button type="button" data-step="1" aria-label="larger text">A+</button>
    </span>`;
  panel.querySelector('.head')?.after(row);

  const value = row.querySelector('.value');
  const [down, up] = row.querySelectorAll('button');
  const first = FONT_SCALE_STEPS[0];
  const last = FONT_SCALE_STEPS[FONT_SCALE_STEPS.length - 1];
  let scale = readFontScale();

  const apply = (next, save) => {
    scale = next;
    const root = document.documentElement;
    if (Math.abs(scale - 1) < 0.001) root.style.removeProperty('font-size');
    else root.style.fontSize = `${(16 * scale).toFixed(2)}px`;
    value.textContent = `${Math.round(scale * 100)}%`;
    value.setAttribute('aria-live', 'polite');
    down.disabled = scale <= first + 1e-9;
    up.disabled = scale >= last - 1e-9;
    if (!save) return;
    try {
      localStorage.setItem(FONT_SCALE_KEY, String(scale));
    } catch {
      /* storage unavailable: the size still applies for this session */
    }
  };

  const step = (dir) => {
    const at = FONT_SCALE_STEPS.findIndex((s) => Math.abs(s - scale) < 0.001);
    const from = at === -1 ? FONT_SCALE_STEPS.indexOf(1) : at;
    apply(FONT_SCALE_STEPS[Math.min(Math.max(from + dir, 0), FONT_SCALE_STEPS.length - 1)], true);
  };

  down.addEventListener('click', () => step(-1));
  up.addEventListener('click', () => step(1));
  value.addEventListener('click', () => apply(1, true));
  apply(scale, false);
}

mountFontScale();

function open() {
  picker.hidden = false;
  button.setAttribute('aria-expanded', 'true');
  button.title = 'theme — click to hide';
}
function close() {
  picker.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  button.title = 'theme — click to change';
}

// Two sections, one open at a time: the app's own palettes plus the twenty curated
// schemes, and Omarchy's shelf. An accordion, because forty-three rows in a 320 px
// panel is a scroll rather than a choice — and because the shelf should be visible
// to anyone who can click a row, not only to someone who guesses a gesture.
//
// Clicking the open section collapses it; clicking the other opens that one and
// closes this one. Both closed is allowed and is not a state anyone gets stuck in:
// the headers stay.
curatedHint.textContent = String(curated.length);
shelfHint.textContent = String(hidden.length);

function setPanel(which) {
  const curatedOpen = which === 'curated';
  const omarchyOpen = which === 'omarchy';
  panelCurated.hidden = !curatedOpen;
  panelOmarchy.hidden = !omarchyOpen;
  curatedHead.setAttribute('aria-expanded', String(curatedOpen));
  shelfHead.setAttribute('aria-expanded', String(omarchyOpen));
}

function togglePanel(which) {
  const isOpen = (which === 'curated' ? panelCurated : panelOmarchy).hidden === false;
  setPanel(isOpen ? null : which);
}

for (const [head, which] of [[curatedHead, 'curated'], [shelfHead, 'omarchy']]) {
  head?.addEventListener('click', (event) => {
    event.stopPropagation();
    togglePanel(which);
  });
}
setPanel('curated');

// The header's “theme” is the panel's door, and a door opens and closes: clicking
// it while the panel is up puts the panel away. (Before this, it could only open,
// so a reader who did not guess that clicking the page closed it had no way out.)
button.addEventListener('click', () => {
  if (picker.hidden) open();
  else close();
});

document.addEventListener('click', (event) => {
  if (picker.hidden) return;
  if (picker.contains(event.target) || button.contains(event.target)) return;
  close();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') close();
});

// A saved scheme is replayed before the first paint would be ideal; on a static
// page it is replayed here, which is one frame of the default palette at worst.
try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
  if (saved && (typeof saved.id === 'string' || saved.id === null)) apply(saved.id ?? '');
} catch {
  /* nothing saved, or a payload from a different build */
}

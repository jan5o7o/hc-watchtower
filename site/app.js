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
// The shelf is two columns too, split by mode the same way — twenty-three rows in
// one column is a scrollbar, twelve and eleven is a list you can read.
for (const theme of hidden) {
  (theme.mode === 'light' ? omLightCol : omDarkCol).append(row(theme));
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

function open() {
  picker.hidden = false;
  button.setAttribute('aria-expanded', 'true');
}
function close() {
  picker.hidden = true;
  button.setAttribute('aria-expanded', 'false');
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

button.addEventListener('click', () => {
  if (picker.hidden) open();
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

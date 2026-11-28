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
const hiddenEl = document.getElementById('picker-hidden');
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

function row(theme, hiddenShelf = false) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'theme';
  el.dataset.id = theme.id;
  el.setAttribute('aria-pressed', 'false');
  el.innerHTML = `<span class="swatch"></span><span>${theme.label}</span>`;
  el.querySelector('.swatch').style.background = swatch(theme);
  el.addEventListener('click', () => {
    apply(theme.id);
    if (!hiddenShelf) close();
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
hiddenEl.append(...hidden.map((t) => row(t, true)));

function open() {
  picker.hidden = false;
  button.setAttribute('aria-expanded', 'true');
}
function close() {
  picker.hidden = true;
  button.setAttribute('aria-expanded', 'false');
}

// The Omarchy shelf is hidden, and revealed by tapping the word “theme” three
// times — the same easter egg the app has, and the same rule: `lib/easterEgg.ts`
// keeps a *sliding* window of 1500 ms, so three taps one second apart fire and two
// taps plus a pause do not. A reset timer was the bug here: 900 ms is slower than
// a person taps, so the gesture silently never fired.
const EGG_TAPS = 3;
const EGG_WINDOW_MS = 1500;
let taps = [];

function revealShelf() {
  hiddenEl.hidden = false;
  shelfHint.textContent = `${hidden.length} palettes — Omarchy's own`;
  open();
}

function registerTap() {
  const now = Date.now();
  taps = [...taps.filter((at) => now - at < EGG_WINDOW_MS), now];
  if (taps.length >= EGG_TAPS) {
    taps = [];
    revealShelf();
  }
}

// The first tap still opens the picker — the egg lives *inside* it, so nobody has
// to know it exists to use themes.
button.addEventListener('click', () => {
  if (picker.hidden) open();
  registerTap();
});

// …and the shelf has a door with a handle: the “omarchy” heading is a button, so a
// person who never guesses the gesture can still get there, and so can a keyboard.
const shelfHead = document.getElementById('shelf-head');
if (shelfHead) {
  shelfHead.addEventListener('click', (event) => {
    event.stopPropagation();
    revealShelf();
  });
}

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

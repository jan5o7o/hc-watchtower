// Reads the rendered slash-command palette, the composer and the footer notices.
//
// This is an *expression* for `tools/cdp-chrome.mjs --eval`, run AFTER a `--keys`
// sequence — `tools/check-palette.mjs` drives it, and that is the way to run it:
//
//   node tools/check-palette.mjs --gateway http://127.0.0.1:8072
//
// By hand, per case (the composer does not autofocus, so `--focus` is what makes
// the keys land in it at all):
//
//   node tools/cdp-chrome.mjs --new "<url>" --width 1280 \
//     --focus '[aria-label="message this session"]' --keys "/,ArrowUp" \
//     --eval tools/probe-palette.js
//
// It measures only what is on screen — the highlighted *row*, not any internal
// index — because the bug this exists for was a disagreement between the two: the
// palette painted `/refresh` while Enter sent the literal `/ref` to pi.
(() => {
  const palette = [...document.querySelectorAll('div')].find(
    (d) => typeof d.className === 'string' && d.className.includes('bottom-full') && /choose/.test(d.innerText),
  );
  const rows = palette ? [...palette.querySelectorAll('li')] : [];
  const highlighted = rows.findIndex((r) => r.className.includes('bg-accent'));
  const name = (r) => {
    const btn = r.querySelector('button');
    return btn ? btn.textContent.trim() : r.innerText.trim().split('\n')[0];
  };
  const ta = document.querySelector('[aria-label="message this session"]');
  // The composer's own status line (sending…, delivered, an error, or a notice
  // from an app command) — one line, right under the input.
  const notices = [...document.querySelectorAll('div')]
    .filter((d) => typeof d.className === 'string' && d.className.includes('mt-1.5') && d.className.includes('h-4'))
    .map((d) => d.innerText.trim())
    .filter(Boolean);

  return {
    viewport: innerWidth,
    palette: {
      present: Boolean(palette),
      count: rows.length,
      highlightedIndex: highlighted,
      highlightedName: highlighted >= 0 ? name(rows[highlighted]) : null,
      names: rows.slice(0, 4).map(name),
    },
    composer: ta
      ? { value: ta.value, disabled: ta.disabled, focused: document.activeElement === ta }
      : null,
    notices,
    overflow: document.documentElement.scrollWidth - innerWidth,
  };
})()

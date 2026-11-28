// Audit UI consistency in a rendered page.
//
// Run through tools/cdp-chrome.mjs (or cdp-probe.mjs) as the expression file:
//
//   node tools/cdp-chrome.mjs --match "watchtower.example.com" --front --eval tools/audit-ui.js
//
// It groups the elements on screen by *kind* — icon buttons, text buttons, pills,
// inputs, cards, labels — and reports each distinct computed variant with a count.
// A kind with one variant is consistent; a kind with four variants means four
// decisions were made in four places, which is the bug this exists to find.
//
// Computed style, not class names: two different class strings that resolve to the
// same box are consistent, and two identical-looking class strings that resolve
// differently (a later override, a theme token) are not.
(() => {
  // Optional: audit the file drawer, which is closed by default. Append `#drawer`
  // to the URL and this opens it first. (The app keeps its state in the query
  // string, so the hash is free to use as a probe instruction.)
  const wantDrawer = location.hash.includes('drawer');
  const P = [
    'fontSize',
    'fontWeight',
    'lineHeight',
    'height',
    'borderRadius',
    'borderTopWidth',
    'borderTopColor',
    'paddingTop',
    'paddingLeft',
  ];
  const seen = new WeakSet();

  const sig = (el, textKind = false) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const round = (v) => Math.round(Number.parseFloat(v) * 10) / 10;
    const parts = {
      h: Math.round(r.height),
      fs: round(cs.fontSize),
      fw: cs.fontWeight,
      lh: round(cs.lineHeight),
      rad: round(cs.borderTopLeftRadius),
      bw: round(cs.borderTopWidth),
      bc: cs.borderTopColor,
      pad: `${round(cs.paddingTop)}/${round(cs.paddingLeft)}`,
    };
    // Width is a property of the *content*, not of the treatment: counting it made
    // every label its own variant and buried the real differences.
    if (!textKind) parts.w = Math.round(r.width);
    return { parts, cs };
  };

  const bucket = (name) => ({ name, variants: new Map() });
  const add = (bucketRef, el, extra = {}) => {
    if (seen.has(el)) return;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    seen.add(el);
    const textKind = bucketRef.name.startsWith('small muted') || bucketRef.name.startsWith('headings');
    const { parts } = sig(el, textKind);
    const key = JSON.stringify({ ...parts, ...extra });
    const entry = bucketRef.variants.get(key);
    const label = (el.getAttribute('aria-label') || el.textContent || el.placeholder || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 26);
    if (entry) entry.n += 1;
    else bucketRef.variants.set(key, { n: 1, parts, extra, sample: label });
  };

  const visible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  };

  const kinds = {
    iconButton: bucket('icon buttons (no text)'),
    textButton: bucket('text buttons'),
    input: bucket('inputs / textareas'),
    pill: bucket('pills / badges'),
    card: bucket('cards & panels'),
    label: bucket('small muted labels'),
    // A tab is neither a text button nor a link in the body: it is one of a row
    // of equals whose height and underline must match, which is a different
    // question from "do all the text buttons look the same". Both the project's
    // own tab bar (links) and the index tabs (`role="tab"` buttons) land here.
    tab: bucket('tabs (role=tab)'),
    heading: bucket('headings (text-sm+ medium/semibold)'),
    // The terminal's key row: 36px keycaps, and the only place a control is a
    // filled chip rather than a ghost. Its own kind so "one key height" is a
    // measurement with a number in it.
    keycap: bucket('terminal key caps'),
    // A list row that happens to be a button — the folder suggestions under the
    // add-a-space form. It is not a text button in a form row: it is a row of a
    // list (`min-h-9`, full width, one hairline between), so "one row height" is
    // a measurement about lists, which is the question it is asked here.
    rowButton: bucket('list rows that are buttons'),
  };

  if (wantDrawer) {
    const hamburger = document.querySelector('[aria-label="files"]');
    if (hamburger) hamburger.click();
    const start = Date.now();
    while (Date.now() - start < 1500 && !document.querySelector('[aria-label="session files"]')) {
      // busy-wait: an audit expression cannot await, and the drawer mounts synchronously
    }
  }

  for (const el of document.querySelectorAll('button')) {
    if (!visible(el)) continue;
    if (el.closest('[aria-label="terminal keys"]')) {
      add(kinds.keycap, el, { pressed: el.getAttribute('aria-pressed') });
      continue;
    }
    if (el.hasAttribute('data-row')) {
      add(kinds.rowButton, el);
      continue;
    }
    if (el.getAttribute('role') === 'tab') {
      add(kinds.tab, el, { selected: el.getAttribute('aria-selected') });
      continue;
    }
    const text = (el.textContent || '').trim();
    const hasSvg = !!el.querySelector('svg');
    if (!text && hasSvg) add(kinds.iconButton, el);
    else add(kinds.textButton, el);
  }

  // The project page's tabs are router links, so the `button` loop above never
  // sees them — same kind, same measurements.
  for (const el of document.querySelectorAll('a[role="tab"]')) {
    if (!visible(el)) continue;
    add(kinds.tab, el, { selected: el.getAttribute('aria-selected') });
  }

  for (const el of document.querySelectorAll('input, textarea')) {
    if (visible(el)) add(kinds.input, el, { type: el.getAttribute('type') || el.tagName.toLowerCase() });
  }

  for (const el of document.querySelectorAll('span, div, a')) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    const radius = Number.parseFloat(cs.borderTopLeftRadius);
    const hasBorder = Number.parseFloat(cs.borderTopWidth) > 0;
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    // A pill: fully rounded, bordered, and it has its own short text.
    if (radius >= 99 && hasBorder && ownText) add(kinds.pill, el);
    // A card/panel: a bordered box with children, not a pill and not a control.
    else if (hasBorder && radius > 0 && radius < 99 && el.children.length > 0 && !el.closest('button')) {
      const bg = cs.backgroundColor;
      if (bg !== 'rgba(0, 0, 0, 0)') add(kinds.card, el, { bg });
    }
  }

  for (const el of document.querySelectorAll('span, p, div')) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.color !== getComputedStyle(document.documentElement).getPropertyValue('--color-muted-foreground').trim()) {
      // Compare against the resolved muted colour rather than the raw token text.
    }
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!ownText) continue;
    const fs = Number.parseFloat(cs.fontSize);
    const isMuted = cs.color.includes('0.68') || cs.color.includes('oklch(0.68') || cs.color === 'rgb(148, 148, 158)';
    if (fs <= 12 && isMuted && el.children.length === 0) add(kinds.label, el, { fs });
    if (fs >= 13 && (cs.fontWeight === '500' || cs.fontWeight === '600') && el.children.length === 0) {
      add(kinds.heading, el, { fw: cs.fontWeight });
    }
  }

  const out = { viewport: { w: innerWidth, h: innerHeight }, kinds: {} };
  for (const [key, b] of Object.entries(kinds)) {
    const variants = [...b.variants.values()].sort((a, z) => z.n - a.n);
    out.kinds[key] = {
      distinctVariants: variants.length,
      variants: variants.slice(0, 8).map((v) => ({ n: v.n, box: v.parts, extra: v.extra, sample: v.sample })),
    };
  }
  return out;
})()

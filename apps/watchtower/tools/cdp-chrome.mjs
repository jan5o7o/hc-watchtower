// Drive the phone's real Chrome over CDP (not the WebView app).
//
//   adb forward tcp:9222 localabstract:chrome_devtools_remote
//   node tools/cdp-chrome.mjs --match "watchtower.example.com" --shot ~/shots/app.png --width 1280
//   node tools/cdp-chrome.mjs --new https://openrouter.ai/models --eval expr.js
//   node tools/cdp-chrome.mjs --new http://localhost:5271 --console --width 1280
//   node tools/cdp-chrome.mjs --new http://localhost:5271 --keys "Tab,Tab,Shift+Tab" --eval probe.js
//
// `--console` captures Runtime.consoleAPICalled, Runtime.exceptionThrown and
// Log.entryAdded from before the first evaluate to the end of the run, and prints
// one JSON object on stdout: { console: [...], exceptions: [...], log: [...] }.
// Each entry has `level`, `text` (arguments resolved, format specifiers applied),
// `url` and `line`. With `--eval` too, the evaluate result is nested under `eval`
// inside that same object, so stdout stays a single parseable JSON document.
// Without `--console`, output is unchanged: `--eval` still prints just the value.
//
// `--scheme dark|light` forces `prefers-color-scheme` (and reloads, because the app
// reads it once at boot), so the dark palettes can be measured — the app follows the
// device by default, so a headless Chrome always answers "light" otherwise.
//
// `--keys "<spec>"` dispatches *real* key presses through Input.dispatchKeyEvent
// (keyDown/rawKeyDown then keyUp, with key, code, windows/native virtual key code,
// modifiers and `text` where a character is produced) instead of a synthetic
// KeyboardEvent built in JS. That is the whole point: `element.focus()` from an
// evaluate never matches `:focus-visible`, and a synthetic KeyboardEvent never
// moves focus, so tab order, focus rings and focus traps cannot be checked without
// the real sequence. The spec is comma separated — "Tab,Tab,Shift+Tab,Enter,
// Escape,ArrowDown" — where `+` joins Shift/Ctrl/Alt/Meta to a key name, a single
// character (`a`, `7`, `/`), `KeyA`/`Digit1` or the punctuation names Chrome uses.
// A key that produces no character goes as rawKeyDown (Chrome still moves focus on
// it); a text key carries `text` as well. Presses are ~45 ms apart, `--keys`
// implies `--front` (a frozen renderer would swallow them), and after the sequence
// the focus owner is reported on stderr as `# focus -> {...}`.
//
// `--focus <selector>` focuses a CSS selector *before* the key sequence, so a typing
// check can start from a known element. `Input.dispatchKeyEvent` is delivered to the
// focused element, and nothing in this app autofocuses, so without it the keys land on
// `body` and a composer check silently measures nothing. It uses `element.focus()`,
// which does not match `:focus-visible` — focus *placement* still needs `Tab`.
//
// `--close` leaves no tabs behind: a tab opened by this run's `--new` is closed at
// the end of the run unless `--keep` is passed, and `--close` states that intent
// explicitly. Only a fresh tab whose URL is the one `--new` asked for is claimed as
// this run's (another CDP client's tab can otherwise appear in the same second), so
// only such a tab is ever closed. A tab selected with `--match` is one of the
// developer's own and is **never** closed; with `--close` and no `--new` the run
// says so on stderr and changes nothing. Every close prints `# closed <targetId>` on
// stderr, so a run can be audited afterwards, and stdout stays a single JSON
// document either way.
//
// Why this exists next to cdp-probe.mjs: that one drives `the device WebView`, which
// refuses cleartext HTTP and whose `Page.captureScreenshot` times out. Real Chrome
// does both, and it carries the logged-in sessions — so gated pages are reachable
// here and not there.
//
// House rules for this script, because these are the developer's own tabs:
//   * Never navigate, reload or close an existing tab. Attaching and reading is
//     fine; anything that needs a load gets `--new`, which opens its own tab.
//   * `--match` picks the first page target whose URL contains the string; `--new`
//     opens its own tab and the run closes that tab again when it finishes.
const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const port = flag('port', '9222');
const match = flag('match');
const openUrl = flag('new');
const evalFile = flag('eval');
const shotFile = flag('shot');
const width = flag('width');
const height = flag('height', '900');
const waitMs = Number(flag('wait', '6000'));
const wantConsole = has('console');
const scheme = flag('scheme');
const keysSpec = flag('keys');

// A --new tab belongs to this run and is closed again when it ends, unless --keep
// says otherwise; --close just states that intent out loud. A --match tab never is.
const keepTab = has('keep');
let openedByUs = false;
if (has('close') && !openUrl) {
  console.error(
    '# --close with no --new: this run did not open a tab, so there is nothing to ' +
      'close (a --match or default tab is never closed)',
  );
}

const base = `http://127.0.0.1:${port}`;
const targets = async () => (await (await fetch(`${base}/json/list`)).json()).filter((t) => t.type === 'page');

let target;
if (openUrl) {
  // Match only tabs that did not exist before, or we land on one of the
  // developer's existing tabs of the same URL — which is exactly what happened,
  // and it silently audited the wrong page.
  const before = new Set((await targets()).map((t) => t.id));
  await fetch(`${base}/json/new?${encodeURIComponent(openUrl)}`, { method: 'PUT' });
  await new Promise((r) => setTimeout(r, 2000));
  const fresh = (await targets()).filter((t) => !before.has(t.id));
  // Prefer the fresh tab whose URL is the one we asked for. With more than one CDP
  // client attached — another agent, another script — a fresh target can be someone
  // else's tab, and picking that one is how a run ends up closing a tab it did not
  // open. Only a URL matching tab is claimed as ours, so only that one can be closed.
  const wanted = openUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const sameUrl = (t) => {
    const got = t.url.replace(/^https?:\/\//, '');
    return got === wanted || got.startsWith(wanted);
  };
  const ours = fresh.find((t) => t.url === openUrl) || fresh.find(sameUrl);
  target = ours || fresh[0];
  openedByUs = Boolean(ours);
  if (fresh.length && !ours) {
    console.error(
      `# --new: ${fresh.length} fresh tab(s) appeared but none matched "${openUrl.slice(0, 80)}" — using ` +
        `${fresh[0].id.slice(0, 8)}…, which this run did not open, so it will not be closed`,
    );
  }
  if (!target) {
    console.error('# the new tab did not appear; falling back to a URL match');
    target = (await targets()).find((t) => t.url.includes(openUrl.split('?')[0].replace(/^https?:\/\//, '')));
  }
} else if (match) {
  target = (await targets()).find((t) => t.url.includes(match));
} else {
  target = (await targets())[0];
}
if (!target) {
  console.error(`no page target matched${match ? ` "${match}"` : ''}`);
  const all = await targets();
  all.slice(0, 20).forEach((t) => console.error('  ', t.url.slice(0, 90)));
  process.exit(2);
}
console.error(`# target: ${target.id} ${target.url.slice(0, 100)}`);

// Closing is `PUT /json/close/<targetId>` (older builds answer GET too); it must
// not throw, because it also runs from the finally below on a failed check.
let closed = false;
const closeOpenedTab = async () => {
  if (closed || !openedByUs || keepTab) return;
  closed = true;
  const url = `${base}/json/close/${target.id}`;
  try {
    let r = await fetch(url, { method: 'PUT' }).catch(() => fetch(url));
    if (!r.ok) r = await fetch(url);
    if (r.ok) console.error(`# closed ${target.id}`);
    else console.error(`# could not close ${target.id} (HTTP ${r.status}) — the --new tab is still open`);
  } catch (e) {
    console.error(`# could not close ${target.id} (${e.message}) — the --new tab is still open`);
  }
};

// ---- console capture (--console) -------------------------------------------
// These events are already pushed to any client that called Runtime.enable; we
// only start recording them in --console mode. Recording is switched on before
// Runtime.enable so nothing that happens during the run's own load is missed.
let capturing = false;
const captured = { console: [], exceptions: [], log: [] };

// RemoteObject -> display string. Chrome's own console applies format specifiers
// (`console.error('key %s', k)`); over CDP the raw args arrive unsubstituted, so
// do the substitution here to match what the developer sees in the console.
const argText = (a) => {
  if (!a) return '';
  if (a.type === 'undefined') return 'undefined';
  if (a.subtype === 'null') return 'null';
  if (a.type === 'string') return a.value;
  if (a.type === 'number' || a.type === 'boolean' || a.type === 'bigint') return String(a.value);
  if (a.subtype === 'error' && a.description) return a.description.split('\n')[0];
  if (a.description && a.description !== 'Object') return a.description.split('\n')[0];
  if (a.preview) {
    const head = a.preview.subtype === 'array' ? 'Array' : a.preview.className || 'Object';
    const body = (a.preview.properties || []).map((p) => `${p.name}: ${p.value}`).join(', ');
    return body ? `${head} { ${body} }` : head;
  }
  return a.description || String(a.value);
};
const formatArgs = (list) => {
  const first = list[0];
  if (first && first.type === 'string' && /%[sdifoOc%]/.test(first.value)) {
    let next = 1;
    const fmt = first.value.replace(/%[sdifoOc%]/g, (m) => {
      if (m === '%%') return '%';
      const a = list[next++];
      if (m === '%c') return '';
      return a === undefined ? m : argText(a);
    });
    return [fmt, ...list.slice(next).map(argText).filter(Boolean)].join(' ');
  }
  return list.map(argText).join(' ');
};
const pushCaptured = (kind, ev) => {
  if (capturing) captured[kind].push(ev);
};

const ws = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
let nextId = 1;
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    return;
  }
  if (m.method === 'Runtime.consoleAPICalled') {
    const p = m.params;
    const frame = p.stackTrace?.callFrames?.[0];
    pushCaptured('console', {
      level: p.type,
      text: formatArgs(p.args || []),
      url: frame?.url ?? target.url,
      line: frame ? frame.lineNumber + 1 : null,
    });
  } else if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails || {};
    pushCaptured('exceptions', {
      level: 'error',
      text: (d.exception && (d.exception.description || d.exception.value)) || d.text || '',
      url: d.url ?? target.url,
      line: typeof d.lineNumber === 'number' ? d.lineNumber + 1 : null,
    });
  } else if (m.method === 'Log.entryAdded') {
    const en = m.params.entry || {};
    pushCaptured('log', {
      level: en.level,
      text: en.text,
      url: en.url ?? target.url,
      line: typeof en.lineNumber === 'number' ? en.lineNumber + 1 : null,
    });
  }
});
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});
const send = (method, params = {}, timeoutMs = 30000) =>
  new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id, method, params }));
    // A navigation can eat the response to the evaluate that triggered it (a page
    // that calls `location.reload()` never answers), so nothing waits forever.
    setTimeout(() => {
      if (pending.delete(id))
        rej(
          new Error(
            `${method} timed out after ${timeoutMs}ms — if this is a CDP page call, Chrome ` +
              'is probably backgrounded or the tab is not the active one (frozen renderer): ' +
              'adb shell am start -n com.android.chrome/com.google.android.apps.chrome.Main, ' +
              'then pass --front',
          ),
        );
    }, timeoutMs);
  });

// `try/finally` from here to the end of the file: the finally still closes a
// `--new` tab when a renderer command times out, because a failed check must not
// leave its tab behind either.

// Bring the tab to the front FIRST, before any renderer-level command. A tab that is
// not the active one in Chrome has a frozen renderer, and Page.enable, Runtime.enable
// and captureScreenshot all hang until they time out in that state — measured, not
// assumed. Page.bringToFront is a browser-process command, so it still gets through.
try {
  if (has('front') || shotFile || keysSpec) {
    await send('Page.bringToFront');
    await new Promise((r) => setTimeout(r, 900));
  }

  // A backgrounded tab can also have been *discarded*, in which case it cannot answer
  // renderer commands until it is reloaded — and a reload is browser-level, so it still
  // gets through. Probe cheaply, revive once, then carry on.
  const probe = () => send('Page.enable', {}, 7000).then(() => true).catch(() => false);
  let revived = false;
  if (!(await probe())) {
    console.error('# renderer did not answer Page.enable — reloading to revive a discarded tab');
    await send('Page.reload', { ignoreCache: false }, 10000).catch(() => {});
    await new Promise((r) => setTimeout(r, Number(flag('wait', '9000'))));
    revived = await probe();
    if (!revived) throw new Error('the tab does not answer even after a reload; try --new <url>');
  }

  if (wantConsole) capturing = true;
  await send('Runtime.enable');
  if (wantConsole) {
    await send('Log.enable').catch(() =>
      console.error('# Log.enable unavailable — console capture falls back to Runtime events'),
    );
  }
  if (has('reload') && !revived) {
    await send('Page.reload', { ignoreCache: true });
    await new Promise((r) => setTimeout(r, Number(flag('wait', '9000'))));
  }
  if (width) {
    // Only meaningful together with --new or a tab we opened; on someone else's tab
    // this would resize what they are looking at.
    await send('Emulation.setDeviceMetricsOverride', {
      width: Number(width),
      height: Number(height),
      deviceScaleFactor: 1,
      mobile: Number(width) < 700,
    });
  }
  // `--scheme dark|light` forces the CSS `prefers-color-scheme` the renderer reports.
  // The app's own default is `appMode: 'system'`, and it reads that setting once at
  // boot — `index.html` has an inline bootstrap so a phone in dark mode does not
  // flash the light palette — so the emulation has to be in place BEFORE the app
  // runs, which means a reload. Setting it after load measures the previous
  // scheme and silently reports "the app ignored the device".
  if (scheme) {
    await send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: scheme }],
    });
    await send('Page.reload', { ignoreCache: false }, 15000).catch(() => {});
    await new Promise((r) => setTimeout(r, Number(flag('wait', '9000'))));
  }
  if (waitMs > 0 && openUrl) await new Promise((r) => setTimeout(r, waitMs));

  // ---- real key presses (--keys) ---------------------------------------------
  const MODIFIERS = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
  const NAMED_KEYS = {
    tab: { key: 'Tab', code: 'Tab', vk: 9 },
    enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
    return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
    escape: { key: 'Escape', code: 'Escape', vk: 27 },
    esc: { key: 'Escape', code: 'Escape', vk: 27 },
    space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
    backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
    delete: { key: 'Delete', code: 'Delete', vk: 46 },
    insert: { key: 'Insert', code: 'Insert', vk: 45 },
    home: { key: 'Home', code: 'Home', vk: 36 },
    end: { key: 'End', code: 'End', vk: 35 },
    pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
    pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
    arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
    up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
    arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
    down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
    arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
    left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
    arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
    right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  };
  const PUNCT_KEYS = {
    '-': { code: 'Minus', vk: 189 },
    '=': { code: 'Equal', vk: 187 },
    '[': { code: 'BracketLeft', vk: 219 },
    ']': { code: 'BracketRight', vk: 221 },
    '\\': { code: 'Backslash', vk: 220 },
    ';': { code: 'Semicolon', vk: 186 },
    "'": { code: 'Quote', vk: 222 },
    '`': { code: 'Backquote', vk: 192 },
    ',': { code: 'Comma', vk: 188 },
    '.': { code: 'Period', vk: 190 },
    '/': { code: 'Slash', vk: 191 },
  };
  // "Shift+Tab" -> { key, code, vk, text, modifiers }. Named keys keep Chrome's own
  // `key` spelling; a single character is typed, with Shift only changing the letter.
  const keyFromToken = (token) => {
    const parts = token.split('+').map((p) => p.trim()).filter(Boolean);
    const name = parts.pop();
    let modifiers = 0;
    for (const p of parts) {
      const bit = MODIFIERS[p.toLowerCase()];
      if (!bit) throw new Error(`unknown modifier "${p}" in --keys "${token}"`);
      modifiers |= bit;
    }
    const lower = name.toLowerCase();
    let spec = NAMED_KEYS[lower];
    if (!spec && /^f([1-9]|1[0-2])$/.test(lower)) {
      spec = { key: lower.toUpperCase(), code: lower.toUpperCase(), vk: 111 + Number(lower.slice(1)) };
    }
    if (!spec) {
      if (name.length !== 1) throw new Error(`unknown key "${name}" in --keys "${token}"`);
      const char = (modifiers & 8) && /[a-z]/.test(name) ? name.toUpperCase() : name;
      const punct = PUNCT_KEYS[char];
      const code = /[a-z]/i.test(char)
        ? `Key${char.toUpperCase()}`
        : /[0-9]/.test(char)
          ? `Digit${char}`
          : punct && punct.code;
      if (!code) throw new Error(`unknown key "${name}" in --keys "${token}"`);
      spec = { key: char, code, vk: (punct && punct.vk) ?? char.toUpperCase().charCodeAt(0), text: char };
    }
    return { ...spec, text: spec.text || null, modifiers };
  };

  const focusSel = flag('focus');
  if (focusSel) {
    const r = await send('Runtime.evaluate', {
      expression: `(() => { const el = document.querySelector(${JSON.stringify(focusSel)});
        if (!el) return { focused: false, reason: 'no element matched' };
        el.focus();
        return { focused: document.activeElement === el, tag: el.tagName }; })()`,
      returnByValue: true,
    });
    console.error(`# focus ${focusSel} -> ${JSON.stringify(r.result.value)}`);
  }

  if (keysSpec) {
    const pressed = keysSpec.split(',').map((s) => s.trim()).filter(Boolean).map(keyFromToken);
    for (const k of pressed) {
      const base = {
        key: k.key,
        code: k.code,
        windowsVirtualKeyCode: k.vk,
        nativeVirtualKeyCode: k.vk,
        modifiers: k.modifiers,
      };
      // `text` makes it a keyDown (which also emits the char event); without text it
      // is a rawKeyDown, which is what Chrome's own Tab/arrow traversal arrives as.
      await send(
        'Input.dispatchKeyEvent',
        k.text ? { type: 'keyDown', ...base, text: k.text, unmodifiedText: k.text } : { type: 'rawKeyDown', ...base },
      );
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      await new Promise((r) => setTimeout(r, 45));
    }
    await new Promise((r) => setTimeout(r, 120));
    const focus = await send('Runtime.evaluate', {
      expression: `(() => { const el = document.activeElement || document.body;
        return { keys: ${pressed.length}, tag: el.tagName, label: el.getAttribute('aria-label'),
          text: (el.innerText || el.value || '').trim().slice(0, 40) || null,
          focusVisible: el.matches(':focus-visible'),
          outline: getComputedStyle(el).outline }; })()`,
      returnByValue: true,
    });
    if (focus.exceptionDetails) console.error('FOCUS PROBE THREW:', JSON.stringify(focus.exceptionDetails).slice(0, 300));
    else console.error(`# focus -> ${JSON.stringify(focus.result.value)}`);
  }

  let evalResult = null;
  if (evalFile) {
    const { readFileSync } = await import('node:fs');
    const expression = readFileSync(evalFile, 'utf8');
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      console.error('EVAL THREW:', JSON.stringify(r.exceptionDetails).slice(0, 400));
      process.exitCode = 1;
      if (capturing) evalResult = { error: r.exceptionDetails.text || 'eval threw' };
    } else if (capturing) {
      evalResult = { value: r.result.value };
    } else {
      console.log(JSON.stringify(r.result.value, null, 2));
    }
  }

  if (shotFile || has('front')) {
    // Already brought to the front above; this is only a settle pause.
    await new Promise((r) => setTimeout(r, 600));
  }

  if (shotFile) {
    const { writeFileSync } = await import('node:fs');
    // fromSurface:false renders from the renderer's main frame instead of the
    // compositor surface, which is the difference between working and hanging when
    // Chrome is backgrounded — Android does not composite an app nobody is looking at.
    const params = has('offscreen')
      ? { format: 'png', fromSurface: false, captureBeyondViewport: true }
      : { format: 'png', captureBeyondViewport: false };
    const r = await send('Page.captureScreenshot', params, 45000);
    writeFileSync(shotFile, Buffer.from(r.data, 'base64'));
    console.error(`# shot -> ${shotFile} (${Buffer.from(r.data, 'base64').length} bytes)`);
  }

  if (capturing) {
    // A single JSON document on stdout. `--eval` is nested under `eval` when both
    // flags are used, so the console object and the value never form two JSON docs.
    console.log(
      JSON.stringify({ ...captured, ...(evalResult ? { eval: evalResult } : {}) }, null, 2),
    );
  }
} finally {
  // A check that threw still must not leave its own --new tab behind.
  ws.close();
  await closeOpenedTab();
}

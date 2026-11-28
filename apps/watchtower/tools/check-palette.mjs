// Checks the slash-command palette's keyboard path with real key presses.
//
//   node tools/check-palette.mjs --gateway http://127.0.0.1:8072
//
// Needs a CDP browser and a running gateway. On the prod box (no browser
// installed) a headless Chrome shell is enough, once:
//
//   URL=$(curl -s https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json \
//     | python3 -c "import json,sys;d=json.load(sys.stdin)['channels']['Stable']['downloads']['chrome-headless-shell'];print([e['url'] for e in d if e['platform']=='linux64'][0])")
//   curl -sL "$URL" -o /tmp/chs.zip && unzip -oq /tmp/chs.zip -d /tmp/chs
//   /tmp/chs/chrome-headless-shell-linux64/chrome-headless-shell --headless --no-sandbox \
//     --disable-gpu --remote-debugging-port=9334 --user-data-dir=/tmp/cdp-watchtower about:blank &
//
// Why it exists: the palette's arrow navigation and its Enter-to-run path were
// "verified" only against a synthetic KeyboardEvent built inside an evaluate, and
// a synthetic event does not move focus and does not exercise the composer the way
// a key does. Driving it with `Input.dispatchKeyEvent` immediately found a real
// bug — `paletteIndex` was read raw on Enter, so with the arrows held over from a
// longer list the palette painted `/refresh` while Enter forwarded the literal
// `/ref` to pi. Case `enter-runs-the-highlighted-command` is that bug.
//
// The check creates its own session and closes it again, so the one case that does
// send a prompt when the code is broken can never land in someone's real session.
// A session costs a real pi agent on the target machine; point it at a test one.
const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const gateway = (flag('gateway', 'http://127.0.0.1:8072')).replace(/\/$/, '');
const cdpPort = flag('port', '9334');
const machine = flag('machine', 'local');
const width = flag('width', '1280');
const settle = flag('wait', '3000');
// One case at a time, for iterating on a single behaviour:
//   node tools/check-palette.mjs --only escape-dismisses
const only = flag('only');
const name = flag('session', `palette-check-${process.pid.toString(36)}`);

const cases = [
  {
    id: 'trigger',
    keys: '/',
    want: (r) => r.palette.present && r.palette.count > 1 && r.palette.highlightedIndex === 0,
    describe: 'a bare `/` opens the palette with the first row highlighted',
  },
  {
    id: 'arrow-down',
    keys: '/,ArrowDown',
    want: (r) => r.palette.highlightedIndex === 1,
    describe: 'ArrowDown highlights the second row',
  },
  {
    id: 'arrow-down-twice',
    keys: '/,ArrowDown,ArrowDown',
    want: (r) => r.palette.highlightedIndex === 2,
    describe: 'ArrowDown twice highlights the third row',
  },
  {
    id: 'arrow-up-wraps',
    keys: '/,ArrowUp',
    want: (r) => r.palette.highlightedIndex === r.palette.count - 1,
    describe: 'ArrowUp from the top wraps to the last row',
  },
  {
    id: 'arrow-back',
    keys: '/,ArrowDown,ArrowUp',
    want: (r) => r.palette.highlightedIndex === 0,
    describe: 'ArrowDown then ArrowUp returns to the first row',
  },
  {
    id: 'escape-dismisses',
    keys: '/,Escape',
    want: (r) => !r.palette.present && r.composer.value === '',
    describe: 'Escape closes the palette and clears what was typed',
  },
  {
    id: 'narrowing-resets-the-highlight',
    keys: '/,ArrowDown,ArrowDown,m',
    want: (r) => r.palette.present && r.palette.highlightedIndex === 0 && r.palette.count < 5,
    describe: 'typing a narrower query puts the highlight back on the first row',
  },
  {
    id: 'enter-runs-the-highlighted-command',
    keys: '/,ArrowDown,ArrowDown,r,e,f,Enter',
    // `/refresh` is an app command: it runs in the browser, clears the composer and
    // leaves a notice. Forwarding instead shows up as an echo of `/ref` and a
    // disabled composer — the shape the bug had.
    want: (r) =>
      !r.palette.present &&
      r.composer.value === '' &&
      !r.composer.disabled &&
      r.notices.some((n) => /re-read the transcript/.test(n)),
    describe: 'Enter runs the highlighted app command rather than forwarding it',
  },
];

const fail = (message) => {
  console.error(`FAIL  ${message}`);
  process.exitCode = 1;
};
const json = async (path, init) => {
  const res = await fetch(`${gateway}${path}`, init);
  return res.json();
};

let sessionId = null;
const selected = only ? cases.filter((c) => only.split(',').includes(c.id)) : cases;
if (selected.length === 0) {
  console.error(`--only ${only} matched no case; ids are: ${cases.map((c) => c.id).join(', ')}`);
  process.exit(1);
}
try {
  const version = await fetch(`http://127.0.0.1:${cdpPort}/json/version`).then((r) => r.json());
  console.log(`browser  ${version.Browser ?? '?'} on :${cdpPort}`);
} catch {
  console.error(`no CDP browser on :${cdpPort} — start one first (see this file's header)`);
  process.exit(1);
}

try {
  const created = await json('/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ machineId: machine, name }),
  });
  if (!created.ok) throw new Error(`could not create the test session: ${JSON.stringify(created).slice(0, 200)}`);
  sessionId = created.session.id;
  console.log(`session  ${sessionId} (${machine}, "${name}")`);
  console.log(`cases    ${selected.length} of ${cases.length}${only ? ` (--only ${only})` : ''}, ~35 s each`);
  const url = `${gateway}/sessions/${sessionId}`;

  const { spawnSync } = await import('node:child_process');
  const probe = new URL('./probe-palette.js', import.meta.url).pathname;

  for (const c of selected) {
    const run = spawnSync(
      process.execPath,
      [
        new URL('./cdp-chrome.mjs', import.meta.url).pathname,
        '--port', cdpPort,
        '--new', url,
        '--width', width,
        '--focus', '[aria-label="message this session"]',
        '--keys', c.keys,
        '--wait', settle,
        '--eval', probe,
      ],
      { encoding: 'utf8', timeout: 120_000 },
    );
    let state = null;
    try {
      state = JSON.parse(run.stdout);
    } catch {
      fail(`${c.id}: the probe returned no JSON (${(run.stderr || '').trim().split('\n').pop() ?? 'no stderr'})`);
      continue;
    }
    // A null result means the evaluate never ran on the app page. Without this the
    // case would read as "the palette is absent", which is the opposite of the
    // truth — the standing trap: never trust a check whose setup can be empty.
    if (state === null) {
      fail(`${c.id}: the probe measured nothing (null) — the tab was not the app page`);
      continue;
    }
    let ok = false;
    try {
      ok = Boolean(c.want(state));
    } catch (e) {
      fail(`${c.id}: reading the result threw (${e.message})`);
      continue;
    }
    const where = state.palette.present
      ? `${state.palette.count} rows, highlighted ${state.palette.highlightedIndex} (${state.palette.highlightedName})`
      : 'no palette';
    if (ok && state.overflow <= 0) console.log(`ok    ${c.id} — ${c.describe} [${where}]`);
    else if (ok) fail(`${c.id}: horizontal overflow of ${state.overflow}px at ${state.viewport}px`);
    else fail(`${c.id} — ${c.describe} [${where}, composer ${JSON.stringify(state.composer?.value)}, notices ${JSON.stringify(state.notices)}]`);
  }
} catch (e) {
  fail(e.message);
} finally {
  if (sessionId) {
    const closed = await json(`/api/sessions/${sessionId}/close`, { method: 'POST' }).catch(() => null);
    console.log(closed?.ok ? `closed   ${sessionId}` : `NOTE     the test session ${sessionId} was not closed`);
  }
  console.log(
    process.exitCode ? 'palette: FAILED' : 'palette: all checks passed',
  );
}

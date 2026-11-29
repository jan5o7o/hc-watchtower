// Every machine badge in every /projects row says whether its machine answers.
//
// The index used to draw a machine's colour and stop there, so a row and the
// project page said different things about one machine: the page's badge carried
// the liveness dot and the row's did not. This expression is the check that the
// row now carries it too — one `[data-machine-status]` per machine badge, the
// same attribute the project page draws — and that adding it did not push a row
// past the viewport.
//
// Run it with `tools/cdp-probe.mjs`, once per width:
//
//   node tools/cdp-probe.mjs http://127.0.0.1:5278/projects \
//     tools/probe-projects-status.js 420 900
//
// Read `ok`: at least one machine badge is on screen, every badge carries exactly
// one status dot, and the page has no horizontal overflow (`overflow` 0). `rows`
// is the evidence, not the assertion — a badge's status is whatever the fleet
// read said, and an offline machine is a correct answer. A row with no badge at
// all is legitimate (a project with no space and no eligible machine says so in
// words), which is why it is reported but not asserted against.
(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const section = () =>
    [...document.querySelectorAll('section')].find(
      (s) => s.querySelector('h1')?.textContent.trim() === 'Projects',
    );
  const rowCount = () => section()?.querySelectorAll('ul > li').length ?? 0;

  // Rows live in the tab that holds them, and which tab that is depends on the
  // store: this instance's active tab is empty while stale holds the projects.
  // The check is about a row's badge, not about which bucket is open, so it
  // opens the first tab that has a row before measuring anything.
  if (rowCount() === 0) {
    const tabs = [...document.querySelectorAll('[role="tablist"][aria-label="which projects"] [role="tab"]')];
    for (const tab of tabs) {
      if (rowCount() > 0) break;
      tab.click();
      await wait(500);
    }
  }

  const rows = [...(section()?.querySelectorAll('ul > li') ?? [])];

  // A machine badge is the `MACHINE_CHIP` span: inline-flex, rounded, with the
  // machine's colour dot first and its status dot last. The `+N` overflow chip
  // has the same shape and no machine — it is the one span in the row that may
  // legitimately carry no status dot.
  const isMachineChip = (span) => {
    const cls = typeof span.className === 'string' ? span.className : '';
    return (
      cls.includes('inline-flex') &&
      cls.includes('rounded-full') &&
      span.parentElement?.className?.includes('flex-wrap') &&
      !/^\+\d+$/.test(span.textContent.trim())
    );
  };

  const rowOf = (row) => {
    const name = row.querySelector('button > span > span > span')?.textContent.trim() ?? null;
    const badges = [...row.querySelectorAll('span')].filter(isMachineChip).map((chip) => {
      const status = [...chip.querySelectorAll('[data-machine-status]')].map(
        (dot) => dot.getAttribute('data-machine-status'),
      );
      return {
        text: chip.textContent.trim(),
        // The colour dot is the machine's identity; a machine absent from this
        // gateway's registry draws none, which is why it is reported, not required.
        colour: Boolean(chip.querySelector('[data-machine-dot]')),
        status,
        // The dot reads as words too, not only as a colour.
        label: chip.querySelector('[data-machine-status]')?.getAttribute('aria-label') ?? null,
      };
    });
    return {
      name,
      badges,
      // Android WebView/Chromium both clip a `overflow-hidden` row, so a row's
      // own scrollWidth is not the measure; this is the row's box against the
      // page's, which is what a phone sees as a sideways scroll.
      rowWidth: Math.round(row.getBoundingClientRect().width),
    };
  };

  const measured = rows.map(rowOf);
  const badges = measured.flatMap((row) => row.badges);
  const withStatus = badges.filter((badge) => badge.status.length === 1).length;
  const overflow = document.documentElement.scrollWidth - innerWidth;

  return {
    viewport: innerWidth,
    overflow,
    rows: measured,
    totals: {
      rows: measured.length,
      rowsWithBadges: measured.filter((row) => row.badges.length > 0).length,
      badges: badges.length,
      badgesWithOneStatus: withStatus,
      // Statuses seen, so an all-grey read (the fleet read never landed) is
      // visible in the output instead of hiding behind a green `ok`.
      statuses: [...new Set(badges.flatMap((badge) => badge.status))].sort(),
    },
    ok: measured.length > 0 && badges.length > 0 && withStatus === badges.length && overflow === 0,
  };
})()

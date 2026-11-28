// The project list's machine badges name where a project *is*.
//
// `placement.ranked` is a routing answer: every machine the policy would accept,
// which for a permissive policy is the whole fleet. Drawn as a row's badges it
// said "this project is on four machines" about one checkout — the same lie the
// details tab and the project page's header already stopped telling, through
// `machinesOnRecord` (a space, or the default machine the policy prefers).
//
// The rule itself is pinned where it lives (`lib/machinesInUse.test.ts`); what
// this file pins is the *wiring*, because the wiring is what was wrong and no
// pure function can see it. A row is not renderable in this suite (no DOM, no
// query cache, one fetch per read), so this reads the component's own source the
// way `typeScale.test.ts` does: a scan for the shape that must not come back.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCE = readFileSync(join(import.meta.dir, 'ProjectsView.tsx'), 'utf8');
const DETAIL = readFileSync(join(import.meta.dir, 'ProjectDetail.tsx'), 'utf8');
const STATUS = readFileSync(join(import.meta.dir, '..', 'components', 'MachineStatusDot.tsx'), 'utf8');

describe('the project list’s machine badges', () => {
  test('are built from the machines on record, not from the ranking', () => {
    expect(SOURCE).toContain('machinesOnRecord(');
    // The precise regression: a row cutting `ranked` straight into chips.
    expect(SOURCE).not.toMatch(/placement\.ranked\.slice/);
  });

  test('carry no rank number, because the list is not a ranking', () => {
    // `1·`, `2·` said "this is where it goes first" about every badge.
    expect(SOURCE).not.toMatch(/position \+ 1\}·/);
  });

  test('wear their machine’s colour inside the badge that names it', () => {
    // The colour used to lead the meta line as one dot for the default space's
    // machine, so a row read `● repo · machine-b · vps` with nothing saying which
    // badge that colour belonged to. It belongs on the badge carrying the
    // machine's name — the same mark the machine card wears.
    expect(SOURCE).toMatch(/<MachineDot color=\{colors\.colorFor\(machineId\)\}/);
    // The detached leading dot is the shape that must not come back.
    expect(SOURCE).not.toMatch(/colorFor\(residence\.machineId\)/);
  });

  test('end with a liveness dot, after the name it is about', () => {
    // A row said where a project lives but not whether that machine answers, so
    // the index and the project page disagreed about the same machine. Identity
    // in front (a colour per machine), state behind: `● machine-b ●` reads
    // "machine-b, and it is up", and the dot before the name would be a second
    // unattached mark — the shape the colour dot used to be.
    expect(SOURCE).toContain("import MachineStatusDot from '../components/MachineStatusDot';");
    const dot = SOURCE.indexOf('<MachineDot color={colors.colorFor(machineId)}');
    const name = SOURCE.indexOf('{machineId}', dot);
    const status = SOURCE.indexOf('<MachineStatusDot', name);
    expect(dot).toBeGreaterThan(0);
    expect(name).toBeGreaterThan(dot);
    expect(status).toBeGreaterThan(name);
    // The badge is the chip that pairs the two, and the dot asks by the id the
    // chip is labelled with — the board's spelling — which the map built from
    // the payload answers in both vocabularies.
    expect(SOURCE).toMatch(/<MachineStatusDot\s+machineId=\{machineId\}/);
    expect(SOURCE).toContain('livenessByKey(');
  });

  test('are coloured by the one liveness rule, not by a local guess', () => {
    // `lib/machineStatus.ts` owns the three answers (`lib/machineStatus.test.ts`
    // pins them); a second copy is how "not read yet" quietly became "offline".
    // The dot itself is the shared component, so this view cannot grow a copy of
    // its own — the rule is pinned where the rule is drawn.
    expect(STATUS).toContain('machineStatus(machineId, liveness)');
    expect(STATUS).toContain('MACHINE_STATUS_DOT[state]');
    // The colour alone is not the answer: the dot says it in words too.
    expect(STATUS).toMatch(/aria-label=\{`machine \$\{state\}`\}/);
    expect(SOURCE).not.toContain('machineStatus(machineId, liveness)');
  });
});

describe('the project page’s machine badges', () => {
  test('wear their machine’s colour inside the badge that names it', () => {
    // The header led the meta line with one dot for the default space's machine,
    // which named no badge: `● repo · machine-b · vps` with the colour belonging to
    // the third word. The badge carries it now, the same mark a row draws.
    expect(DETAIL).toMatch(/<MachineDot color=\{colors\.colorFor\(machineId\)\}/);
    expect(DETAIL).not.toMatch(/colorFor\(residence\.machineId\)/);
    // The badge is a flex row, or the dot would sit on the text's baseline with
    // no space between it and the id it names.
    expect(DETAIL).toMatch(/MACHINE_CHIP =\s*\n?\s*'inline-flex items-center gap-1/);
  });

  test('end with the same liveness dot the index draws, after the name', () => {
    // Identity in front (a colour per machine), state behind (is it answering).
    // The order is the point: `● machine-b ●` reads "machine-b, and it is up". The dot
    // is the shared `MachineStatusDot`, so this page and the index cannot answer
    // differently about one machine.
    expect(DETAIL).toContain("import MachineStatusDot from '../components/MachineStatusDot';");
    const name = DETAIL.indexOf('{machineId}');
    const status = DETAIL.indexOf('<MachineStatusDot');
    expect(name).toBeGreaterThan(0);
    expect(status).toBeGreaterThan(name);
    // The badge is the chip that pairs the two, and the dot asks by the id the
    // chip is labelled with — the board's spelling — which the map built from the
    // payload answers in both vocabularies.
    expect(DETAIL).toMatch(/<MachineStatusDot machineId=\{machineId\}/);
  });

  test('draw the rule once, in the component both pages share', () => {
    // One `machineStatus` call, in `MachineStatusDot`; a second copy in either
    // view is how "not read yet" quietly became "offline".
    expect(STATUS).toContain('machineStatus(machineId, liveness)');
    expect(STATUS).toContain('MACHINE_STATUS_DOT[state]');
    expect(STATUS).toMatch(/aria-label=\{`machine \$\{state\}`\}/);
    expect(DETAIL).not.toContain('machineStatus(machineId, liveness)');
    expect(DETAIL).not.toContain('MACHINE_STATUS_DOT[state]');
  });
});

describe('the project page’s session count', () => {
  test('is the active ones, not the total', () => {
    // "80 sessions · 1 live" counted work that finished in the spring: the total
    // belongs to the Sessions tab (its count is its rows), and the header says
    // what is happening here now.
    expect(DETAIL).toContain('{active} active');
    expect(DETAIL).not.toContain('{sessions.length} sessions · {live} live');
    // Active is the same set the list sorts by (`lib/activity.ts`'s live states),
    // so the number and the order cannot disagree.
    expect(DETAIL).toMatch(/const active = sessions\.filter\(\(session\) => ACTIVE\.has\(session\.state\)\)\.length;/);
  });
});

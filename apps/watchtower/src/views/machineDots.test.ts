// One colour means one machine, on every surface that names one.
//
// The machines page, the projects index, a project's header, the sessions index
// and its Not Tracked tab, and a project's workspaces tab all draw a machine's
// colour beside its name. Three places still named a machine in words only: a
// project page's session rows, a board card's machine chip, and the session
// chat header. Each carries a different id — a session's gateway id, a board
// card's machine id, a space's store id — so all of them read the one palette
// `useMachineColors` builds from `/api/machines/live` rather than assigning a
// colour locally.
//
// The rules are pinned where they live (`lib/machineColor.test.ts`). What this
// file pins is the *wiring*, because the wiring is what was missing and no pure
// function can see it. A row is not renderable in this suite (no DOM, no query
// cache, one fetch per read), so this reads the components' own source the way
// `projectsList.test.ts` and `sessionsGroups.test.ts` do.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SESSIONS = readFileSync(join(import.meta.dir, 'SessionsView.tsx'), 'utf8');
const DETAIL = readFileSync(join(import.meta.dir, 'ProjectDetail.tsx'), 'utf8');
const BOARD = readFileSync(join(import.meta.dir, '..', 'components', 'ProjectBoard.tsx'), 'utf8');
const CHAT = readFileSync(join(import.meta.dir, 'SessionChat.tsx'), 'utf8');

describe('the sessions index rows', () => {
  test('wear their machine’s colour beside the machine they name', () => {
    expect(SESSIONS).toContain("import MachineDot from '../components/MachineDot';");
    expect(SESSIONS).toContain("import { useMachineColors } from '../hooks/useMachineColors';");
    // The row asks by the id it actually holds (a session's `machine_id`), and
    // the palette answers in either vocabulary — see `machineColor.ts`.
    expect(SESSIONS).toMatch(/<MachineDot color=\{colors\.colorFor\(session\.machine_id\)\}/);
  });

  test('keep the dot on the machine’s own line, not detached from it', () => {
    // The row already opens with the session's state dot. A machine dot before
    // that one would be a second state mark; the identity dot belongs with the
    // words it identifies, in a flex row so it is centred and spaced.
    const dot = SESSIONS.indexOf('<MachineDot color={colors.colorFor(session.machine_id)}');
    const name = SESSIONS.indexOf('{session.machine_id}', dot);
    expect(dot).toBeGreaterThan(0);
    expect(name).toBeGreaterThan(dot);
    expect(SESSIONS).toMatch(/items-center gap-1 font-mono text-\[0\.625rem\] text-muted-foreground/);
  });

  test('wear it on the Not Tracked tab too, where a pane names its machine', () => {
    // The untracked list is the same sessions index, one tab over, and it names
    // a machine in the same one-line footer. A row there asks by the machine's
    // gateway id, the spelling `machineById` keys it by.
    expect(SESSIONS).toMatch(/<MachineDot color=\{colors\.colorFor\(machine\.id\)\} label=\{machine\.label\} \/>/);
    const label = SESSIONS.indexOf('{machine.label} ·');
    const dot = SESSIONS.indexOf('colorFor(machine.id)');
    expect(dot).toBeGreaterThan(0);
    expect(label).toBeGreaterThan(dot);
  });

  test('draw no dot for a machine this gateway cannot see', () => {
    // `colorFor` returns null for an unknown machine and `MachineDot` draws
    // nothing; an invented fallback tint would claim the machine is in the fleet.
    expect(SESSIONS).not.toMatch(/colorFor\([^)]*\) \?\?/);
  });
});

describe('the workspaces tab’s space rows', () => {
  test('wear their machine’s colour beside the machine they name', () => {
    // A space's id is the store's, which is the key the palette assigns first;
    // passing it through `colorFor` is what makes the colour agree with the
    // project header, whose chips use the same spelling.
    expect(DETAIL).toMatch(/machineColor=\{colors\.colorFor\(space\.machineId\)\}/);
    expect(DETAIL).toMatch(/<MachineDot color=\{machineColor\} label=\{machineLabel\}/);
    expect(DETAIL).toMatch(/machineColor: string \| null;/);
  });

  test('keep the state dot and the identity dot apart', () => {
    // The row's first dot is the space's state (ready/live vs starting); the
    // machine's colour is not a replacement for it. The identity dot is wrapped
    // with the name so the pair reads as "this machine", not as a second state.
    // Scoped to `SpaceRow`, because the closed session row on this page draws a
    // dot from a colour it was handed and must not stand in for this one.
    const spaceRow = DETAIL.indexOf('function SpaceRow({');
    const state = DETAIL.indexOf("space.state === 'ready' || space.state === 'live'", spaceRow);
    const identity = DETAIL.indexOf('<MachineDot color={machineColor}', spaceRow);
    const name = DETAIL.indexOf('{machineLabel}', identity);
    expect(spaceRow).toBeGreaterThan(0);
    expect(state).toBeGreaterThan(spaceRow);
    expect(identity).toBeGreaterThan(state);
    expect(name).toBeGreaterThan(identity);
    expect(DETAIL).toMatch(/<span className="flex min-w-0 shrink-0 items-center gap-1">/);
  });
});

describe('the project page’s session rows', () => {
  test('wear their machine’s colour beside the machine they name', () => {
    expect(DETAIL).toContain("import MachineDot from '../components/MachineDot';");
    expect(DETAIL).toContain("import { useMachineColors } from '../hooks/useMachineColors';");
    // An open row and a closed row are the same list on the same tab. Both ask
    // by the session's gateway id, which the palette answers by alias.
    expect(DETAIL).toMatch(/<MachineDot color=\{colors\.colorFor\(session\.machine_id\)\}/);
    expect(DETAIL).toMatch(/machineColor=\{colors\.colorFor\(session\.machine_id\)\}/);
  });

  test('keep the dot on the machine’s own line, after the state dot', () => {
    // The row opens with the session's state dot, so the identity dot belongs
    // with the words it identifies rather than leading as a second state mark.
    const row = DETAIL.indexOf('openSessions.map');
    const state = DETAIL.indexOf("`dot-${SESSION_DOT[session.state] ?? 'unknown'}`", row);
    const dot = DETAIL.indexOf('<MachineDot color={colors.colorFor(session.machine_id)}', row);
    const name = DETAIL.indexOf('{machineLabel}', dot);
    expect(row).toBeGreaterThan(0);
    expect(state).toBeGreaterThan(row);
    expect(dot).toBeGreaterThan(state);
    expect(name).toBeGreaterThan(dot);
  });

  test('draw a closed row’s dot from the colour its row was given', () => {
    // A closed row asks for no model until it is opened, and its dot is a prop
    // for the same reason: the parent already holds the palette.
    expect(DETAIL).toMatch(/<MachineDot color=\{machineColor\} label=\{machineLabel\} \/>/);
    const from = DETAIL.indexOf('function ClosedSessionRow({');
    const dot = DETAIL.indexOf('<MachineDot color={machineColor}', from);
    const name = DETAIL.indexOf('{machineLabel}', dot);
    expect(from).toBeGreaterThan(0);
    expect(dot).toBeGreaterThan(from);
    expect(name).toBeGreaterThan(dot);
  });
});

describe('the board card’s machine chip', () => {
  test('wears the machine’s colour inside the chip that names it', () => {
    expect(BOARD).toContain("import MachineDot from './MachineDot';");
    expect(BOARD).toContain("import { useMachineColors } from '../hooks/useMachineColors';");
    // A card's `machineId` is the gateway's id; `colorFor` answers that and the
    // store spelling, so the chip agrees with the project header above it.
    expect(BOARD).toMatch(/<MachineDot\s+color=\{colors\.colorFor\(task\.machineId\)\}/);
    // The pill is inline-flex so the dot and the id share its baseline and gap.
    expect(BOARD).toMatch(/inline-flex shrink-0 items-center gap-1 text-muted-foreground/);
  });

  test('keeps the dot before the id the chip shows', () => {
    const dot = BOARD.indexOf('color={colors.colorFor(task.machineId)}');
    const id = BOARD.indexOf('{task.machineId}', dot);
    expect(dot).toBeGreaterThan(0);
    expect(id).toBeGreaterThan(dot);
  });

  test('draw no dot for a machine this gateway cannot see', () => {
    expect(BOARD).not.toMatch(/colorFor\([^)]*\) \?\?/);
  });
});

describe('the session chat header', () => {
  test('wears the session’s machine colour beside the machine it names', () => {
    expect(CHAT).toContain("import MachineDot from '../components/MachineDot';");
    expect(CHAT).toContain("import { useMachineColors } from '../hooks/useMachineColors';");
    expect(CHAT).toMatch(/<MachineDot color=\{colors\.colorFor\(session\.machine_id\)\} label=\{session\.machine_id\} \/>/);
    // One metadata line: the dot leads the machine name, which keeps truncating
    // with the pane and usage that follow it.
    expect(CHAT).toMatch(/flex min-w-0 flex-1 items-center gap-1 font-mono text-\[0\.625rem\]/);
  });

  test('keeps the dot inside the metadata line it identifies', () => {
    const dot = CHAT.indexOf('color={colors.colorFor(session.machine_id)}');
    const name = CHAT.indexOf('{session.machine_id} ·', dot);
    const workspace = CHAT.indexOf("{session.workspace_id ?? '—'}", dot);
    expect(dot).toBeGreaterThan(0);
    expect(name).toBeGreaterThan(dot);
    expect(workspace).toBeGreaterThan(name);
  });

  test('draw no dot for a machine this gateway cannot see', () => {
    expect(CHAT).not.toMatch(/colorFor\([^)]*\) \?\?/);
  });
});

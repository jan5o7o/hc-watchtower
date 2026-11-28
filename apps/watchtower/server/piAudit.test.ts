// The pi install audit: what the probe prints, and what that means.
//
// Two halves, and the second is the one that matters. The fixture tests pin the
// parser against output shapes a real machine produced (`pi list` on a machine
// with the extension, on one without, a `.bashrc` that prints, a `pi` that is
// there but does not run). The last group runs `PI_AUDIT_SCRIPT` itself, with a
// fake `pi` on a controlled PATH, because the script and the parser are one
// contract: a parser tested only against hand-written fixtures passes happily
// while the script prints a key nobody reads, which is how "the extension is not
// installed" would appear on a machine that has it.
//
// Plain `bun test`, no preload: this file imports no database and writes only
// inside its own temp directory.
import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PI_AUDIT_SCRIPT, parsePiAudit, statusForParsed } from './piAudit';

/**
 * Output captured from a machine that has `pi-agents` (this fleet: `pi --version`
 * is `1.5.0`, `pi list` names sources with no version, and the version comes from
 * the install directory's `package.json`).
 */
const PRESENT = [
  'PIAUDIT home /home/you',
  'PIAUDIT pi /home/you/.local/bin/pi',
  'PIAUDIT version 1.5.0',
  'PIAUDIT ext npm:pi-agents',
  'PIAUDIT extdir /home/you/.pi/agent/npm/node_modules/pi-agents',
  'PIAUDIT extversion 0.39.0',
].join('\n');

/** The same machine with the extension missing: nothing naming pi-agents at all. */
const ABSENT = [
  'PIAUDIT home /home/you',
  'PIAUDIT pi /home/you/.local/bin/pi',
  'PIAUDIT version 1.5.0',
].join('\n');

/** No pi on that machine: the script stops before it runs anything. */
const NO_PI = ['PIAUDIT home /home/deploy', 'PIAUDIT pi missing'].join('\n');

describe('parsePiAudit, sentinel output', () => {
  test('an installed extension is read with its source and version', () => {
    const parsed = parsePiAudit(PRESENT);
    expect(parsed.extensionInstalled).toBe(true);
    expect(parsed.extensionSource).toBe('npm:pi-agents');
    expect(parsed.extensionVersion).toBe('0.39.0');
    expect(parsed.piPath).toBe('/home/you/.local/bin/pi');
    expect(parsed.version).toBe('1.5.0');
    // `pi list` reads the user-scope settings file, so that is the honest path
    // to name when telling someone where an install will land.
    expect(parsed.settingsPath).toBe('/home/you/.pi/agent/settings.json');
    expect(parsed.broken).toBeNull();
    expect(statusForParsed(parsed)).toBe('present');
  });

  test('no line naming the extension is absent, not present by luck', () => {
    const parsed = parsePiAudit(ABSENT);
    expect(parsed.extensionInstalled).toBe(false);
    expect(parsed.extensionSource).toBeNull();
    expect(parsed.extensionVersion).toBeNull();
    expect(parsed.version).toBe('1.5.0');
    expect(statusForParsed(parsed)).toBe('absent');
  });

  test('`PIAUDIT pi missing` carries no path, so there is no pi', () => {
    const parsed = parsePiAudit(NO_PI);
    expect(parsed.piPath).toBeNull();
    expect(parsed.version).toBeNull();
    expect(parsed.extensionInstalled).toBe(false);
    // Derived from the reported home even when pi is absent: that is where an
    // install would go, which is the whole point of showing the path.
    expect(parsed.settingsPath).toBe('/home/deploy/.pi/agent/settings.json');
    expect(statusForParsed(parsed)).toBe('missing');
  });

  test('a `.bashrc` that prints is noise, even when it names pi-agents', () => {
    const noisy = [
      'bash: cannot set terminal process group (-1): Inappropriate ioctl for device',
      'Welcome to Termux!',
      'PIAUDIT home /data/data/com.termux/files/home',
      'PIAUDIT pi /data/data/com.termux/files/usr/bin/pi',
      // The trap the sentinel exists for: this line says the extension is *not*
      // installed and it also contains "pi-agents". A parser that grepped free
      // text would report it as installed.
      'pi-agents is not installed — run: pi install npm:pi-agents',
      'warning: unknown model pattern "pi-agents*"',
      'PIAUDIT version 1.5.0',
    ].join('\n');
    const parsed = parsePiAudit(noisy);
    expect(parsed.extensionInstalled).toBe(false);
    expect(statusForParsed(parsed)).toBe('absent');
    expect(parsed.piPath).toBe('/data/data/com.termux/files/usr/bin/pi');
    expect(parsed.version).toBe('1.5.0');
  });

  test('a pi that is there but does not run has no version to report', () => {
    const broken = [
      'PIAUDIT home /home/you',
      'PIAUDIT pi /home/you/.local/bin/pi',
      'PIAUDIT version 1.5.0',
      `PIAUDIT broken /usr/bin/env: 'node': No such file or directory`,
      'PIAUDIT ext npm:pi-agents',
    ].join('\n');
    const parsed = parsePiAudit(broken);
    // `missing`, not `present`, even though `pi list` named the extension:
    // nothing can be installed into a pi that never starts.
    expect(statusForParsed(parsed)).toBe('missing');
    expect(parsed.broken).toBe(`/usr/bin/env: 'node': No such file or directory`);
    expect(parsed.version).toBeNull();
  });
});

describe("parsePiAudit, a person's own read", () => {
  test('`pi list` that names the package path and no version still counts', () => {
    // Verbatim shape of `pi list` for a user package: sources and paths, never
    // a version — the version comes from package.json, and a package without one
    // is still installed.
    const human = [
      'User packages:',
      '  npm:pi-typesafe',
      '    /home/you/.pi/agent/npm/node_modules/pi-typesafe',
      '  npm:pi-agents',
      '    /home/you/.pi/agent/npm/node_modules/pi-agents',
    ].join('\n');
    const parsed = parsePiAudit(human);
    expect(parsed.extensionInstalled).toBe(true);
    expect(parsed.extensionSource).toBe('npm:pi-agents');
    expect(parsed.extensionVersion).toBeNull();
    // No PIAUDIT lines, so no home was reported and there is no settings path
    // to invent.
    expect(parsed.settingsPath).toBeNull();
    // And a human's read names the package but not the pi that would run it, so
    // the status cannot be `present`: only the probe's own output says both,
    // which is why the audit never uses this shape.
    expect(statusForParsed(parsed)).toBe('missing');
  });

  test('a bare install directory is enough evidence', () => {
    const parsed = parsePiAudit('  /home/you/.pi/agent/npm/node_modules/pi-agents\n');
    expect(parsed.extensionInstalled).toBe(true);
    expect(parsed.extensionSource).toBe('/home/you/.pi/agent/npm/node_modules/pi-agents');
    expect(parsed.extensionVersion).toBeNull();
  });

  test('a pinned source carries its version', () => {
    const parsed = parsePiAudit('  npm:pi-agents@0.39.0\n');
    expect(parsed.extensionInstalled).toBe(true);
    expect(parsed.extensionSource).toBe('npm:pi-agents');
    expect(parsed.extensionVersion).toBe('0.39.0');
  });

  test('an empty read is not evidence of anything installed', () => {
    const parsed = parsePiAudit('');
    expect(parsed.extensionInstalled).toBe(false);
    expect(parsed.piPath).toBeNull();
  });
});

// ── the script itself ─────────────────────────────────────────────────

const BASH = Bun.which('bash') ?? '/bin/bash';
const scratch: string[] = [];

afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A temp root: `/tmp` on Android is not writable, so $HOME is the fallback. */
function tempRoot(): string {
  let dir: string;
  try {
    dir = mkdtempSync(join(tmpdir(), 'pi-audit-test-'));
  } catch {
    dir = mkdtempSync(join(homedir(), '.pi-audit-test-'));
  }
  scratch.push(dir);
  mkdirSync(join(dir, 'home'), { recursive: true });
  return dir;
}

/**
 * A fake `pi` on the PATH, so the probe runs the exact lines that ship without a
 * real pi on the machine — and without the shim being able to install anything:
 * `install` is not a verb it knows.
 *
 * `list` is built from the root, because the paths a machine prints are the
 * paths that have to exist for the version read.
 */
function fakeMachine(options: {
  list?: (root: string) => string;
  broken?: boolean;
}): { root: string; pathValue: string } {
  const root = tempRoot();
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const listFile = join(root, 'list.txt');
  writeFileSync(listFile, `${options.list ? options.list(root) : 'User packages:'}\n`);
  writeFileSync(
    join(bin, 'pi'),
    options.broken
      ? '#!/usr/bin/env sh\nexit 1\n'
      : [
          '#!/usr/bin/env sh',
          'case "$1" in',
          `  --version) echo "1.5.0" ;;`,
          `  list) cat "${listFile}" ;;`,
          '  *) ;; # install and everything else: not this shim\'s business',
          'esac',
          '',
        ].join('\n'),
  );
  chmodSync(join(bin, 'pi'), 0o755);
  return { root, pathValue: `${bin}:${process.env.PATH ?? ''}` };
}

function runProbe(pathValue: string, home: string): string {
  const proc = Bun.spawnSync([BASH, '-c', PI_AUDIT_SCRIPT], {
    env: { ...process.env, PATH: pathValue, HOME: home },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return proc.stdout.toString();
}

describe('PI_AUDIT_SCRIPT end to end', () => {
  test('a machine with the extension is present, version and all', () => {
    const machine = fakeMachine({
      list: (root) => {
        const pkg = join(root, 'home', '.pi', 'agent', 'npm', 'node_modules', 'pi-agents');
        mkdirSync(pkg, { recursive: true });
        writeFileSync(join(pkg, 'package.json'), '{\n  "name": "pi-agents",\n  "version": "0.39.0"\n}\n');
        return ['User packages:', '  npm:pi-agents', `    ${pkg}`].join('\n');
      },
    });

    const parsed = parsePiAudit(runProbe(machine.pathValue, join(machine.root, 'home')));
    expect(parsed.piPath).toBe(join(machine.root, 'bin', 'pi'));
    expect(parsed.version).toBe('1.5.0');
    expect(parsed.extensionInstalled).toBe(true);
    expect(parsed.extensionSource).toBe('npm:pi-agents');
    expect(parsed.extensionVersion).toBe('0.39.0');
    expect(statusForParsed(parsed)).toBe('present');
  });

  test('the same machine without the extension is absent', () => {
    const machine = fakeMachine({
      list: () =>
        ['User packages:', '  npm:pi-typesafe', '    /home/x/.pi/agent/npm/node_modules/pi-typesafe'].join(
          '\n',
        ),
    });
    const parsed = parsePiAudit(runProbe(machine.pathValue, join(machine.root, 'home')));
    expect(parsed.version).toBe('1.5.0');
    expect(parsed.extensionInstalled).toBe(false);
    expect(statusForParsed(parsed)).toBe('absent');
  });

  test('a machine with no pi at all is missing, not absent', () => {
    // A PATH that cannot answer `command -v pi`: the script reaches its `missing`
    // branch before it needs anything but its own builtins, so this is
    // deterministic even on a host that has a real pi on PATH.
    const root = tempRoot();
    const parsed = parsePiAudit(runProbe(join(root, 'no-bin'), join(root, 'home')));

    expect(parsed.piPath).toBeNull();
    expect(parsed.extensionInstalled).toBe(false);
    expect(statusForParsed(parsed)).toBe('missing');
  });

  test('a pi that does not run is missing, with the reason kept', () => {
    const machine = fakeMachine({ broken: true });
    const parsed = parsePiAudit(runProbe(machine.pathValue, join(machine.root, 'home')));
    expect(parsed.piPath).toBe(join(machine.root, 'bin', 'pi'));
    expect(parsed.broken).not.toBeNull();
    expect(statusForParsed(parsed)).toBe('missing');
  });
});

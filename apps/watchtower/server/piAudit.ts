// Layer 2c — the pi *install* audit.
//
// `probePi` in `fleet/hc.ts` answers "does pi exist here and run"; this module
// answers the next question a person asks when a card starts and nothing happens
// underneath: "is the extension that provides sub-agent tooling installed on the
// machine that will run it". Sub-agent tooling (`agent_spawn`) comes from the
// `pi-agents` extension, loaded per machine from that machine's own
// `~/.pi/agent/settings.json`, so it is a *per-machine* fact that no hc call
// reports: hc knows running programs, not installs.
//
// Four statuses, and they are never collapsed (the same rule `/api/health`
// follows for pi):
//   present     — pi runs and `pi list` names the extension
//   absent      — pi runs, the extension is not in `pi list`
//   missing     — there is no usable pi on that machine (see `error`)
//   unreachable — hc could not ask, which is not the same fact as either
//
// Everything here is read-only except `installExtension`, which is an explicit
// action a person presses and which runs exactly one allowlisted command.
import { HC_BIN } from './config';
import { LOGIN_PATH_FN, runHcText } from './fleet/hc';
import type { MachineRow } from './db';

export type PiAuditStatus = 'present' | 'absent' | 'missing' | 'unreachable';

export interface PiAudit {
  machineId: string;
  label: string;
  /** The name `hc exec --on` takes; null is the core's own machine. */
  hcName: string | null;
  status: PiAuditStatus;
  piPath: string | null;
  version: string | null;
  extension: { source: string; version: string | null } | null;
  settingsPath: string | null;
  checkedAt: number;
  error: string | null;
}

/**
 * The probe, as one shell script — one `hc exec` per machine.
 *
 * Exported the way `PI_PROBE_SCRIPT` is: the only way to exercise the missing
 * and broken branches is to run these exact lines somewhere pi is or is not, and
 * a copy in a test is not the thing that ships.
 *
 * It prints `PIAUDIT <key> <value>` lines, because everything else on that
 * channel is noise: `.bashrc` prints, `pi --version` prints warnings about model
 * patterns, and a parser that hunted for free text would read a warning as a
 * fact. `pi --version` runs through the *login* PATH from the same probe
 * `probePi` uses (`LOGIN_PATH_FN` — the machine's own shell, because a Mac's is
 * zsh and a bash answer has no nvm in it), because pi is a `#!/usr/bin/env node`
 * shim and node comes from nvm on the interactive PATH — under hc's own
 * environment the shim answers `/usr/bin/env: 'node': No such file or
 * directory`, which would be reported as "no pi" when the truth is "pi is there
 * and this PATH cannot run it".
 *
 * The extension's version is read from the install directory's `package.json`,
 * because `pi list` names sources and paths but no versions. That read is
 * best-effort: a package without a version still counts as installed.
 */
export const PI_AUDIT_SCRIPT = [
  LOGIN_PATH_FN,
  `p=$(command -v pi || { [ -x "$HOME/.local/bin/pi" ] && echo "$HOME/.local/bin/pi"; } || { [ -x "$HOME/.bun/bin/pi" ] && echo "$HOME/.bun/bin/pi"; } || true)`,
  'echo "PIAUDIT home $HOME"',
  'if [ -z "$p" ]; then',
  '  echo "PIAUDIT pi missing"',
  '  exit 0',
  'fi',
  'echo "PIAUDIT pi $p"',
  'login=$(login_path)',
  'raw=$(env PATH="${login:-$PATH}" "$p" --version 2>&1); code=$?',
  `first=$(printf '%s' "$raw" | head -n 1)`,
  // A file that is there but does not run is `missing` with the reason in
  // `error`, not `absent`: nothing can be installed into a pi that never starts.
  'if [ "$code" -ne 0 ] || [ -z "$first" ]; then',
  '  echo "PIAUDIT broken $first"',
  '  exit 0',
  'fi',
  'echo "PIAUDIT version $first"',
  'list=$(env PATH="${login:-$PATH}" "$p" list 2>/dev/null)',
  `src=$(printf '%s\\n' "$list" | sed -n 's/^[[:space:]]*//p' | grep -m1 -i 'pi-agents' || true)`,
  `dir=$(printf '%s\\n' "$list" | grep -m1 -E '^[[:space:]]+/[^[:space:]]*pi-agents[^[:space:]]*$' | tr -d '[:space:]' || true)`,
  'if [ -n "$src" ]; then',
  '  echo "PIAUDIT ext $src"',
  'fi',
  'if [ -n "$dir" ]; then',
  '  echo "PIAUDIT extdir $dir"',
  `  ver=$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$dir/package.json" 2>/dev/null | head -n 1)`,
  '  if [ -n "$ver" ]; then',
  '    echo "PIAUDIT extversion $ver"',
  '  fi',
  'fi',
].join('\n');

export interface ParsedPiAudit {
  piPath: string | null;
  version: string | null;
  extensionInstalled: boolean;
  extensionVersion: string | null;
  settingsPath: string | null;
  /** The `pi list` source line (`npm:pi-agents`), or the install directory when
   *  that is all the machine printed. `PiAudit.extension.source` comes from here. */
  extensionSource: string | null;
  /** Why pi is there but did not run, or null. The status union this project
   *  reports has no `broken`, so the reason travels in `error` instead. */
  broken: string | null;
}

/**
 * Reads the probe's output — or a person's own `pi list | grep -i pi-agents`.
 *
 * Two shapes, and which one is in play is decided once: if any line carries the
 * `PIAUDIT` sentinel, only sentinel lines are read and everything else on the
 * channel is ignored (a `pi --version` warning can mention `pi-agents` — a
 * regex hunting free text would read that as "installed"). Without the sentinel
 * the output is treated as a human's own read, where the first line naming
 * `pi-agents` *is* the evidence.
 */
export function parsePiAudit(stdout: string): ParsedPiAudit {
  const lines = stdout.split('\n').map((line) => line.trim());
  const sentinel = lines.some((line) => line.startsWith('PIAUDIT '));

  let home: string | null = null;
  let piPath: string | null = null;
  let version: string | null = null;
  let broken: string | null = null;
  let source: string | null = null;
  let dir: string | null = null;
  let extensionVersion: string | null = null;

  if (sentinel) {
    for (const line of lines) {
      const match = /^PIAUDIT ([a-z]+)(?: (.*))?$/.exec(line);
      if (!match) continue;
      const key = match[1]!;
      const value = (match[2] ?? '').trim();
      if (key === 'home' && value.startsWith('/')) home = value;
      else if (key === 'pi') {
        // `PIAUDIT pi missing` is the script saying "there is no pi here": it
        // carries no path, and a missing path is what the status is read from.
        if (value.startsWith('/')) piPath = value;
      } else if (key === 'version' && value) version = value;
      else if (key === 'broken') broken = value || 'pi is there but did not run';
      else if (key === 'ext' && value) source = value;
      else if (key === 'extdir' && value.startsWith('/')) dir = value;
      else if (key === 'extversion' && value) extensionVersion = value;
    }
  } else {
    // A human's read: `pi list`, `pi list | grep -i pi-agents`, `pi --version`.
    for (const line of lines) {
      const bare = line.trim();
      if (!bare) continue;
      // `pi-agents@1.2.3` is the only version form either shape has ever
      // printed; a `git:`/`https:` source can carry an `@` that is not one.
      const pinned = /(?:^|[/:@])pi-agents@([0-9][^\s]*)/.exec(bare);
      if (pinned && !extensionVersion) extensionVersion = pinned[1]!;
      if (!source && /pi-agents/i.test(bare) && !bare.startsWith('/')) {
        source = pinned ? bare.replace(/@[0-9][^\s]*/, '') : bare;
      }
      if (!dir && /^\/\S*pi-agents\S*$/.test(bare)) dir = bare;
      if (!piPath && /^\/\S*\/pi$/.test(bare)) piPath = bare;
      if (!version && /^[0-9]+\.[0-9]+\.[0-9]+[^\s]*$/.test(bare)) version = bare;
    }
  }

  const extensionInstalled = Boolean(source || dir);
  return {
    piPath,
    // A pi that could not be run has no version to report, even if `piPath`
    // names the file that failed.
    version: broken ? null : version,
    extensionInstalled,
    extensionVersion,
    // The user-scope settings file is where `pi list` reads what is installed,
    // so it is the honest path to show for "install it here".
    settingsPath: home ? `${home}/.pi/agent/settings.json` : null,
    extensionSource: source ?? dir,
    broken,
  };
}

/**
 * What the parsed probe means, as one of the two statuses a machine can be in on
 * its own.
 *
 * A pi that is there but does not run is `missing`, not `absent`: nothing can be
 * installed into a pi that never starts, and the installer would be run against
 * a program that cannot load it. Exported because that distinction is the one
 * this module exists for — an `absent` row is the only one with a button on it —
 * and it is pure, so a test can pin it without a machine.
 */
export function statusForParsed(parsed: ParsedPiAudit): PiAuditStatus {
  if (parsed.broken || !parsed.piPath) return 'missing';
  return parsed.extensionInstalled ? 'present' : 'absent';
}

const AUDIT_TTL_MS = 5 * 60_000;
const auditCache = new Map<string, { at: number; audit: PiAudit }>();

/** Drops one machine's cached answer, or every answer when called with none. */
export function invalidate(machineId?: string): void {
  if (machineId) auditCache.delete(machineId);
  else auditCache.clear();
}

/** One `hc exec` per machine, cached for [AUDIT_TTL_MS]. */
export async function auditMachine(machine: MachineRow): Promise<PiAudit> {
  const cached = auditCache.get(machine.id);
  if (cached && Date.now() - cached.at < AUDIT_TTL_MS) return cached.audit;

  const found = await runHcText(
    ['exec', ...(machine.hc_name ? ['--on', machine.hc_name] : []), '--', 'sh', '-c', PI_AUDIT_SCRIPT],
    30_000,
  );
  const checkedAt = Date.now();

  let audit: PiAudit;
  if (!found.ok) {
    // hc could not ask. Worded as its own fact: "cannot check" is not "not
    // installed", and only one of the two is fixed by installing something.
    audit = {
      machineId: machine.id,
      label: machine.label,
      hcName: machine.hc_name,
      status: 'unreachable',
      piPath: null,
      version: null,
      extension: null,
      settingsPath: null,
      checkedAt,
      error: found.error,
    };
  } else {
    const parsed = parsePiAudit(found.text);
    // A pi that is there but does not run is `missing`, not `absent`: nothing can
    // be installed into a pi that never starts, and the error below says which
    // of the two it is.
    const status = statusForParsed(parsed);
    audit = {
      machineId: machine.id,
      label: machine.label,
      hcName: machine.hc_name,
      status,
      piPath: parsed.piPath,
      version: parsed.version,
      extension:
        status === 'present'
          ? { source: parsed.extensionSource ?? 'npm:pi-agents', version: parsed.extensionVersion }
          : null,
      settingsPath: parsed.settingsPath,
      checkedAt,
      error:
        status === 'missing'
          ? parsed.broken
            ? `pi is there but does not run: ${parsed.broken}`
            : 'not found on PATH, ~/.local/bin or ~/.bun/bin'
          : null,
    };
  }

  auditCache.set(machine.id, { at: checkedAt, audit });
  return audit;
}

/** Every enabled machine, best effort: a machine that fails is a row, not a throw. */
export async function auditFleet(): Promise<PiAudit[]> {
  // Loaded here rather than at the top of the module: `parsePiAudit` is pure and
  // its test must be able to import this file without opening the cache
  // (`server/db.ts` migrates on import), and nothing else here needs the table.
  const { listMachines } = await import('./db');
  const machines = listMachines().filter((machine) => machine.enabled === 1);
  const audits = await Promise.all(
    machines.map(async (machine) => {
      try {
        return await auditMachine(machine);
      } catch (err) {
        // A bug in the join must not empty the list the UI reads.
        return {
          machineId: machine.id,
          label: machine.label,
          hcName: machine.hc_name,
          status: 'unreachable' as const,
          piPath: null,
          version: null,
          extension: null,
          settingsPath: null,
          checkedAt: Date.now(),
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }),
  );
  return audits;
}

/** The audit for one registry row by id, or null when nothing has that id. */
export async function auditMachineById(
  machineId: string,
): Promise<{ machine: MachineRow; audit: PiAudit } | null> {
  const { listMachines } = await import('./db');
  const machine = listMachines().find((candidate) => candidate.id === machineId);
  if (!machine) return null;
  return { machine, audit: await auditMachine(machine) };
}

/**
 * Only `pi-agents` can be installed from this app.
 *
 * The dashboard's button exists for one specific gap, so the source is not a
 * free-text field: an arbitrary `npm:`/`git:` source typed into a POST body
 * would be arbitrary code installed on a fleet machine, which is not what a
 * notice about sub-agents is for. A second package is a deliberate change to
 * this list, not a thing a request can ask for.
 */
export const ALLOWED_EXTENSION_SOURCES: readonly string[] = ['npm:pi-agents'];

export function isAllowedExtensionSource(source: string): boolean {
  return ALLOWED_EXTENSION_SOURCES.includes(source);
}

export interface InstallResult {
  ok: boolean;
  /** The command's own exit code; null when it was refused and never ran. */
  exitCode: number | null;
  /** stdout and stderr, verbatim and in that order. */
  output: string;
}

/**
 * Runs `pi install <source>` on that machine, once, on an explicit press.
 *
 * Through the machine's own login PATH (`LOGIN_PATH_FN`) — hc's environment has
 * neither `~/.local/bin` nor nvm's node, and `pi install` is a program, not a
 * file read, so a bash login shell on a Mac answers "command not found" for a pi
 * the audit just ran. The output is returned exactly as it came: the whole point
 * of the button is to show what the machine said, not a summary of it.
 *
 * hc's own timeout is raised to 300 s because this command downloads a package;
 * the default 60 s would report a slow npm as a failure.
 */
export async function installExtension(machineId: string, source: string): Promise<InstallResult> {
  if (!isAllowedExtensionSource(source)) {
    return {
      ok: false,
      exitCode: null,
      output: `refused: ${source} is not an allowed source (${ALLOWED_EXTENSION_SOURCES.join(', ')})`,
    };
  }

  const found = await auditMachineById(machineId);
  if (!found) return { ok: false, exitCode: null, output: `unknown machine ${machineId}` };

  // Installed through the machine's own login PATH, not `bash -lc`: on a Mac
  // that is zsh, `pi` lives in `~/.local/bin` and its `node` in nvm, so a bash
  // login shell answers "command not found" for a pi the audit just ran.
  const quoted = `'${source.replace(/'/g, `'\\''`)}'`;
  const run = await runHcCapture(
    [
      'exec',
      ...(found.machine.hc_name ? ['--on', found.machine.hc_name] : []),
      '--timeout',
      '300',
      '--',
      'sh',
      '-c',
      `${LOGIN_PATH_FN}\nlogin=$(login_path)\nexec env PATH="\${login:-$PATH}" pi install ${quoted}`,
    ],
    320_000,
  );

  // The next read must not answer with the pre-install audit.
  invalidate(machineId);
  return { ok: run.exitCode === 0, exitCode: run.exitCode, output: run.output };
}

/**
 * `hc <args>`, keeping stdout *and* stderr whatever the exit code.
 *
 * `runHcText` in `fleet/hc.ts` cannot serve here: on a non-zero exit it returns
 * the failure as an error string and drops stdout, and this button's whole job
 * is to show what the far side wrote — a failed install says why on the stream
 * that a summary would throw away.
 */
async function runHcCapture(
  args: string[],
  timeoutMs: number,
): Promise<{ exitCode: number | null; output: string }> {
  let proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
  try {
    proc = Bun.spawn([HC_BIN, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  } catch (err) {
    return { exitCode: null, output: err instanceof Error ? err.message : String(err) };
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      /* already gone */
    }
  }, timeoutMs);
  timer.unref?.();

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);

  const output = [stdout, stderr].filter((part) => part.length > 0).join('');
  if (timedOut) {
    return {
      exitCode: null,
      output: `${output}${output && !output.endsWith('\n') ? '\n' : ''}hc did not answer within ${Math.round(timeoutMs / 1000)} s`,
    };
  }
  return { exitCode, output };
}

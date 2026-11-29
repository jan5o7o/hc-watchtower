// What a gateway knows about its fleet before it has spoken to the core.
//
// The rule this file pins is a public-release one: a fresh boot must not invent
// an operator's fleet. With nothing declared, a gateway derives **exactly one**
// machine — the host it is running on — and with a registry that was declared but
// says nothing, it refuses to boot rather than quietly substituting a different
// world. Both halves are tested through `resolveMachineRegistry`, which is pure
// (the env value and the data directory go in, the decision comes out) so no test
// here has to point anything at a live instance.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';

import { MACHINES, localMachine, resolveMachineRegistry, retireStreamSocket } from './config';

/**
 * A directory of this run's own, inside the scratch cache `tests/preload.ts`
 * made — never `/tmp` (Android's) and never the live data dir.
 */
const scratchRoot = process.env.WATCHTOWER_DATA ?? process.env.XDG_CACHE_HOME ?? process.env.HOME ?? '.';
const dirs: string[] = [];

function emptyDir(): string {
  const dir = mkdtempSync(join(scratchRoot, 'config-test-'));
  dirs.push(dir);
  return dir;
}

/** One row a real operator would declare. */
const OPERATOR_ROW = {
  id: 'buildbox',
  label: 'buildbox (the machine in the cupboard)',
  target: 'buildbox.lan',
  host_kind: 'hc' as const,
  hc: 'buildbox',
  store_id: 'buildbox',
  session: null,
  notes: null,
};

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('a gateway with no registry at all', () => {
  test('derives exactly one machine, and it is the host it runs on', () => {
    const read = resolveMachineRegistry({ env: '', dataDir: emptyDir() });

    expect(read.fatal).toBeUndefined();
    expect(read.from).toBe('derived');
    expect(read.seeds).toEqual([localMachine()]);
    // Spelled out, because every field here is a decision: no ssh target (the
    // core dials it), no board id, no notes.
    expect(read.seeds).toEqual([
      {
        id: 'local',
        label: hostname(),
        target: null,
        host_kind: 'hc',
        hc: null,
        store_id: null,
        session: null,
        notes: null,
      },
    ]);
  });

  test('a registry file that does not exist is the same answer, not an older fleet', () => {
    const dir = emptyDir();
    const read = resolveMachineRegistry({ env: join(dir, 'machines.json'), dataDir: dir });

    expect(read.fatal).toBeUndefined();
    expect(read.from).toBe('derived');
    expect(read.seeds).toEqual([localMachine()]);
    // A path the operator named is worth one boot line, because a file they
    // expected to be read and that is not there is otherwise invisible.
    expect(read.note).toContain('does not exist yet');
  });

  test('the module’s own MACHINES is never empty — a gateway always has itself', () => {
    expect(MACHINES.length).toBeGreaterThan(0);
    expect(MACHINES.some((machine) => machine.id === 'local')).toBe(true);
  });
});

describe('a registry that was declared and is empty', () => {
  test('an empty JSON value refuses the boot and names the one-line fix', () => {
    const read = resolveMachineRegistry({ env: '[]', dataDir: emptyDir() });

    expect(read.fatal).toContain('WATCHTOWER_MACHINES is an empty array of machines');
    expect(read.fatal).toContain('derives this host as its only machine');
    // Even a caller that ignores `fatal` gets the honest single machine, never a
    // fleet of zero and never a seed.
    expect(read.seeds).toEqual([localMachine()]);
  });

  test('an empty machines.json refuses the boot too, naming the file', () => {
    const dir = emptyDir();
    const path = join(dir, 'machines.json');
    writeFileSync(path, '[]\n');
    const read = resolveMachineRegistry({ env: path, dataDir: dir });

    expect(read.fatal).toContain(`${path} is an empty array of machines`);
    expect(read.fatal).toContain('derives this host as its only machine');
    expect(read.seeds).toEqual([localMachine()]);
  });

  test('the default path is the same rule — an empty file there is a refusal', () => {
    const dir = emptyDir();
    writeFileSync(join(dir, 'machines.json'), '[]');
    // No env value: the default path is `<data>/machines.json`.
    expect(resolveMachineRegistry({ env: '', dataDir: dir }).fatal).toContain('is an empty array of machines');
  });
});

describe('a registry that parses', () => {
  test('is obeyed as written', () => {
    const dir = emptyDir();
    const path = join(dir, 'machines.json');
    writeFileSync(path, JSON.stringify([OPERATOR_ROW]));
    const read = resolveMachineRegistry({ env: path, dataDir: dir });

    expect(read.fatal).toBeUndefined();
    expect(read.from).toBe('registry');
    expect(read.source).toBe(path);
    expect(read.seeds).toEqual([OPERATOR_ROW]);
  });

  test('the rows as JSON in the environment are equally real', () => {
    const read = resolveMachineRegistry({ env: JSON.stringify([OPERATOR_ROW]), dataDir: emptyDir() });

    expect(read.from).toBe('registry');
    expect(read.source).toBe('WATCHTOWER_MACHINES');
    expect(read.seeds).toEqual([OPERATOR_ROW]);
  });

  test('a row with no store_id is "no board id", not some other name', () => {
    const { store_id: _dropped, ...row } = OPERATOR_ROW;
    const read = resolveMachineRegistry({ env: JSON.stringify([row]), dataDir: emptyDir() });

    expect(read.from).toBe('registry');
    expect(read.seeds[0]?.store_id).toBeNull();
    expect(read.seeds[0]?.id).toBe('buildbox');
  });

  test('a registry that exists but cannot be read is a refusal, not a silent fleet of one', () => {
    const dir = emptyDir();
    const path = join(dir, 'machines.json');
    writeFileSync(path, '{"machines": ');
    const read = resolveMachineRegistry({ env: path, dataDir: dir });

    expect(read.fatal).toContain(`${path} is not valid JSON`);
    expect(read.fatal).toContain('derives this host as its only machine');
  });

  test('a JSON value that is not a list of machines falls back to the file, and bothers neither with a fleet', () => {
    // `{"machines": []}` names no file this process owns, so the file beside the
    // cache is still read — and there is none, so this host is the answer.
    const read = resolveMachineRegistry({ env: '{"machines": []}', dataDir: emptyDir() });

    expect(read.fatal).toBeUndefined();
    expect(read.from).toBe('derived');
    expect(read.note).toContain('is not a JSON array of machines');
  });
});


describe('retireStreamSocket', () => {
  test('removes the socket the retired bridge left, even while its old listener is still up', async () => {
    const dir = emptyDir();
    const path = join(dir, 'stream.sock');
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    expect(lstatSync(path).isSocket()).toBe(true);

    expect(retireStreamSocket(dir)).toBe(true);
    expect(existsSync(path)).toBe(false);

    // The old process's bound inode is not the path any more; closing it is the
    // test's own cleanup, not the gateway's job.
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test('is the ordinary answer on a second boot, and says so without failing', () => {
    const dir = emptyDir();
    expect(retireStreamSocket(dir)).toBe(false);
  });

  test('never deletes a regular file that happens to carry the old name', () => {
    const dir = emptyDir();
    const path = join(dir, 'stream.sock');
    writeFileSync(path, 'somebody else\n');

    expect(retireStreamSocket(dir)).toBe(false);
    expect(existsSync(path)).toBe(true);
  });
});

describe('isLoopbackHost', () => {
  test('the three spellings that mean loopback, and nothing else', async () => {
    const { isLoopbackHost } = await import('./config');
    for (const host of ['127.0.0.1', 'localhost', '::1', '[::1]', ' 127.0.0.1 ', '0:0:0:0:0:0:0:1']) {
      expect({ host, loopback: isLoopbackHost(host) }).toEqual({ host, loopback: true });
    }
    // `0.0.0.0` is every interface, which is the case the boot guard is for.
    for (const host of ['0.0.0.0', '::', '100.64.0.1', '192.168.1.10', 'example.com', '']) {
      expect({ host, loopback: isLoopbackHost(host) }).toEqual({ host, loopback: false });
    }
  });
});

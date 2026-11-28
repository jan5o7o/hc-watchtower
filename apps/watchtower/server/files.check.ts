#!/usr/bin/env bun
// Path-resolution test for server/files.ts — the workspace boundary.
//
//   bun run test:files
//
// The property under test is not "does realpath work" but the *order*: a request
// that escapes the workspace must be refused as "outside" even when the target
// does not exist. Before the fix it read "no such file", which made "you may
// not" indistinguishable from "it is not there" — and the same escaping request
// answered differently depending on whether the target happened to exist.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveLocalAsync } from './files';

let failures = 0;
function check(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : ` — got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`}`);
}
const outside = (r: unknown): boolean =>
  typeof (r as { error?: unknown })?.error === 'string' &&
  (r as { error: string }).error.includes('outside the session workspace');

const base = mkdtempSync(join(tmpdir(), 'watchtower-files-'));
const root = join(base, 'root');
const away = join(base, 'outside');
mkdirSync(root);
mkdirSync(away);
writeFileSync(join(root, 'inside.txt'), 'x');
writeFileSync(join(away, 'secret.txt'), 'y');
symlinkSync(away, join(root, 'link'));

// realpath the fixtures too: on macOS `tmpdir()` is itself a symlink (/tmp →
// /private/tmp), and every returned path is canonical.
const realRoot = realpathSync(root);
const realAway = realpathSync(away);

try {
  console.log('existing paths resolve:');
  const a = await resolveLocalAsync(root, 'inside.txt', 'file');
  check('relative file under root', (a as { path?: string }).path, join(realRoot, 'inside.txt'));
  const b = await resolveLocalAsync(root, '.', 'directory');
  check('`.` is the root', (b as { path?: string }).path, realRoot);

  console.log('absent paths tracked by `what`:');
  check('missing file', (await resolveLocalAsync(root, 'nope.txt', 'file') as { error?: string }).error, 'no such file');
  check('missing directory', (await resolveLocalAsync(root, 'sub/nope', 'directory') as { error?: string }).error, 'no such directory');

  console.log('escapes are "outside", whether or not the target exists:');
  check('relative escape that exists', outside(await resolveLocalAsync(root, '../outside/secret.txt', 'file')), true);
  check('relative escape that does NOT exist', outside(await resolveLocalAsync(root, '../outside/nope.txt', 'file')), true);
  check('absolute escape that exists', outside(await resolveLocalAsync(root, join(away, 'secret.txt'), 'file')), true);
  check('absolute escape that does not exist', outside(await resolveLocalAsync(root, join(away, 'nope.txt'), 'file')), true);
  check('symlink escape itself', outside(await resolveLocalAsync(root, 'link', 'directory')), true);
  check('symlink escape with a missing tail', outside(await resolveLocalAsync(root, 'link/nope.txt', 'file')), true);

  console.log('`~` is expanded, not treated as a literal directory:');
  check('~/… escapes a tmp workspace', outside(await resolveLocalAsync(root, '~/anything', 'file')), true);
  check('bare ~ escapes too', outside(await resolveLocalAsync(root, '~', 'directory')), true);

  // The guard the whole file exists for: an in-root symlink to an existing
  // outside directory is still refused (this is the "resolving, not
  // prefix-matching" property the header comment claims).
  check('in-root symlink to outside is refused', outside(await resolveLocalAsync(root, 'link/secret.txt', 'file')), true);
  assert.ok(realAway.length > 0, 'sanity: fixture created');
} finally {
  rmSync(base, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);

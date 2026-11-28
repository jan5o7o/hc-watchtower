// Two copies of the machine-id rule, pinned against each other.
//
// `server/registerMachine.ts` is the authority — it is what the registry row is
// written from — and `src/lib/machineSlug.ts` exists only so the register form
// can prefill the board-id field with what will actually be written. The gateway
// ships as a flat tarball without `src/`, so neither can import the other; this
// test is the join. A drift here is a form promising an id the server ignores.
import { describe, expect, it } from 'bun:test';

import { machineSlug as serverSlug } from '../../server/registerMachine';
import { machineSlug } from './machineSlug';

const CORPUS = [
  'machine-b',
  'machine-b-hc',
  'machine-c',
  'Mac Book Air',
  'deploy@machine-b',
  '  padded  ',
  'UPPER',
  'a_b_c',
  '---',
  '',
  `${'x'.repeat(40)}-tail`,
];

describe('machine slug', () => {
  it('is the same rule in the form and in the registry writer', () => {
    for (const name of CORPUS) expect(machineSlug(name)).toBe(serverSlug(name));
  });

  it('is shaped like an id the board accepts', () => {
    for (const name of CORPUS) {
      const id = machineSlug(name);
      if (!id) continue;
      expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
      expect(id).not.toContain('--');
    }
  });
});

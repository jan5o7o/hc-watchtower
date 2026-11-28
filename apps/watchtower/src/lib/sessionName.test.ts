// The name a session is created with, pinned in both places it is derived.
//
// `server/sessions/name.ts` is the authority (it is what hc is told) and
// `src/lib/sessionName.ts` is the copy the form uses to *show* the result while
// the name is being typed. Two copies are one change away from disagreeing
// silently — the form would then promise a name the gateway does not use — so
// the parity check below runs the same corpus through both.
import { describe, expect, it } from 'bun:test';

import { sessionSlug as serverSlug, sessionTitle, terminalName } from '../../server/sessions/name';
import { ASSIGNED_NAME_SHAPE, nameHint, sessionSlug } from './sessionName';

describe('session name → hc terminal name', () => {
  it('keeps spaces out of the identifier and keeps the words', () => {
    expect(sessionSlug('fix the login redirect')).toBe('fix-the-login-redirect');
    expect(sessionSlug('  padded  phrase  ')).toBe('padded-phrase');
  });

  it('slugifies the characters hc refuses', () => {
    expect(sessionSlug('Fix: login/redirect.')).toBe('fix-login-redirect');
    expect(sessionSlug('café öffnen')).toBe('caf-ffnen');
    expect(sessionSlug('a  b')).toBe('a-b');
  });

  it('never starts with a non-letter and never ends with a separator', () => {
    expect(sessionSlug('2fa setup')).toBe('fa-setup');
    expect(sessionSlug('refactor auth ')).toBe('refactor-auth');
    expect(sessionSlug('_-name-_')).toBe('name');
  });

  it('fits hc’s 32 character limit', () => {
    expect(sessionSlug('x'.repeat(80))).toHaveLength(32);
    expect(sessionSlug('the quick brown fox jumps over the lazy dog')).toHaveLength(32);
  });

  it('says the gateway decides when a name is pure punctuation', () => {
    // The gateway's fallback carries a timestamp (`watchtower-xxxxxx`), so the
    // form cannot preview it and shows nothing rather than a guess.
    expect(sessionSlug('***')).toBe('watchtower-…');
    expect(nameHint('***')).toBe(ASSIGNED_NAME_SHAPE);
  });

  it('agrees with the gateway for the same input', () => {
    const corpus = [
      'fix the login redirect',
      'Space Test Two Words',
      'refactor-auth',
      'hC Watchtower Dev',
      'on creating new session, allow space in name',
      'café',
      '2fa setup',
      '  ',
      '   ',
      'a/b/c',
      'x'.repeat(64),
      'the quick brown fox jumps over the lazy dog',
      'term-hc-watchtower-dev',
      '日本 語',
      '***',
    ];
    for (const name of corpus) {
      const theirs = serverSlug(name);
      // Only the timestamped fallback is allowed to differ, and only by its
      // suffix — everything else must be the same string.
      if (theirs.startsWith('watchtower-')) {
        expect(sessionSlug(name)).toMatch(/^watchtower-/);
      } else {
        expect(sessionSlug(name)).toBe(theirs);
      }
    }
  });

  it('keeps the phrase a person typed, minus the stray whitespace', () => {
    expect(sessionTitle('  fix   the login redirect ')).toBe('fix the login redirect');
    expect(sessionTitle('   ')).toBe('');
  });
});

describe('the name hc is given', () => {
  // The identifier is assigned, not derived: the row's own number and a random
  // tag. These assertions are hc's rules, not taste — `hc run --name` refuses
  // anything outside `[a-z][a-z0-9_-]{0,31}`.
  it('is wt-<row>-<tag>, inside hc\u2019s charset and length', () => {
    expect(terminalName(22, 'e3w3')).toBe('wt-22-e3w3');
    for (const [seq, tag] of [
      [1, 'aaaa'],
      [22, 'e3w3'],
      [999999, 'z9z9'],
      [0, '0000'],
    ] as const) {
      const name = terminalName(seq, tag);
      expect(name).toMatch(/^[a-z][a-z0-9_-]{0,31}$/);
      expect(name.length).toBeLessThanOrEqual(32);
      expect(name.startsWith('wt-')).toBe(true);
    }
  });

  it('never lets a caller drop the slug of a title into it', () => {
    // The whole point: a title cannot make two sessions one name. `tag` is
    // cleaned to the charset, so even a garbage tag is a legal name.
    expect(terminalName(7, 'A/B C')).toBe('wt-7-abc');
    expect(terminalName(7, '')).toBe('wt-7');
  });

  it('says nothing about a name that has not been typed yet', () => {
    expect(nameHint('')).toBeNull();
    expect(nameHint('   ')).toBeNull();
    expect(nameHint('Fix the login redirect')).toBe(ASSIGNED_NAME_SHAPE);
  });
});

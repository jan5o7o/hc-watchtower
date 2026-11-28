import { describe, expect, test } from 'bun:test';
import {
  CHORD_KEYS,
  NO_MODIFIERS,
  SPECIAL_KEYS,
  applyModifiers,
  armLabel,
  chordLabel,
  controlCode,
  isDrag,
  isTyping,
  isChordEcho,
  keyBytes,
  modifierParam,
  scrollLeftFor,
} from './keys';

describe('controlCode', () => {
  test('ctrl+a..z is the letter minus 0x40, in either case', () => {
    expect(controlCode('c')).toBe('\x03');
    expect(controlCode('C')).toBe('\x03');
    expect(controlCode('a')).toBe('\x01');
    expect(controlCode('z')).toBe('\x1a');
    expect(controlCode('d')).toBe('\x04');
  });

  test('the punctuation controls follow the same subtraction', () => {
    expect(controlCode('@')).toBe('\x00');
    expect(controlCode('[')).toBe('\x1b');
    expect(controlCode('\\')).toBe('\x1c');
    expect(controlCode(']')).toBe('\x1d');
    expect(controlCode('^')).toBe('\x1e');
    expect(controlCode('_')).toBe('\x1f');
  });

  test('the two that do not subtract are named', () => {
    expect(controlCode('?')).toBe('\x7f');
    expect(controlCode(' ')).toBe('\x00');
  });

  test('a character with no control meaning is null, not a guess', () => {
    expect(controlCode('1')).toBeNull();
    expect(controlCode('#')).toBeNull();
    expect(controlCode('é')).toBeNull();
    expect(controlCode('')).toBeNull();
    expect(controlCode('cc')).toBeNull();
  });
});

describe('applyModifiers', () => {
  test('untouched when nothing is armed', () => {
    expect(applyModifiers('c', NO_MODIFIERS)).toBe('c');
    expect(applyModifiers('\x1b[A', NO_MODIFIERS)).toBe('\x1b[A');
  });

  test('ctrl turns the typed letter into the control byte', () => {
    expect(applyModifiers('c', { ctrl: true, alt: false })).toBe('\x03');
    expect(applyModifiers('R', { ctrl: true, alt: false })).toBe('\x12');
    expect(applyModifiers('[', { ctrl: true, alt: false })).toBe('\x1b');
  });

  test('alt is an escape prefix, and both is both', () => {
    expect(applyModifiers('b', { ctrl: false, alt: true })).toBe('\x1bb');
    expect(applyModifiers('b', { ctrl: true, alt: true })).toBe('\x1b\x02');
  });

  test('a control byte passes through: ctrl must not change Enter or Backspace', () => {
    expect(applyModifiers('\r', { ctrl: true, alt: false })).toBe('\r');
    expect(applyModifiers('\x7f', { ctrl: true, alt: false })).toBe('\x7f');
    expect(applyModifiers('\x1b', { ctrl: true, alt: false })).toBe('\x1b');
    expect(applyModifiers('\t', { ctrl: true, alt: false })).toBe('\t');
  });

  test('a paste is a paste: multi-character input is never rewritten', () => {
    expect(applyModifiers('src/lib/keys.ts', { ctrl: true, alt: true })).toBe('src/lib/keys.ts');
    expect(applyModifiers('\x1b[A', { ctrl: true, alt: false })).toBe('\x1b[A');
  });

  test('a printable character with no control meaning is sent as itself', () => {
    expect(applyModifiers('1', { ctrl: true, alt: false })).toBe('1');
  });

  test('empty input stays empty', () => {
    expect(applyModifiers('', { ctrl: true, alt: true })).toBe('');
  });
});

describe('the key row', () => {
  test('interrupt is one tap and comes first', () => {
    expect(SPECIAL_KEYS[0].id).toBe('ctrl-c');
    expect(keyBytes(SPECIAL_KEYS[0], false)).toBe('\x03');
  });

  test('escape and tab are the bytes a shell reads', () => {
    const esc = SPECIAL_KEYS.find((k) => k.id === 'escape')!;
    const tab = SPECIAL_KEYS.find((k) => k.id === 'tab')!;
    expect(keyBytes(esc, false)).toBe('\x1b');
    expect(keyBytes(tab, false)).toBe('\t');
  });

  test('arrows follow the cursor-key mode the terminal is in', () => {
    const up = SPECIAL_KEYS.find((k) => k.id === 'up')!;
    const left = SPECIAL_KEYS.find((k) => k.id === 'left')!;
    expect(keyBytes(up, false)).toBe('\x1b[A');
    expect(keyBytes(up, true)).toBe('\x1bOA');
    expect(keyBytes(left, false)).toBe('\x1b[D');
    expect(keyBytes(left, true)).toBe('\x1bOD');
  });

  test('home and end have both spellings too', () => {
    const home = SPECIAL_KEYS.find((k) => k.id === 'home')!;
    const end = SPECIAL_KEYS.find((k) => k.id === 'end')!;
    expect(keyBytes(home, false)).toBe('\x1b[H');
    expect(keyBytes(home, true)).toBe('\x1bOH');
    expect(keyBytes(end, false)).toBe('\x1b[F');
    expect(keyBytes(end, true)).toBe('\x1bOF');
  });

  test('the tilde keys are spelled CSI n ~', () => {
    const pick = (id: string) => keyBytes(SPECIAL_KEYS.find((k) => k.id === id)!, false);
    expect(pick('pgup')).toBe('\x1b[5~');
    expect(pick('pgdn')).toBe('\x1b[6~');
    expect(pick('delete')).toBe('\x1b[3~');
  });

  test('shift+tab and the readline control keys', () => {
    const pick = (id: string) => keyBytes(SPECIAL_KEYS.find((k) => k.id === id)!, false);
    expect(pick('btab')).toBe('\x1b[Z');
    expect(pick('ctrl-d')).toBe('\x04');
    expect(pick('ctrl-l')).toBe('\x0c');
    expect(pick('ctrl-r')).toBe('\x12');
  });

  test('every chip has a label and something to say about itself', () => {
    for (const key of SPECIAL_KEYS) {
      expect(key.label.length).toBeGreaterThan(0);
      expect(key.title.length).toBeGreaterThan(0);
      expect(key.data.length).toBeGreaterThan(0);
    }
    expect(new Set(SPECIAL_KEYS.map((k) => k.id)).size).toBe(SPECIAL_KEYS.length);
  });
});

describe('a chip with a modifier armed', () => {
  const key = (id: string) => SPECIAL_KEYS.find((k) => k.id === id)!;
  const ctrl = { ctrl: true, alt: false };
  const alt = { ctrl: false, alt: true };
  const both = { ctrl: true, alt: true };

  test('the modifier parameter is 1 + shift 1, alt 2, ctrl 4', () => {
    expect(modifierParam(NO_MODIFIERS)).toBe(1);
    expect(modifierParam(ctrl)).toBe(5);
    expect(modifierParam(alt)).toBe(3);
    expect(modifierParam(both)).toBe(7);
  });

  test('a cursor key takes the modifier in its own parameter, not as a prefix', () => {
    expect(keyBytes(key('up'), false, ctrl)).toBe('\x1b[1;5A');
    expect(keyBytes(key('up'), false, alt)).toBe('\x1b[1;3A');
    expect(keyBytes(key('left'), false, both)).toBe('\x1b[1;7D');
    expect(keyBytes(key('end'), false, ctrl)).toBe('\x1b[1;5F');
  });

  test('the modified spelling wins over application cursor keys', () => {
    // A terminal in DECCKM answers `OA` for a bare arrow; with a modifier the
    // answer is `CSI 1;nA` either way, which is why this is not `O`-prefixed.
    expect(keyBytes(key('up'), true, ctrl)).toBe('\x1b[1;5A');
  });

  test('a tilde key carries the modifier after its number', () => {
    expect(keyBytes(key('pgup'), false, ctrl)).toBe('\x1b[5;5~');
    expect(keyBytes(key('pgdn'), false, alt)).toBe('\x1b[6;3~');
    expect(keyBytes(key('delete'), false, ctrl)).toBe('\x1b[3;5~');
  });

  test('a key with nothing to modify falls through to the control-byte rules', () => {
    // Esc, Tab and the ^C/^D/^L/^R chips are already control bytes: ctrl cannot
    // turn them into anything else, and alt has no prefix form for them.
    expect(keyBytes(key('ctrl-c'), false, ctrl)).toBe('\x03');
    expect(keyBytes(key('escape'), false, ctrl)).toBe('\x1b');
    expect(keyBytes(key('tab'), false, alt)).toBe('\t');
    expect(keyBytes(key('btab'), false, alt)).toBe('\x1b[Z');
  });
});

describe('isChordEcho', () => {
  test('the same single character just after a chord is the keyboard echoing it', () => {
    expect(isChordEcho('c', 'c', 1000, 1040)).toBe(true);
    expect(isChordEcho('c', 'c', 1000, 1150)).toBe(true);
  });

  test('anything else is real typing', () => {
    expect(isChordEcho('c', 'c', 1000, 1200)).toBe(false);
    expect(isChordEcho('d', 'c', 1000, 1020)).toBe(false);
    expect(isChordEcho('cc', 'c', 1000, 1020)).toBe(false);
    expect(isChordEcho('c', null, 1000, 1010)).toBe(false);
    expect(isChordEcho('', 'c', 1000, 1010)).toBe(false);
  });
});

describe('the chord strip', () => {
  test('every letter a modifier can be applied to is there', () => {
    for (const letter of 'abcdefghijklmnopqrstuvwxyz') expect(CHORD_KEYS).toContain(letter);
  });

  test('no chip offers a chord that does nothing', () => {
    // The strip is exactly the characters with a control meaning, so ctrl+chip is
    // never a keystroke that silently sends the plain character.
    for (const key of CHORD_KEYS) {
      expect(controlCode(key)).not.toBeNull();
      expect(applyModifiers(key, { ctrl: true, alt: false }).length).toBe(1);
    }
    expect(new Set(CHORD_KEYS).size).toBe(CHORD_KEYS.length);
  });

  test('the chord a chip would send', () => {
    expect(applyModifiers('c', { ctrl: true, alt: false })).toBe('\x03');
    expect(applyModifiers('b', { ctrl: false, alt: true })).toBe('\x1bb');
    expect(applyModifiers('b', { ctrl: true, alt: true })).toBe('\x1b\x02');
    expect(applyModifiers(' ', { ctrl: true, alt: false })).toBe('\x00');
    expect(applyModifiers('[', { ctrl: true, alt: false })).toBe('\x1b');
  });

  test('a title says the chord, in the words a person would use', () => {
    expect(chordLabel('c', { ctrl: true, alt: false })).toBe('ctrl+c');
    expect(chordLabel('c', { ctrl: false, alt: true })).toBe('alt+c');
    expect(chordLabel('c', { ctrl: true, alt: true })).toBe('ctrl+alt+c');
    expect(chordLabel(' ', { ctrl: true, alt: false })).toBe('ctrl+space');
    expect(chordLabel('c', NO_MODIFIERS)).toBe('c');
  });
});

describe('the sideways scroll', () => {
  test('a press is a drag only past the slop', () => {
    expect(isDrag(0, 0)).toBe(false);
    expect(isDrag(4, 3)).toBe(false);
    expect(isDrag(9, 0)).toBe(true);
    expect(isDrag(0, -9)).toBe(true);
    expect(isDrag(-40, 0)).toBe(true);
  });

  test('dragging left shows what is on the right', () => {
    expect(scrollLeftFor(0, 200, 160)).toBe(40);
    expect(scrollLeftFor(40, 200, 300)).toBe(-60);
    expect(scrollLeftFor(120, 100, 100)).toBe(120);
  });
});

describe('isTyping', () => {
  test('text, control bytes and IME compositions are typing', () => {
    expect(isTyping('c')).toBe(true);
    expect(isTyping('\r')).toBe(true);
    expect(isTyping('\x7f')).toBe(true);
    expect(isTyping('\x03')).toBe(true);
    expect(isTyping('pasted words')).toBe(true);
  });

  test('cursor keys are typing in both cursor-key modes', () => {
    expect(isTyping('\x1b[A')).toBe(true);
    expect(isTyping('\x1b[1;5A')).toBe(true);
    expect(isTyping('\x1bOA')).toBe(true);
    expect(isTyping('\x1b[H')).toBe(true);
    expect(isTyping('\x1b[3~')).toBe(true);
    expect(isTyping('\x1b[5;5~')).toBe(true);
  });

  test('alt plus a character is an escape prefix, and is typing', () => {
    expect(isTyping('\x1bb')).toBe(true);
    expect(isTyping('\x1b\x02')).toBe(true);
  });

  test('every shape of answer to a program is not typing', () => {
    // Focus reporting (pi enables mode 1004).
    expect(isTyping('\x1b[I')).toBe(false);
    expect(isTyping('\x1b[O')).toBe(false);
    // Cursor position, device attributes, mode report, kitty keyboard flags.
    expect(isTyping('\x1b[12;40R')).toBe(false);
    expect(isTyping('\x1b[?62;c')).toBe(false);
    expect(isTyping('\x1b[>0;276;0c')).toBe(false);
    expect(isTyping('\x1b[?2026;2$y')).toBe(false);
    expect(isTyping('\x1b[?0u')).toBe(false);
    // OSC and DCS replies (colour, XTVERSION).
    expect(isTyping('\x1b]10;rgb:ffff/ffff/ffff\x07')).toBe(false);
    expect(isTyping('\x1bP>|XTerm(370)\x1b\\')).toBe(false);
    // And nothing at all.
    expect(isTyping('')).toBe(false);
  });

  test('the unsafe direction is a keystroke, never a report', () => {
    // An unknown ESC sequence leaves the modifier armed: a chord that needs one
    // more tap is a nuisance, a chord that silently went out without its
    // modifier is a keystroke nobody asked for.
    expect(isTyping('c')).toBe(true);
  });
});

describe('armLabel', () => {
  test('says which modifier is armed, and nothing when none is', () => {
    expect(armLabel(NO_MODIFIERS)).toBeNull();
    expect(armLabel({ ctrl: true, alt: false })).toBe('ctrl armed');
    expect(armLabel({ ctrl: false, alt: true })).toBe('alt armed');
    expect(armLabel({ ctrl: true, alt: true })).toBe('ctrl+alt armed');
  });
});

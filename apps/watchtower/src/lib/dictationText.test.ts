import { describe, expect, test } from 'bun:test';
import { appendDictation, dictationInto } from './dictationText';

describe('dictation lands in the composer', () => {
  test('after what is typed, on exactly one space', () => {
    expect(appendDictation('', 'hello there')).toBe('hello there');
    expect(appendDictation('fix the board', 'then ship it')).toBe('fix the board then ship it');
    expect(appendDictation('fix the board   ', 'then ship it')).toBe('fix the board then ship it');
  });

  test('dictating twice is not a double space', () => {
    const once = appendDictation('', 'one');
    expect(appendDictation(once, 'two')).toBe('one two');
  });

  test('silence changes nothing', () => {
    expect(appendDictation('kept', '   ')).toBe('kept');
    expect(appendDictation('kept', '')).toBe('kept');
    expect(appendDictation('', '')).toBe('');
  });

  test('the transcript itself is tightened, not reformatted', () => {
    expect(appendDictation('', '  So,  my   fellow Americans ')).toBe('So,  my   fellow Americans');
  });
});

describe('a card field is the one the microphone was tapped beside', () => {
  const draft = { title: 'ship it', brief: '', acceptance: 'bun test', branch: '', blockedReason: '' };

  test('the phrase lands in that field and nowhere else', () => {
    expect(dictationInto(draft, 'brief', 'do not touch deploy')).toEqual({
      ...draft,
      brief: 'do not touch deploy',
    });
    expect(dictationInto(draft, 'title', 'today').title).toBe('ship it today');
  });

  test('silence returns the same draft, not an equal one', () => {
    expect(dictationInto(draft, 'brief', '   ')).toBe(draft);
  });

  test('a field dictation cannot write to is left alone', () => {
    const odd = { title: 'x', count: 3 } as unknown as Record<string, string>;
    expect(dictationInto(odd, 'count', 'two')).toBe(odd);
  });
});

import { describe, expect, test } from 'bun:test';
import { sessionModelLabel } from './sessionModel';

describe('sessionModelLabel', () => {
  test('joins provider and model', () => {
    expect(sessionModelLabel({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' })).toBe(
      'commandcode/deepseek/deepseek-v4.1-flash',
    );
  });

  test('does not repeat a provider the model id already carries', () => {
    expect(sessionModelLabel({ provider: 'openrouter', model: 'openrouter/free' })).toBe('openrouter/free');
  });

  test('says the half it knows instead of inventing the other', () => {
    expect(sessionModelLabel({ provider: 'nvidia', model: null })).toBe('nvidia');
    expect(sessionModelLabel({ provider: null, model: 'some/model' })).toBe('some/model');
  });

  test('nothing when there is nothing to say', () => {
    expect(sessionModelLabel(null)).toBeNull();
    expect(sessionModelLabel(undefined)).toBeNull();
    expect(sessionModelLabel({ provider: '  ', model: '' })).toBeNull();
  });
});

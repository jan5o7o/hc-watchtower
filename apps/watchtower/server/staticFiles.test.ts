import { describe, expect, test } from 'bun:test';
import { fallbackFor, isFileRequest } from './staticFiles';

describe('isFileRequest', () => {
  test('the build’s own chunk directory is always files', () => {
    expect(isFileRequest('/assets/index-BDHhk4Bz.js')).toBe(true);
    expect(isFileRequest('/assets/_sessionId-DWTQhgVY.js')).toBe(true);
    // Even a hypothetical extension-less asset: the directory decides.
    expect(isFileRequest('/assets/thing')).toBe(true);
  });

  test('a last segment with an extension is a file', () => {
    expect(isFileRequest('/favicon.svg')).toBe(true);
    expect(isFileRequest('/fonts/JetBrainsMono.woff2')).toBe(true);
    expect(isFileRequest('/omarchy/tokyo-night.jpg')).toBe(true);
    expect(isFileRequest('/robots.txt')).toBe(true);
    expect(isFileRequest('/manifest.webmanifest')).toBe(true);
  });

  test('client routes are not files, however deep', () => {
    expect(isFileRequest('/')).toBe(false);
    expect(isFileRequest('/projects')).toBe(false);
    expect(isFileRequest('/projects/7')).toBe(false);
    expect(isFileRequest('/projects/7/board')).toBe(false);
    expect(isFileRequest('/projects/7/sessions/12')).toBe(false);
    expect(isFileRequest('/sessions/12')).toBe(false);
    expect(isFileRequest('/settings/prompts')).toBe(false);
    // A trailing slash is a directory, not an extension.
    expect(isFileRequest('/projects/7/')).toBe(false);
  });

  test('a dot that is not an extension does not make a route a file', () => {
    // Ids are numbers and pages are words, but a path is only classified by its
    // last segment — a parent that happens to have a dot is irrelevant.
    expect(isFileRequest('/projects/7/sessions/12')).toBe(false);
    expect(isFileRequest('/v1.2/board')).toBe(false);
    // An empty final segment stays a route.
    expect(isFileRequest('/a.b/')).toBe(false);
  });
});

describe('fallbackFor', () => {
  test('a route gets the shell, a missing file gets a 404', () => {
    expect(fallbackFor('/projects/7/board')).toBe('index');
    expect(fallbackFor('/')).toBe('index');
    expect(fallbackFor('/assets/gone-abc123.js')).toBe('not_found');
    expect(fallbackFor('/favicon.svg')).toBe('not_found');
  });
});

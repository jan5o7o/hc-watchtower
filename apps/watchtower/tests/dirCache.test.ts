// Regression test for the directory cache. Run: bun run test:dirs
//
// The property worth protecting is the one that makes the typeahead fast: a
// *directory* is fetched once and every prefix is answered from memory, so
// typing, deleting and retyping a path costs no network calls at all.
import { lookupDirs, splitDirPath, clearDirCache, dirCacheStats } from '../src/lib/dirCache.ts';

// This file stubs the global `fetch`, because the code under test calls it
// directly. `bun test` loads every test file into ONE process, so a stub that is
// installed and never removed is not a local detail: it is the environment every
// later file sees. It cost a CI run — `boardLive.test.ts` does real HTTP against
// a spawned store, loaded after this file on the runner (different directory
// order than a dev checkout), and failed with `res.text is not a function` about
// a response object that was never a Response.
//
// So: install once, restore in `finally`, and make the stub carry the fields a
// real response has — if something else ever reaches it, the failure names the
// stub instead of looking like a broken app.
const realFetch = globalThis.fetch;

let calls: string[] = [];
const stubFetch = async (url: unknown) => {
  calls.push(String(url));
  const body = [{ path: '~/projects', name: 'projects' }, { path: '~/photos', name: 'photos' }];
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
};
globalThis.fetch = stubFetch as unknown as typeof fetch;

try {
  const check = (label, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : ` — got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`}`);
  };

  console.log('splitDirPath:');
  check("'~/pro'", splitDirPath('~/pro'), { dir: '~', prefix: 'pro' });
  check("'~'", splitDirPath('~'), { dir: '~', prefix: '' });
  check("'~/'", splitDirPath('~/'), { dir: '~', prefix: '' });
  check("'~/projects/ap'", splitDirPath('~/projects/ap'), { dir: '~/projects', prefix: 'ap' });
  check("''", splitDirPath(''), { dir: '~', prefix: '' });

  console.log('caching:');
  clearDirCache();
  const a = await lookupDirs('pop', '~');
  const b = await lookupDirs('pop', '~');
  const c = await lookupDirs('me', '~');
  check('first lookup fetched', a.cached, false);
  check('second lookup served from cache', b.cached, true);
  check('a different machine still fetches', c.cached, false);
  check('total network calls', calls.length, 2);
  check('only whole directories are requested', calls.every((u) => /path=~(%2F|\/)/.test(u)), true);
  check('cache holds one entry per machine', dirCacheStats().entries, 2);
  clearDirCache('pop');
  check('clearing one machine leaves the other', dirCacheStats().entries, 1);
} finally {
  // Never leave the suite with a stub for a global.
  globalThis.fetch = realFetch;
}

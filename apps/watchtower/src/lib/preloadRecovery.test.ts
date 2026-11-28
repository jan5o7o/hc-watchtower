import { beforeEach, describe, expect, test } from 'bun:test';
import {
  PRELOAD_RECOVERY_KEY,
  PRELOAD_RECOVERY_WINDOW_MS,
  installPreloadRecovery,
  recoveryVerdict,
  type RecoveryStore,
  type RecoveryTarget,
} from './preloadRecovery';

function fakeStorage(seed: Record<string, string> = {}): RecoveryStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

function fakeTarget(): RecoveryTarget & {
  fire(): { prevented: boolean };
  reloads: number;
} {
  let listener: ((event: { preventDefault(): void }) => void) | null = null;
  let reloads = 0;
  return {
    get reloads() {
      return reloads;
    },
    addEventListener: (_type, fn) => void (listener = fn),
    location: {
      reload: () => void (reloads += 1),
    },
    fire() {
      let prevented = false;
      listener?.({ preventDefault: () => void (prevented = true) });
      return { prevented };
    },
  };
}

describe('recoveryVerdict', () => {
  test('never recovered → reload', () => {
    expect(recoveryVerdict(null, 1_000)).toBe('reload');
    expect(recoveryVerdict(undefined, 1_000)).toBe('reload');
    expect(recoveryVerdict('', 1_000)).toBe('reload');
    // Anything unreadable is "never", never "hold forever".
    expect(recoveryVerdict('yesterday', 1_000)).toBe('reload');
    expect(recoveryVerdict({}, 1_000)).toBe('reload');
    expect(recoveryVerdict(Number.NaN, 1_000)).toBe('reload');
  });

  test('a reload inside the window holds, one at the edge reloads', () => {
    const now = 100_000;
    expect(recoveryVerdict(now, now)).toBe('hold');
    expect(recoveryVerdict(String(now - PRELOAD_RECOVERY_WINDOW_MS + 1), now)).toBe('hold');
    expect(recoveryVerdict(String(now - PRELOAD_RECOVERY_WINDOW_MS), now)).toBe('reload');
    expect(recoveryVerdict(String(now - PRELOAD_RECOVERY_WINDOW_MS - 1), now)).toBe('reload');
  });

  test('a stored moment from the future reloads (a clock that moved back)', () => {
    expect(recoveryVerdict(500_000, 1_000)).toBe('reload');
  });

  test('a string and a number are one value', () => {
    expect(recoveryVerdict(1_000, 1_500)).toBe(recoveryVerdict('1000', 1_500));
  });
});

describe('installPreloadRecovery', () => {
  let now = 10_000;

  beforeEach(() => {
    now = 10_000;
  });

  test('the first chunk failure reloads once and is remembered', () => {
    const target = fakeTarget();
    const storage = fakeStorage();
    installPreloadRecovery(target, storage, () => now);

    const first = target.fire();
    expect(target.reloads).toBe(1);
    expect(first.prevented).toBe(true);
    expect(storage.data.get(PRELOAD_RECOVERY_KEY)).toBe('10000');
  });

  test('a second failure inside the window is left to the router', () => {
    const target = fakeTarget();
    const storage = fakeStorage();
    installPreloadRecovery(target, storage, () => now);

    target.fire();
    now += 5_000;
    const second = target.fire();
    expect(target.reloads).toBe(1);
    // Not cancelled: the import rejects and the router draws its error, which is
    // a page a person can read — unlike a third silent no-op.
    expect(second.prevented).toBe(false);
    // The stored moment is the first attempt, not this one, so a failure after
    // the window still reloads instead of sliding the window forever.
    expect(storage.data.get(PRELOAD_RECOVERY_KEY)).toBe('10000');
  });

  test('a failure after the window reloads again', () => {
    const target = fakeTarget();
    const storage = fakeStorage();
    installPreloadRecovery(target, storage, () => now);

    target.fire();
    now += PRELOAD_RECOVERY_WINDOW_MS + 1;
    const later = target.fire();
    expect(target.reloads).toBe(2);
    expect(later.prevented).toBe(true);
    expect(storage.data.get(PRELOAD_RECOVERY_KEY)).toBe(String(now));
  });

  test('a storage that throws still reloads', () => {
    const target = fakeTarget();
    const hostile: RecoveryStore = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    installPreloadRecovery(target, hostile, () => now);
    const event = target.fire();
    expect(target.reloads).toBe(1);
    expect(event.prevented).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import {
  createSeenStore,
  isNewJob,
  LAST_VISIT_KEY,
  pruneSeen,
  SEEN_KEY,
  type StorageLike,
} from '../src/scripts/seen';

class MemoryStorage implements StorageLike {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

describe('seen state', () => {
  it('marks and reads jobs without touching the server', () => {
    const storage = new MemoryStorage();
    const store = createSeenStore(storage);
    const timestamp = Date.now();
    expect(store.isSeen(1)).toBe(false);
    store.mark(1, timestamp);
    expect(store.isSeen(1)).toBe(true);
    expect(JSON.parse(storage.getItem(SEEN_KEY) ?? '{}')).toEqual({ '1': timestamp });
  });

  it('marks all visible ids and prunes', () => {
    const storage = new MemoryStorage();
    const store = createSeenStore(storage);
    const timestamp = Date.now();
    store.markAll([1, 2, 3], timestamp);
    expect(store.isSeen(2)).toBe(true);
    expect(store.read()).toEqual({ '1': timestamp, '2': timestamp, '3': timestamp });
  });

  it('persists the last visit separately', () => {
    const storage = new MemoryStorage();
    const store = createSeenStore(storage);
    expect(store.lastVisit()).toBeNull();
    store.setLastVisit(12_345);
    expect(store.lastVisit()).toBe(12_345);
    expect(storage.getItem(LAST_VISIT_KEY)).toBe('12345');
  });

  it('falls back to memory when storage is unavailable', () => {
    const store = createSeenStore(null);
    store.mark(9, Date.now());
    expect(store.isSeen(9)).toBe(true);
    store.setLastVisit(2_000);
    expect(store.lastVisit()).toBe(2_000);
  });

  it('clears both keys', () => {
    const storage = new MemoryStorage();
    const store = createSeenStore(storage);
    store.mark(1);
    store.setLastVisit(2_000);
    store.clear();
    expect(store.isSeen(1)).toBe(false);
    expect(store.lastVisit()).toBeNull();
  });
});

describe('new job calculation', () => {
  it('uses a seven-day baseline on the first visit', () => {
    const now = Date.UTC(2026, 0, 10);
    expect(isNewJob(now - 1_000, null, now)).toBe(true);
    expect(isNewJob(now - 8 * 24 * 60 * 60 * 1_000, null, now)).toBe(false);
  });

  it('compares against the previous visit', () => {
    expect(isNewJob(1_500, 1_000)).toBe(true);
    expect(isNewJob(900, 1_000)).toBe(false);
  });
});

describe('pruneSeen', () => {
  it('removes entries older than 180 days and keeps the newest', () => {
    const now = 200 * 24 * 60 * 60 * 1_000;
    const pruned = pruneSeen(
      {
        old: now - 181 * 24 * 60 * 60 * 1_000,
        recent: now - 1_000,
        older: now - 2_000,
      },
      now,
    );
    expect(pruned).toEqual({ recent: now - 1_000, older: now - 2_000 });
  });
});

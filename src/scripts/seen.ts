export const SEEN_KEY = 'jobportal.seen.v1';
export const LAST_VISIT_KEY = 'jobportal.lastVisit.v1';
const MAX_ENTRIES = 5_000;
const MAX_AGE_MS = 180 * 24 * 60 * 60 * 1_000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type SeenMap = Record<string, number>;

function resolveStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function parseSeen(raw: string | null): SeenMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: SeenMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value)) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

/** Pure: a first visit uses a seven-day baseline rather than a wall of badges. */
export function isNewJob(
  firstSeenAt: number,
  lastVisit: number | null,
  now = Date.now(),
): boolean {
  const baseline = lastVisit ?? now - 7 * 24 * 60 * 60 * 1_000;
  return firstSeenAt > baseline;
}

/** Keep only recent entries and the newest 5,000 ids. */
export function pruneSeen(seen: SeenMap, now = Date.now()): SeenMap {
  const entries = Object.entries(seen)
    .filter(([, timestamp]) => Number.isFinite(timestamp) && now - timestamp <= MAX_AGE_MS)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ENTRIES);
  return Object.fromEntries(entries);
}

export class SeenStore {
  private readonly storage: StorageLike | null;
  private memory: SeenMap = {};
  private memoryLastVisit: number | null = null;

  constructor(storage: StorageLike | null = resolveStorage()) {
    this.storage = storage;
  }

  read(): SeenMap {
    if (!this.storage) return { ...this.memory };
    try {
      return parseSeen(this.storage.getItem(SEEN_KEY));
    } catch {
      return { ...this.memory };
    }
  }

  isSeen(id: number | string): boolean {
    return Object.hasOwn(this.read(), String(id));
  }

  mark(id: number | string, now = Date.now()): void {
    const seen = this.read();
    seen[String(id)] = now;
    this.write(seen);
  }

  markAll(ids: Array<number | string>, now = Date.now()): void {
    const seen = this.read();
    for (const id of ids) seen[String(id)] = now;
    this.write(seen);
  }

  lastVisit(): number | null {
    if (!this.storage) return this.memoryLastVisit;
    try {
      const raw = this.storage.getItem(LAST_VISIT_KEY);
      if (!raw) return null;
      const value = Number(raw);
      return Number.isFinite(value) ? value : null;
    } catch {
      return this.memoryLastVisit;
    }
  }

  setLastVisit(timestamp = Date.now()): void {
    this.memoryLastVisit = timestamp;
    try {
      this.storage?.setItem(LAST_VISIT_KEY, String(timestamp));
    } catch {
      // Quota/private mode: memory still preserves state for this page.
    }
  }

  clear(): void {
    this.memory = {};
    this.memoryLastVisit = null;
    this.storage?.removeItem(SEEN_KEY);
    this.storage?.removeItem(LAST_VISIT_KEY);
  }

  private write(seen: SeenMap): void {
    const pruned = pruneSeen(seen);
    this.memory = pruned;
    try {
      this.storage?.setItem(SEEN_KEY, JSON.stringify(pruned));
    } catch {
      // Quota/private mode: keep the in-memory copy so the current page works.
    }
  }
}

export function createSeenStore(storage: StorageLike | null = resolveStorage()): SeenStore {
  return new SeenStore(storage);
}

/** Shared browser store; safe to import on the server because storage is lazy. */
export const seen = createSeenStore();

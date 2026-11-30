import { describe, expect, it } from 'vitest';
import {
  filterStateToParams,
  jobMatches,
  parseFilterState,
  type FilterState,
  type JobAttributes,
} from '../src/scripts/filters';
import { createSeenStore, type StorageLike } from '../src/scripts/seen';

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

function state(overrides: Partial<FilterState> = {}): FilterState {
  return {
    q: '',
    types: new Set(),
    locations: new Set(),
    companies: new Set(),
    newOnly: false,
    hideSeen: false,
    ...overrides,
  };
}

function job(overrides: Partial<JobAttributes> = {}): JobAttributes {
  return {
    id: '1',
    type: 'internship',
    location: 'lund',
    company: 'Axis Communications',
    title: 'Embedded Software Intern',
    keywords: 'embedded rust c',
    firstSeen: 5_000,
    ...overrides,
  };
}

function store() {
  const seen = createSeenStore(new MemoryStorage());
  return seen;
}

const now = 10_000;

describe('filter state and URL round-trip', () => {
  it('parses comma-separated and repeated values', () => {
    const parsed = parseFilterState(
      new URLSearchParams('q=rust&type=internship,thesis&location=lund&new=1&hideSeen=1'),
    );
    expect(parsed.q).toBe('rust');
    expect([...parsed.types]).toEqual(['internship', 'thesis']);
    expect([...parsed.locations]).toEqual(['lund']);
    expect(parsed.newOnly).toBe(true);
    expect(parsed.hideSeen).toBe(true);
  });

  it('serializes only active filters', () => {
    expect(filterStateToParams(state()).toString()).toBe('');
    expect(
      filterStateToParams(state({ q: 'rust', types: new Set(['thesis']), newOnly: true })).toString(),
    ).toBe('q=rust&type=thesis&new=1');
  });
});

describe('jobMatches', () => {
  it('combines type, location and company filters', () => {
    expect(jobMatches(job(), state({ types: new Set(['internship']) }), store(), now)).toBe(true);
    expect(jobMatches(job(), state({ types: new Set(['thesis']) }), store(), now)).toBe(false);
    expect(jobMatches(job(), state({ locations: new Set(['malmo']) }), store(), now)).toBe(false);
    expect(jobMatches(job(), state({ companies: new Set(['Ericsson']) }), store(), now)).toBe(false);
  });

  it('requires every search term to be present', () => {
    expect(jobMatches(job(), state({ q: 'rust axis' }), store(), now)).toBe(true);
    expect(jobMatches(job(), state({ q: 'rust python' }), store(), now)).toBe(false);
  });

  it('hides seen jobs and respects new-only', () => {
    const seen = store();
    const timestamp = Date.now();
    seen.mark(1, timestamp);
    seen.setLastVisit(timestamp - 1_000);
    expect(
      jobMatches(job({ firstSeen: timestamp - 500 }), state({ hideSeen: true }), seen, timestamp),
    ).toBe(false);
    expect(
      jobMatches(job({ firstSeen: timestamp - 500 }), state({ newOnly: true }), seen, timestamp),
    ).toBe(false);

    seen.setLastVisit(timestamp - 1_000);
    expect(
      jobMatches(
        job({ id: '2', firstSeen: timestamp - 500 }),
        state({ newOnly: true }),
        seen,
        timestamp,
      ),
    ).toBe(true);
  });
});

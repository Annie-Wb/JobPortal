import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { jobtechAdapter } from '../src/lib/sources/jobtech';
import { getSource } from '../src/lib/sources/registry';
import type { AdapterLogger, FetchContext, FetchLike } from '../src/lib/types';

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/jobtech', name), 'utf8'));

const log: AdapterLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function context(fetch: FetchLike, known: string[] = []): FetchContext {
  return {
    source: getSource('jobtech'),
    fetch,
    log,
    state: { etag: null, lastModified: null },
    knownExternalIds: new Set(known),
    refreshDetails: false,
    signal: new AbortController().signal,
  };
}

function mock(options: { calls?: string[] } = {}): FetchLike {
  return async (url) => {
    options.calls?.push(url);
    if (url.includes('/search?')) {
      return new Response(JSON.stringify(fixture('list.json')), { status: 200 });
    }
    const id = url.match(/\/ad\/(\d+)/)?.[1];
    if (id) {
      return new Response(JSON.stringify(fixture(`detail-${id}.json`)), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
}

describe('JobTech adapter', () => {
  it('filters the employer feed to local municipalities', async () => {
    const result = await jobtechAdapter.fetchJobs(context(mock()));
    expect(result.jobs).toHaveLength(2);
    expect(result.presentExternalIds.sort()).toEqual(['31741031', '31746229']);
    expect(result.jobs.every((job) => job.location === 'Lund')).toBe(true);
    expect(result.jobs[0]?.url).toContain('arbetsformedlingen.se');
    expect(result.jobs[0]?.deadlineAt).toBe('2026-11-29T23:59:59');
  });

  it('uses full list rows without detail requests', async () => {
    const calls: string[] = [];
    const result = await jobtechAdapter.fetchJobs(
      context(mock({ calls }), ['31746229']),
    );
    expect(result.jobs).toHaveLength(2);
    expect(result.presentExternalIds).toHaveLength(2);
    expect(calls.filter((url) => url.includes('/ad/'))).toHaveLength(0);
  });

  it('uses the full list row for descriptions and deadlines', async () => {
    const result = await jobtechAdapter.fetchJobs(context(mock()));
    expect(result.jobs).toHaveLength(2);
    expect(result.jobs.find((job) => job.externalId === '31746229')?.description).toBeTruthy();
  });

  it('queries full list rows so the address is available', async () => {
    const calls: string[] = [];
    await jobtechAdapter.fetchJobs(context(mock({ calls })));
    const search = calls.find((url) => url.includes('/search?'));
    expect(search).toContain('resdet=full');
    expect(search).toContain('municipality=muSY_tsR_vDZ');
  });
});

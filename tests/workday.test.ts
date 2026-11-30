import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workdayAdapter } from '../src/lib/sources/workday';
import { getSource } from '../src/lib/sources/registry';
import type { AdapterLogger, FetchContext, FetchLike } from '../src/lib/types';

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/axis', name), 'utf8'));

const log: AdapterLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function context(
  fetch: FetchLike,
  options: { known?: string[]; refresh?: boolean } = {},
): FetchContext {
  return {
    source: getSource('axis'),
    fetch,
    log,
    state: { etag: null, lastModified: null },
    knownExternalIds: new Set(options.known ?? []),
    refreshDetails: options.refresh ?? false,
    signal: new AbortController().signal,
  };
}

function fixtureFetch(options: { failDetail?: string; calls?: string[] } = {}): FetchLike {
  return async (url, init) => {
    options.calls?.push(url);
    if (url.endsWith('/jobs') && init?.method === 'POST') {
      return new Response(JSON.stringify(fixture('list.json')), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const id = url.match(/_(R-\d+)$/)?.[1];
    if (id) {
      if (id === options.failDetail) return new Response('boom', { status: 500 });
      return new Response(JSON.stringify(fixture(`detail-${id}.json`)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  };
}

describe('workday adapter', () => {
  it('paginates the list, uses bulletFields and fetches unknown details', async () => {
    const calls: string[] = [];
    const result = await workdayAdapter.fetchJobs(context(fixtureFetch({ calls })));

    expect(result.jobs).toHaveLength(3);
    expect(result.presentExternalIds.sort()).toEqual(['R-124395', 'R-124399', 'R-124400']);
    expect(result.jobs[0]?.externalId).toBe('R-124399');
    expect(result.jobs[0]?.title).toContain('Senior Software Engineer');
    expect(result.jobs[0]?.location).toBe('Sweden - Lund');
    expect(result.jobs[0]?.publishedAt).toBe('2026-11-26');
    expect(result.jobs[0]?.deadlineAt).toBe('2027-01-09');
    expect(result.jobs[0]?.description).toContain('<');
    expect(calls.filter((url) => url.endsWith('/jobs'))).toHaveLength(1);
    expect(calls.filter((url) => url.includes('/job/'))).toHaveLength(3);
  });

  it('sends the location facet and page size', async () => {
    let body: unknown;
    const fetch: FetchLike = async (url, init) => {
      if (url.endsWith('/jobs')) {
        body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify(fixture('list.json')), { status: 200 });
      }
      const id = url.match(/_(R-\d+)$/)?.[1];
      return new Response(JSON.stringify(fixture(`detail-${id}.json`)), { status: 200 });
    };
    await workdayAdapter.fetchJobs(context(fetch));
    expect(body).toMatchObject({
      limit: 20,
      offset: 0,
      appliedFacets: { locations: ['899a51749f1801c0c487d75b6903a05c'] },
    });
  });

  it('skips details for known ids but keeps them present', async () => {
    const calls: string[] = [];
    const result = await workdayAdapter.fetchJobs(
      context(fixtureFetch({ calls }), { known: ['R-124399'] }),
    );

    expect(result.jobs).toHaveLength(2);
    expect(result.presentExternalIds.sort()).toEqual(['R-124395', 'R-124399', 'R-124400']);
    expect(calls.filter((url) => url.includes('/job/'))).toHaveLength(2);
  });

  it('fetches all details when refreshDetails is true', async () => {
    const calls: string[] = [];
    const result = await workdayAdapter.fetchJobs(
      context(fixtureFetch({ calls }), { known: ['R-124399'], refresh: true }),
    );
    expect(result.jobs).toHaveLength(3);
    expect(calls.filter((url) => url.includes('/job/'))).toHaveLength(3);
  });

  it('keeps the listing present when one detail fails', async () => {
    const result = await workdayAdapter.fetchJobs(
      context(fixtureFetch({ failDetail: 'R-124400' })),
    );
    expect(result.jobs.map((job) => job.externalId).sort()).toEqual(['R-124395', 'R-124399']);
    expect(result.presentExternalIds).toContain('R-124400');
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { jsonldAdapter } from '../src/lib/sources/jsonld';
import { getSource } from '../src/lib/sources/registry';
import type { AdapterLogger, FetchContext, FetchLike } from '../src/lib/types';

const fixture = (name: string) =>
  readFileSync(join(process.cwd(), 'tests/fixtures/jsonld', name), 'utf8');

const log: AdapterLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function context(sourceId: string, fetch: FetchLike): FetchContext {
  return {
    source: getSource(sourceId),
    fetch,
    log,
    state: { etag: null, lastModified: null },
    knownExternalIds: new Set(),
    refreshDetails: false,
    signal: new AbortController().signal,
  };
}

function mockSource(sourceId: string): FetchLike {
  return async (url) => {
    if (sourceId === 'arm') {
      if (url.includes('/location/')) {
        return new Response(fixture('arm-list.html'), { status: 200 });
      }
      if (url.includes('102539121920')) {
        return new Response(fixture('arm-detail-1.html'), { status: 200 });
      }
      return new Response(fixture('arm-detail-2.html'), { status: 200 });
    }
    if (sourceId === 'ericsson') {
      if (url.includes('sitemap')) {
        return new Response(fixture('ericsson-sitemap.xml'), { status: 200 });
      }
      return new Response(fixture('ericsson-detail.html'), { status: 200 });
    }
    if (url.includes('/ort/lund')) {
      return new Response(fixture('exjobb-list.html'), { status: 200 });
    }
    return new Response(fixture('exjobb-detail.html'), { status: 200 });
  };
}

describe('generic JSON-LD adapter', () => {
  it('discovers links and parses Arm JobPosting details', async () => {
    const result = await jsonldAdapter.fetchJobs(context('arm', mockSource('arm')));
    expect(result.jobs).toHaveLength(2);
    expect(result.presentExternalIds.sort()).toEqual(['102539121920', '103771885232']);
    expect(result.jobs[0]?.title).toContain('Intern');
    expect(result.jobs[0]?.location).toContain('Lund');
    expect(result.jobs[0]?.description).toContain('<p>');
  });

  it('filters an Ericsson sitemap to Lund before fetching details', async () => {
    const result = await jsonldAdapter.fetchJobs(
      context('ericsson', mockSource('ericsson')),
    );
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.title).toContain('Test');
    expect(result.jobs[0]?.location).toContain('Lund');
    expect(result.presentExternalIds).toHaveLength(1);
  });

  it('parses an Exjobb thesis page', async () => {
    const result = await jsonldAdapter.fetchJobs(
      context('exjobb', mockSource('exjobb')),
    );
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.title).toContain('Thesis');
    expect(result.jobs[0]?.description).toBeTruthy();
  });
});

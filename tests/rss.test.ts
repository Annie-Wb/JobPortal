import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rssAdapter } from '../src/lib/sources/rss';
import { getSource } from '../src/lib/sources/registry';
import type { AdapterLogger, FetchContext, FetchLike } from '../src/lib/types';

const fixture = (name: string) =>
  readFileSync(join(process.cwd(), 'tests/fixtures/rss', name), 'utf8');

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

function xmlFetch(name: string, calls?: RequestInit[]): FetchLike {
  return async (_url, init) => {
    calls?.push(init ?? {});
    return new Response(fixture(name), {
      status: 200,
      headers: { 'content-type': 'application/rss+xml', etag: '"abc"' },
    });
  };
}

describe('RSS adapter', () => {
  it('parses Teamtailor namespaced cities and ids', async () => {
    const result = await rssAdapter.fetchJobs(context('huawei', xmlFetch('huawei.xml')));
    expect(result.jobs).toHaveLength(1);
    expect(result.presentExternalIds).toEqual(['8687682']);
    const lund = result.jobs[0];
    expect(lund?.location).toBe('Lund');
    expect(lund?.title).toContain("Master's Thesis");
    expect(lund?.publishedAt).toMatch(/^2026-/);
    expect(result.etag).toBe('"abc"');
  });

  it('filters a broad feed to the configured location', async () => {
    const result = await rssAdapter.fetchJobs(context('tetrapak', xmlFetch('tetra.xml')));
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.location).toBe('Lund, SE');
    expect(result.jobs[0]?.deadlineAt).toBe('2026-12-29');
    expect(result.jobs[0]?.externalId).toBe('1461350033');
  });

  it('parses Advenica roles in Malmö', async () => {
    const result = await rssAdapter.fetchJobs(context('advenica', xmlFetch('advenica.xml')));
    expect(result.jobs).toHaveLength(2);
    expect(result.jobs.every((job) => job.location === 'Malmö')).toBe(true);
  });

  it('honours a 304 and sends conditional headers', async () => {
    const calls: RequestInit[] = [];
    const fetch: FetchLike = async (_url, init) => {
      calls.push(init ?? {});
      return new Response(null, { status: 304, headers: { etag: '"new"' } });
    };
    const ctx = context('huawei', fetch);
    ctx.state = { etag: '"old"', lastModified: 'Wed, 01 Jan 2026 00:00:00 GMT' };
    const result = await rssAdapter.fetchJobs(ctx);
    expect(result.notModified).toBe(true);
    expect(result.etag).toBe('"new"');
    const headers = calls[0]?.headers as Record<string, string>;
    expect(headers['if-none-match']).toBe('"old"');
    expect(headers['if-modified-since']).toContain('2026');
  });
});

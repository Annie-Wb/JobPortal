import * as cheerio from 'cheerio';
import { canonicalizeUrl, sha256 } from '../normalize';
import type { FetchContext, FetchResult, RawJob, SourceAdapter, WorkMode } from '../types';

interface JsonLdMeta {
  /** Regex matched against href/loc values. */
  hrefPattern?: string;
  /** Optional selector to narrow listing anchors. */
  linkSelector?: string;
  /** Parse <loc> entries from an XML sitemap instead of anchors. */
  sitemap?: boolean;
  /** Hard cap for details in one run (bootstrap still needs the full feed). */
  maxDetails?: number;
}

interface Posting {
  '@type'?: string;
  title?: string;
  description?: string;
  datePosted?: string;
  validThrough?: string;
  employmentType?: string | string[];
  jobLocationType?: string;
  url?: string;
  identifier?: { value?: string };
  hiringOrganization?: { name?: string };
  jobLocation?:
    | { address?: { addressLocality?: string; addressRegion?: string } }
    | Array<{ address?: { addressLocality?: string; addressRegion?: string } }>;
}

function findPosting(value: unknown): Posting | null {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findPosting(item);
      if (found) return found;
    }
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record['@graph']) return findPosting(record['@graph']);
  const type = record['@type'];
  if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) {
    return record as Posting;
  }
  return null;
}

function parsePosting(html: string): Posting | null {
  const $ = cheerio.load(html);
  let posting: Posting | null = null;
  $('script[type="application/ld+json"]').each((_, element) => {
    if (posting) return;
    try {
      posting = findPosting(JSON.parse($(element).text()));
    } catch {
      // Ignore malformed blocks; another may be valid.
    }
  });
  return posting;
}

function locationFor(posting: Posting): string | undefined {
  const jobLocation = Array.isArray(posting.jobLocation)
    ? posting.jobLocation[0]
    : posting.jobLocation;
  const address = jobLocation?.address;
  const parts = [address?.addressLocality, address?.addressRegion].filter(
    (part): part is string => Boolean(part),
  );
  return parts.length ? [...new Set(parts)].join(', ') : undefined;
}

function workModeFor(posting: Posting): WorkMode | undefined {
  if (posting.jobLocationType?.toLowerCase().includes('telecommute')) return 'remote';
  return undefined;
}


/**
 * Generic `JobPosting` JSON-LD adapter for employer listing pages that link to
 * public detail pages. It discovers links on the listing, then fetches details
 * only for new ids. No browser and no selector soup beyond an href regex.
 */
export const jsonldAdapter: SourceAdapter = {
  id: 'jsonld',
  async fetchJobs(ctx: FetchContext): Promise<FetchResult> {
    const meta = (ctx.source.meta ?? {}) as JsonLdMeta;
    const response = await ctx.fetch(ctx.source.listingUrl, {
      headers: {
        accept: 'text/html,application/xhtml+xml',
        ...(ctx.state.etag ? { 'if-none-match': ctx.state.etag } : {}),
        ...(ctx.state.lastModified ? { 'if-modified-since': ctx.state.lastModified } : {}),
      },
      signal: ctx.signal,
    });
    if (response.status === 304) {
      return {
        jobs: [],
        presentExternalIds: [],
        notModified: true,
        etag: response.headers.get('etag') ?? ctx.state.etag,
        lastModified: response.headers.get('last-modified') ?? ctx.state.lastModified,
      };
    }
    if (!response.ok) throw new Error(`JSON-LD listing returned HTTP ${response.status}`);

    const raw = await response.text();
    const $ = cheerio.load(raw, { xmlMode: meta.sitemap === true });
    const pattern = meta.hrefPattern ? new RegExp(meta.hrefPattern) : /\/job\//;
    const links = new Map<string, string>();
    const collect = (href: string | undefined) => {
      if (!href || !pattern.test(href)) return;
      try {
        const absolute = new URL(href, ctx.source.listingUrl).toString();
        links.set(absolute, absolute);
      } catch {
        // Ignore malformed links; a sitemap can contain unrelated entries.
      }
    };
    if (meta.sitemap) {
      $('loc').each((_, element) => collect($(element).text().trim()));
    } else {
      $(meta.linkSelector ?? 'a[href]').each((_, element) => collect($(element).attr('href')));
    }

    const jobs: RawJob[] = [];
    const presentExternalIds: string[] = [];
    const maxDetails = Math.max(1, meta.maxDetails ?? 200);
    let details = 0;

    for (const url of links.values()) {
      const id = externalIdFromUrl(url);
      presentExternalIds.push(id);
      if (ctx.knownExternalIds.has(id) && !ctx.refreshDetails) continue;
      if (details >= maxDetails) continue;
      details += 1;

      try {
        const detail = await ctx.fetch(url, {
          headers: { accept: 'text/html,application/xhtml+xml' },
          signal: ctx.signal,
        });
        if (!detail.ok) throw new Error(`HTTP ${detail.status}`);
        const posting = parsePosting(await detail.text());
        if (!posting) throw new Error('no JobPosting JSON-LD');
        const externalId = externalIdFromUrl(url);
        presentExternalIds.push(externalId);
        jobs.push({
          externalId,
          title: posting.title?.trim() || 'Untitled',
          company: posting.hiringOrganization?.name?.trim(),
          url: posting.url ? canonicalizeUrl(posting.url) : url,
          location: locationFor(posting),
          description: posting.description,
          publishedAt: posting.datePosted,
          deadlineAt: posting.validThrough,
          employmentType: Array.isArray(posting.employmentType)
            ? posting.employmentType[0]
            : posting.employmentType,
          workMode: workModeFor(posting),
          raw: { source: ctx.source.id },
        });
      } catch (error) {
        ctx.log.warn('JSON-LD detail failed', {
          sourceId: ctx.source.id,
          url,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return {
      jobs,
      presentExternalIds: [...new Set(presentExternalIds)],
      etag: response.headers.get('etag') ?? null,
      lastModified: response.headers.get('last-modified') ?? null,
    };
  },
};

function externalIdFromUrl(url: string): string {
  const segments = new URL(url).pathname.split('/').filter(Boolean);
  return segments.at(-1) ?? `url:${sha256(url)}`;
}

import * as cheerio from 'cheerio';
import type { Cheerio } from 'cheerio';
import type { AnyNode } from 'domhandler';
import { canonicalizeUrl, sha256 } from '../normalize';
import type { FetchContext, FetchResult, RawJob, SourceAdapter } from '../types';

interface RssMeta {
  locationFilter?: string;
}

function text($item: Cheerio<AnyNode>, selector: string): string {
  return $item.find(selector).first().text().trim();
}

function externalIdFor(link: string, guid: string, rssId: string): string {
  if (rssId) return rssId;
  const match = link.match(/\/(\d+)(?:-[^/]*)?\/?$/);
  if (match?.[1]) return match[1];
  if (guid) return guid;
  return `url:${sha256(canonicalizeUrl(link))}`;
}

function isoDate(value: string): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function locationFor($item: Cheerio<AnyNode>): string {
  const city = text($item, 'tt\\:city');
  if (city) return city;
  const name = text($item, 'tt\\:name');
  if (name) return name;
  return text($item, 'g\\:location');
}

/**
 * Generic RSS 2.0 adapter for Teamtailor and Google Jobs-style feeds. It reads
 * namespaced location/id fields when present and otherwise falls back to the
 * link's trailing numeric id, then a URL hash.
 */
export const rssAdapter: SourceAdapter = {
  id: 'rss',
  async fetchJobs(ctx: FetchContext): Promise<FetchResult> {
    const response = await ctx.fetch(ctx.source.listingUrl, {
      headers: {
        accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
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
    if (!response.ok) throw new Error(`RSS returned HTTP ${response.status}`);

    const xml = await response.text();
    const $ = cheerio.load(xml, { xmlMode: true });
    const meta = (ctx.source.meta ?? {}) as RssMeta;
    const jobs: RawJob[] = [];
    const presentExternalIds: string[] = [];

    $('item').each((_, element) => {
      const $item = $(element);
      const title = text($item, 'title');
      const link = text($item, 'link');
      if (!title || !link) return;

      const location = locationFor($item);
      if (
        meta.locationFilter &&
        !location.toLowerCase().includes(meta.locationFilter.toLowerCase())
      ) {
        return;
      }

      const guid = text($item, 'guid');
      const rssId = text($item, 'g\\:id') || text($item, 'id');
      const externalId = externalIdFor(link, guid, rssId);
      presentExternalIds.push(externalId);
      const description =
        text($item, 'description') || text($item, 'content\\:encoded');
      const published = isoDate(text($item, 'pubDate'));
      const deadline = text($item, 'g\\:expiration_date');

      jobs.push({
        externalId,
        title,
        url: link,
        location: location || undefined,
        description,
        publishedAt: published ?? undefined,
        deadlineAt: deadline || undefined,
        raw: {
          guid: guid || undefined,
          pubDate: text($item, 'pubDate') || undefined,
          employer: text($item, 'g\\:employer') || undefined,
        },
      });
    });

    return {
      jobs,
      presentExternalIds,
      etag: response.headers.get('etag') ?? null,
      lastModified: response.headers.get('last-modified') ?? null,
    };
  },
};

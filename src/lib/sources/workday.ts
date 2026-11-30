import type {
  FetchContext,
  FetchResult,
  RawJob,
  SourceAdapter,
  WorkMode,
} from '../types';

interface WorkdayMeta {
  host: string;
  tenant: string;
  site: string;
  locationFacet?: string;
  searchText?: string;
}

interface WorkdayListItem {
  title?: string;
  externalPath?: string;
  locationsText?: string;
  postedOn?: string;
  remoteType?: string;
  bulletFields?: string[];
}

interface WorkdayListResponse {
  total?: number;
  jobPostings?: WorkdayListItem[];
  facets?: unknown;
}

interface WorkdayDetailResponse {
  jobPostingInfo?: {
    title?: string;
    jobDescription?: string;
    location?: string;
    startDate?: string;
    endDate?: string;
    jobReqId?: string;
    remoteType?: string;
    externalUrl?: string;
  };
}

function readMeta(ctx: FetchContext): WorkdayMeta {
  const meta = ctx.source.meta ?? {};
  const host = typeof meta.host === 'string' ? meta.host : '';
  const tenant = typeof meta.tenant === 'string' ? meta.tenant : '';
  const site = typeof meta.site === 'string' ? meta.site : '';
  if (!host || !tenant || !site) {
    throw new Error('workday source requires meta.host, meta.tenant and meta.site');
  }
  return {
    host,
    tenant,
    site,
    locationFacet: typeof meta.locationFacet === 'string' ? meta.locationFacet : undefined,
    searchText: typeof meta.searchText === 'string' ? meta.searchText : '',
  };
}

function externalIdFor(item: WorkdayListItem): string | null {
  const bullet = item.bulletFields?.find((value) => typeof value === 'string' && value.trim());
  if (bullet) return bullet.trim();
  const match = item.externalPath?.match(/_([A-Za-z0-9-]+)$/);
  return match?.[1] ?? null;
}

function workModeFor(value: string | undefined): WorkMode | undefined {
  if (!value) return undefined;
  const lower = value.toLowerCase();
  if (lower.includes('remote')) return 'remote';
  if (lower.includes('hybrid')) return 'hybrid';
  if (lower.includes('site') || lower.includes('onsite')) return 'onsite';
  return undefined;
}

async function readJson<T>(response: Response, what: string): Promise<T> {
  if (!response.ok) {
    throw new Error(`${what} returned HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

/**
 * Workday CXS adapter. The listing is paginated at 20 rows; details are fetched
 * only for ids not already stored (plus explicit refreshes). Every listing id is
 * returned in `presentExternalIds`, even when its detail was skipped, so the core
 * can touch/revive it without blanking the stored description.
 */
export const workdayAdapter: SourceAdapter = {
  id: 'workday',
  async fetchJobs(ctx: FetchContext): Promise<FetchResult> {
    const meta = readMeta(ctx);
    const base = `https://${meta.host}/wday/cxs/${meta.tenant}/${meta.site}`;
    const publicBase = `https://${meta.host}/en-US/${meta.site}`;
    const jobs: RawJob[] = [];
    const presentExternalIds = new Set<string>();
    const seen = new Set<string>();
    let offset = 0;
    let total = Number.POSITIVE_INFINITY;

    for (let page = 0; page < 50 && offset < total; page += 1) {
      const body: Record<string, unknown> = {
        appliedFacets: meta.locationFacet ? { locations: [meta.locationFacet] } : {},
        limit: 20,
        offset,
        searchText: meta.searchText,
      };
      const response = await ctx.fetch(`${base}/jobs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
        signal: ctx.signal,
      });
      const data = await readJson<WorkdayListResponse>(response, 'workday listing');
      if (!Array.isArray(data.jobPostings)) {
        throw new Error('workday listing has no jobPostings array');
      }
      total = typeof data.total === 'number' ? data.total : offset + data.jobPostings.length;

      for (const item of data.jobPostings) {
        const externalId = externalIdFor(item);
        if (!externalId || !item.externalPath) {
          ctx.log.warn('workday row missing id/path', { sourceId: ctx.source.id });
          continue;
        }
        if (seen.has(externalId)) continue;
        seen.add(externalId);
        presentExternalIds.add(externalId);

        if (ctx.knownExternalIds.has(externalId) && !ctx.refreshDetails) continue;

        try {
          const detailResponse = await ctx.fetch(`${base}${item.externalPath}`, {
            headers: { accept: 'application/json' },
            signal: ctx.signal,
          });
          const detail = await readJson<WorkdayDetailResponse>(
            detailResponse,
            `workday detail ${externalId}`,
          );
          const info = detail.jobPostingInfo;
          if (!info) throw new Error('detail has no jobPostingInfo');
          const detailId = info.jobReqId?.trim() || externalId;

          jobs.push({
            externalId,
            title: info.title?.trim() || item.title?.trim() || 'Untitled',
            url: info.externalUrl?.trim() || `${publicBase}${item.externalPath}`,
            location: info.location?.trim() || item.locationsText?.trim(),
            description: info.jobDescription,
            publishedAt: info.startDate,
            // Workday does not expose an employment type; title markers
            // (thesis/intern/part-time) override this in the core.
            employmentType: 'full_time',
            deadlineAt: info.endDate,
            workMode: workModeFor(info.remoteType ?? item.remoteType),
            raw: {
              externalPath: item.externalPath,
              postedOn: item.postedOn,
              remoteType: info.remoteType ?? item.remoteType,
              locationsText: item.locationsText,
              jobReqId: detailId,
            },
          });
        } catch (error) {
          // A single detail failure must not fail the whole source run.
          ctx.log.warn('workday detail failed', {
            sourceId: ctx.source.id,
            externalId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      offset += data.jobPostings.length;
      if (data.jobPostings.length === 0) break;
    }

    return { jobs, presentExternalIds: [...presentExternalIds] };
  },
};

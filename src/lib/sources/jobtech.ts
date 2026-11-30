import type { FetchContext, FetchResult, RawJob, SourceAdapter, WorkMode } from '../types';

const SEARCH_URL = 'https://jobsearch.api.jobtechdev.se/search';
const PAGE = 100;
const MAX_PAGES = 20;
const MAX_OFFSET = 2_000;

interface JobTechMeta {
  employers?: string[];
  /** JobTech municipality concept ids used for the API query. */
  municipalityIds?: string[];
  /** Municipality display names kept after the API query. */
  municipalityNames?: string[];
  query?: string;
}

interface SearchHit {
  id?: string;
  headline?: string;
  employer?: { name?: string };
  webpage_url?: string;
  publication_date?: string;
  application_deadline?: string;
  description?: { text?: string };
  workplace_address?: { city?: string; municipality?: string };
  workplace_model?: { label?: string } | null;
  working_hours_type?: { label?: string } | null;
  duration?: { label?: string } | null;
  occupation_group?: { label?: string };
  occupation_field?: { label?: string };
  occupation?: { label?: string };
}

interface SearchResponse {
  total?: { value?: number };
  hits?: SearchHit[];
}

interface Detail extends SearchHit {
  description?: { text?: string };
}


function fold(value: string | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function workMode(value: string | undefined): WorkMode | undefined {
  if (!value) return undefined;
  const text = fold(value);
  if (text.includes('remote') || text.includes('distans')) return 'remote';
  if (text.includes('hybrid')) return 'hybrid';
  if (text.includes('site') || text.includes('plats')) return 'onsite';
  return undefined;
}

function localHit(hit: SearchHit, municipalities: string[]): boolean {
  const address = hit.workplace_address;
  const values = [address?.municipality, address?.city].map(fold);
  return municipalities.some((name) => values.includes(fold(name)));
}

async function search(
  ctx: FetchContext,
  municipalityIds: string[],
  employers: string[],
  municipalityNames: string[],
): Promise<SearchHit[]> {
  const hits = new Map<string, SearchHit>();
  // JobTech caps offset at 2000. Keep each query below that cap while still
  // asking for all configured municipalities.
  const groups: string[][] = [];
  if (municipalityIds.length <= 2) groups.push(municipalityIds);
  else {
    groups.push([municipalityIds[0]!]);
    groups.push([municipalityIds[1]!]);
    groups.push(municipalityIds.slice(2));
  }
  for (const group of groups) {
    let offset = 0;
    let total = Number.POSITIVE_INFINITY;
    for (let page = 0; page < MAX_PAGES && offset < total && offset < MAX_OFFSET; page += 1) {
      const params = new URLSearchParams();
      params.set('limit', String(PAGE));
      params.set('offset', String(offset));
      // The API combines different filter params with OR and its `employer`
      // filter is full-text, not exact. Query municipalities in capped groups
      // and filter employer names locally.
      params.set('resdet', 'full');
      for (const municipalityId of group) params.append('municipality', municipalityId);
      if (ctx.source.meta?.query) params.set('q', String(ctx.source.meta.query));

      const response = await ctx.fetch(`${SEARCH_URL}?${params}`, {
        headers: { accept: 'application/json' },
        signal: ctx.signal,
      });
      if (!response.ok) {
        const body = (await response.text()).slice(0, 300);
        throw new Error(`JobTech search returned HTTP ${response.status}: ${body}`);
      }
      const data = (await response.json()) as SearchResponse;
      if (!Array.isArray(data.hits)) throw new Error('JobTech search has no hits array');
      total = Number(data.total?.value ?? offset + data.hits.length);
      for (const hit of data.hits) {
        if (
          !hit.id ||
          !localHit(hit, municipalityNames) ||
          !employerHit(hit, employers) ||
          !techHit(hit)
        ) {
          continue;
        }
        hits.set(hit.id, hit);
      }
      offset += data.hits.length;
      if (data.hits.length === 0) break;
    }
  }
  return [...hits.values()];
}

function techHit(hit: SearchHit): boolean {
  const field = fold(hit.occupation_field?.label);
  // Public-sector and staffing employers post nurses, teachers and warehouse
  // roles next to software roles. Keep technical occupation fields only.
  if (!field) return true;
  return /data\/it|teknisk inriktning|ingenjor|informations|mjukvara/.test(field);
}

function employerHit(hit: SearchHit, employers: string[]): boolean {
  if (employers.length === 0) return true;
  const actual = fold(hit.employer?.name);
  if (!actual) return false;
  return employers.some((wanted) => {
    const target = fold(wanted);
    if (!target) return false;
    return actual === target || actual.startsWith(`${target} `);
  });
}

function rawJob(id: string, list: SearchHit, info: Detail): RawJob {
  const address = info.workplace_address ?? list.workplace_address;
  const location =
    [address?.city, address?.municipality]
      .filter((part): part is string => Boolean(part))
      .filter((part, index, all) => all.indexOf(part) === index)
      .join(', ') || undefined;
  return {
    externalId: id,
    title: info.headline?.trim() || list.headline?.trim() || 'Untitled',
    company: info.employer?.name ?? list.employer?.name,
    url:
      info.webpage_url ||
      list.webpage_url ||
      `https://arbetsformedlingen.se/platsbanken/annonser/${id}`,
    location,
    description: info.description?.text ?? list.description?.text,
    publishedAt: info.publication_date ?? list.publication_date,
    deadlineAt: info.application_deadline ?? list.application_deadline,
    workMode: workMode(info.workplace_model?.label ?? list.workplace_model?.label),
    employmentType:
      [info.working_hours_type?.label, info.duration?.label]
        .filter((part): part is string => Boolean(part))
        .join(' ') ||
      [list.working_hours_type?.label, list.duration?.label]
        .filter((part): part is string => Boolean(part))
        .join(' ') ||
      undefined,
    raw: {
      employer: info.employer?.name ?? list.employer?.name,
      occupation: info.occupation_group?.label ?? list.occupation_group?.label,
      duration: info.duration?.label ?? list.duration?.label,
      workingHours: info.working_hours_type?.label ?? list.working_hours_type?.label,
    },
  };
}

/**
 * JobTech Search is the official CC0 Platsbanken API and a secondary coverage
 * net. The search API combines different filter params with OR, so it filters
 * by employer server-side and by municipality locally. Details are fetched only
 * for new local ids; a detail failure falls back to the full list row.
 */
export const jobtechAdapter: SourceAdapter = {
  id: 'jobtech',
  async fetchJobs(ctx: FetchContext): Promise<FetchResult> {
    const meta = (ctx.source.meta ?? {}) as JobTechMeta;
    const employers = (meta.employers ?? []).filter(Boolean);
    const municipalityIds = (meta.municipalityIds ?? []).filter(Boolean);
    const municipalityNames = (meta.municipalityNames ?? []).filter(Boolean);
    if (employers.length === 0 && !meta.query) {
      throw new Error('jobtech source requires meta.employers or meta.query');
    }

    const hits = await search(ctx, municipalityIds, employers, municipalityNames);
    const jobs: RawJob[] = [];
    const presentExternalIds: string[] = [];

    for (const hit of hits) {
      const id = hit.id;
      if (!id) continue;
      presentExternalIds.push(id);

      // The full list row already includes the description and address. Do not
      // fan out into hundreds of /ad requests on a bootstrap run.
      jobs.push(rawJob(id, hit, hit));
    }

    return { jobs, presentExternalIds };
  },
};

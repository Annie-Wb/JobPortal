import type { APIRoute } from 'astro';
import { getDatabase } from '../../lib/db';
import { getJobs, ifNoneMatch, jobsEtag } from '../../lib/jobs';
import type { EmploymentType } from '../../lib/types';

export const prerender = false;

const TYPES = new Set<EmploymentType>([
  'summer',
  'internship',
  'part_time',
  'thesis',
  'trainee',
  'full_time',
  'other',
  'unknown',
]);

function list(params: URLSearchParams, name: string): string[] {
  return params
    .getAll(name)
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
}

export const GET: APIRoute = ({ request, url }) => {
  const params = url.searchParams;
  const types = list(params, 'type').filter((value): value is EmploymentType =>
    TYPES.has(value as EmploymentType),
  );
  const limit = Number(params.get('limit') ?? '50');
  const page = getJobs(getDatabase(), {
    q: params.get('q') ?? undefined,
    type: types.length ? types : undefined,
    locationKey: list(params, 'location').length ? list(params, 'location') : undefined,
    company: list(params, 'company').length ? list(params, 'company') : undefined,
    includeIrrelevant: params.get('includeIrrelevant') === '1',
    includeExpired: params.get('includeExpired') === '1',
    limit: Number.isFinite(limit) ? limit : 50,
    cursor: params.get('cursor') ?? undefined,
  });

  const body = JSON.stringify(page);
  // `now` is per-request telemetry; it must not make a stable page uncacheable.
  const etag = jobsEtag({ jobs: page.jobs, nextCursor: page.nextCursor, total: page.total });
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'public, max-age=30, stale-while-revalidate=120',
    etag,
  };
  if (ifNoneMatch(request, etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers });
};

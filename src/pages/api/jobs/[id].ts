import type { APIRoute } from 'astro';
import { getDatabase } from '../../../lib/db';
import { getJob, ifNoneMatch, jobsEtag } from '../../../lib/jobs';

export const prerender = false;

export const GET: APIRoute = ({ params, request }) => {
  const id = Number(params.id);
  const job = getJob(getDatabase(), id);
  if (!job) {
    return new Response(JSON.stringify({ error: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  const etag = jobsEtag(job);
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'public, max-age=30, stale-while-revalidate=120',
    etag,
  };
  if (ifNoneMatch(request, etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(JSON.stringify(job), { status: 200, headers });
};

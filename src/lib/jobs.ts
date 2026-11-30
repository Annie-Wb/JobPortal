import { createHash } from 'node:crypto';
import type { Database } from './db';
import type {
  EmploymentType,
  JobDetail,
  JobsPage,
  JobsQuery,
  JobSummary,
  JobStatus,
  WorkMode,
} from './types';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

interface SummaryRow {
  id: number;
  title: string;
  company: string;
  location: string | null;
  location_key: string | null;
  work_mode: string | null;
  employment_type: string;
  keywords: string;
  url: string;
  published_at: number | null;
  first_seen_at: number;
  status: string;
  is_relevant: number;
  relevance_score: number;
}

function clampLimit(value: number | undefined): number {
  if (!Number.isInteger(value) || value === undefined) return DEFAULT_LIMIT;
  return Math.min(Math.max(value, 1), MAX_LIMIT);
}

function parseKeywords(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === 'string') : [];
  } catch {
    return [];
  }
}

function summary(row: SummaryRow): JobSummary {
  return {
    id: row.id,
    title: row.title,
    company: row.company,
    location: row.location,
    locationKey: row.location_key,
    workMode: (row.work_mode as WorkMode | null) ?? null,
    employmentType: row.employment_type as EmploymentType,
    keywords: parseKeywords(row.keywords),
    url: row.url,
    publishedAt: row.published_at,
    firstSeenAt: row.first_seen_at,
    status: row.status as JobStatus,
    isRelevant: row.is_relevant === 1,
    relevanceScore: row.relevance_score,
  };
}

function encodeCursor(firstSeenAt: number, id: number): string {
  return Buffer.from(`${firstSeenAt}:${id}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | undefined): { firstSeenAt: number; id: number } | null {
  if (!cursor) return null;
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    const match = /^(\d+):(\d+)$/.exec(decoded);
    if (!match) return null;
    return { firstSeenAt: Number(match[1]), id: Number(match[2]) };
  } catch {
    return null;
  }
}

/** Quote user text as FTS5 terms; never interpolate raw MATCH syntax. */
export function ftsQuery(query: string): string | null {
  const terms = query
    .split(/\s+/)
    .map((term) => term.replace(/["*]/g, '').trim())
    .filter(Boolean)
    .slice(0, 12);
  if (terms.length === 0) return null;
  return terms.map((term) => `"${term}"`).join(' AND ');
}

export function getJobs(db: Database, query: JobsQuery = {}, now = Date.now()): JobsPage {
  const limit = clampLimit(query.limit);
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  const fts = query.q?.trim() ? ftsQuery(query.q) : null;

  if (!query.includeExpired) {
    clauses.push("j.status IN ('active', 'stale')");
    clauses.push('(j.deadline_at IS NULL OR j.deadline_at > ?)');
    params.push(now);
  }
  if (!query.includeIrrelevant) clauses.push('j.is_relevant = 1');
  if (query.type?.length) {
    clauses.push(`j.employment_type IN (${query.type.map(() => '?').join(', ')})`);
    params.push(...query.type);
  }
  if (query.locationKey?.length) {
    clauses.push(`j.location_key IN (${query.locationKey.map(() => '?').join(', ')})`);
    params.push(...query.locationKey);
  }
  if (query.company?.length) {
    clauses.push(`j.company IN (${query.company.map(() => '?').join(', ')})`);
    params.push(...query.company);
  }
  if (fts) {
    clauses.push('j.id IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ?)');
    params.push(fts);
  }
  const baseWhere = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const baseParams = [...params];

  const cursor = decodeCursor(query.cursor);
  if (cursor) {
    clauses.push('(j.first_seen_at < ? OR (j.first_seen_at = ? AND j.id < ?))');
    params.push(cursor.firstSeenAt, cursor.firstSeenAt, cursor.id);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const sql = `
    SELECT j.id, j.title, j.company, j.location, j.location_key, j.work_mode,
           j.employment_type, j.keywords, j.url, j.published_at, j.first_seen_at,
           j.status, j.is_relevant, j.relevance_score
      FROM jobs j
      ${where}
     ORDER BY j.first_seen_at DESC, j.id DESC
     LIMIT ?`;
  params.push(limit);
  const rows = db.prepare(sql).all(...params) as unknown as SummaryRow[];
  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM jobs j ${baseWhere}`)
    .get(...baseParams) as { total?: number } | undefined;

  const jobs = rows.map(summary);
  const total = Number(countRow?.total ?? 0);
  const last = rows.at(-1);
  const nextCursor =
    rows.length === limit && last ? encodeCursor(last.first_seen_at, last.id) : null;

  return { jobs, nextCursor, now, total };
}

interface DetailRow extends SummaryRow {
  source_id: string;
  description: string;
  apply_url: string | null;
  deadline_at: number | null;
  last_seen_at: number;
}

/** New summaries after an SSE cursor, oldest first. Relevant/active only. */
export function getJobsAfter(
  db: Database,
  afterId: number,
  limit = 100,
  now = Date.now(),
): JobSummary[] {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const rows = db
    .prepare(
      `SELECT j.id, j.title, j.company, j.location, j.location_key, j.work_mode,
              j.employment_type, j.keywords, j.url, j.published_at, j.first_seen_at,
              j.status, j.is_relevant, j.relevance_score
         FROM jobs j
        WHERE j.id > ?
          AND j.status IN ('active', 'stale')
          AND j.is_relevant = 1
          AND (j.deadline_at IS NULL OR j.deadline_at > ?)
        ORDER BY j.id ASC
        LIMIT ?`,
    )
    .all(afterId, now, safeLimit) as unknown as SummaryRow[];
  return rows.map(summary);
}

export function getJob(db: Database, id: number): JobDetail | null {
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = db
    .prepare(
      `SELECT j.id, j.title, j.company, j.location, j.location_key, j.work_mode,
              j.employment_type, j.keywords, j.url, j.published_at, j.first_seen_at,
              j.status, j.is_relevant, j.relevance_score, j.source_id, j.description,
              j.apply_url, j.deadline_at, j.last_seen_at
         FROM jobs j
        WHERE j.id = ?`,
    )
    .get(id) as DetailRow | undefined;
  if (!row) return null;
  return {
    ...summary(row),
    sourceId: row.source_id,
    description: row.description,
    applyUrl: row.apply_url,
    deadlineAt: row.deadline_at,
    lastSeenAt: row.last_seen_at,
  };
}

export function jobsEtag(body: unknown): string {
  return `"${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32)}"`;
}

export function ifNoneMatch(request: Request, etag: string): boolean {
  const header = request.headers.get('if-none-match');
  if (!header) return false;
  return header
    .split(',')
    .map((part) => part.trim())
    .some((part) => part === etag || part === '*');
}

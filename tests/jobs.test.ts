import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeDatabase, migrate, openDatabase } from '../src/lib/db';
import { getJob, getJobs, getJobsAfter, ifNoneMatch, jobsEtag } from '../src/lib/jobs';

const migrationsDir = join(process.cwd(), 'db/migrations');
const tempDirs: string[] = [];
const now = Date.UTC(2026, 0, 10, 12);

function setup(): ReturnType<typeof openDatabase> {
  const dir = mkdtempSync(join(tmpdir(), 'jobportal-jobs-'));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, 'jobs.db'));
  migrate(db, migrationsDir);
  db.prepare(
    `INSERT INTO sources (id, company, adapter, listing_url)
     VALUES ('axis', 'Axis Communications', 'workday', 'https://axis.example')`,
  ).run();
  return db;
}

function insert(
  db: ReturnType<typeof openDatabase>,
  overrides: {
    id?: number;
    title?: string;
    company?: string;
    location?: string | null;
    locationKey?: string | null;
    type?: string;
    status?: string;
    relevant?: number;
    deadline?: number | null;
    firstSeen?: number;
    description?: string;
    keywords?: string;
  } = {},
): void {
  const id = overrides.id ?? 1;
  db.prepare(
    `INSERT INTO jobs
       (id, source_id, external_id, fingerprint, title, company, location, location_key,
        employment_type, description, keywords, url, published_at, deadline_at,
        first_seen_at, last_seen_at, content_hash, status, is_relevant, relevance_score)
     VALUES (?, 'axis', ?, 'f', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'h', ?, ?, ?)`,
  ).run(
    id,
    `ext-${id}`,
    overrides.title ?? `Embedded Software Intern ${id}`,
    overrides.company ?? 'Axis Communications',
    overrides.location ?? 'Lund',
    overrides.locationKey ?? 'lund',
    overrides.type ?? 'internship',
    overrides.description ?? 'Rust and C++ on Linux',
    overrides.keywords ?? '["rust","c"]',
    `https://example.com/jobs/${id}`,
    Date.UTC(2026, 0, 1),
    overrides.deadline ?? Date.UTC(2027, 0, 1),
    overrides.firstSeen ?? now - id * 1_000,
    now,
    overrides.status ?? 'active',
    overrides.relevant ?? 1,
    overrides.relevant === 0 ? -5 : 20,
  );
}

afterEach(() => {
  closeDatabase();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('getJobs', () => {
  it('hides irrelevant, expired and past-deadline jobs by default', () => {
    const db = setup();
    insert(db, { id: 1, title: 'Embedded Intern' });
    insert(db, { id: 2, title: 'Expired Intern', status: 'expired' });
    insert(db, { id: 3, title: 'Past deadline', deadline: now - 1 });
    insert(db, { id: 4, title: 'Sales Intern', relevant: 0 });

    const page = getJobs(db, {}, now);
    expect(page.jobs.map((job) => job.id)).toEqual([1]);
    expect(page.total).toBe(1);
  });

  it('can include irrelevant and expired rows for the "show all" toggle', () => {
    const db = setup();
    insert(db, { id: 1 });
    insert(db, { id: 2, status: 'expired' });
    insert(db, { id: 3, relevant: 0 });
    const page = getJobs(db, { includeExpired: true, includeIrrelevant: true }, now);
    expect(page.jobs).toHaveLength(3);
  });

  it('filters by type, location and company', () => {
    const db = setup();
    insert(db, { id: 1, type: 'internship', locationKey: 'lund' });
    insert(db, { id: 2, type: 'thesis', locationKey: 'malmo', company: 'Ericsson' });
    expect(getJobs(db, { type: ['thesis'] }, now).jobs.map((j) => j.id)).toEqual([2]);
    expect(getJobs(db, { locationKey: ['lund'] }, now).jobs.map((j) => j.id)).toEqual([1]);
    expect(getJobs(db, { company: ['Ericsson'] }, now).jobs.map((j) => j.id)).toEqual([2]);
  });

  it('uses FTS for text search with bound quoted terms', () => {
    const db = setup();
    insert(db, { id: 1, title: 'Embedded Rust Intern' });
    insert(db, { id: 2, title: 'Data Engineer', description: 'Data pipelines', keywords: '["data"]' });
    expect(getJobs(db, { q: 'rust' }, now).jobs.map((j) => j.id)).toEqual([1]);
    expect(getJobs(db, { q: 'rust" OR "data' }, now).jobs).toHaveLength(0);
  });

  it('paginates by keyset without duplicates', () => {
    const db = setup();
    insert(db, { id: 1, firstSeen: now });
    insert(db, { id: 2, firstSeen: now });
    insert(db, { id: 3, firstSeen: now - 1 });
    const first = getJobs(db, { limit: 2 }, now);
    expect(first.jobs.map((j) => j.id)).toEqual([2, 1]);
    expect(first.nextCursor).toBeTruthy();
    const second = getJobs(db, { limit: 2, cursor: first.nextCursor ?? undefined }, now);
    expect(second.jobs.map((j) => j.id)).toEqual([3]);
    expect(second.total).toBe(3);
    expect(second.nextCursor).toBeNull();
  });
});

describe('getJobsAfter', () => {
  it('returns new relevant active summaries in id order', () => {
    const db = setup();
    insert(db, { id: 1 });
    insert(db, { id: 2 });
    insert(db, { id: 3, relevant: 0 });
    insert(db, { id: 4, status: 'expired' });
    expect(getJobsAfter(db, 1, 50, now).map((job) => job.id)).toEqual([2]);
    expect(getJobsAfter(db, 0, 1, now).map((job) => job.id)).toEqual([1]);
  });
});

describe('getJob', () => {
  it('returns the full detail and handles missing ids', () => {
    const db = setup();
    insert(db, { id: 7, description: 'A detailed description' });
    expect(getJob(db, 7)?.description).toBe('A detailed description');
    expect(getJob(db, 99)).toBeNull();
    expect(getJob(db, -1)).toBeNull();
  });
});

describe('ETag helpers', () => {
  it('matches exact and wildcard If-None-Match values', () => {
    const etag = jobsEtag({ ok: true });
    expect(jobsEtag({ ok: true })).toBe(etag);
    expect(
      ifNoneMatch(new Request('https://example.com', { headers: { 'if-none-match': etag } }), etag),
    ).toBe(true);
    expect(
      ifNoneMatch(new Request('https://example.com', { headers: { 'if-none-match': '*' } }), etag),
    ).toBe(true);
    expect(ifNoneMatch(new Request('https://example.com'), etag)).toBe(false);
  });
});

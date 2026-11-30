import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeDatabase, migrate, openDatabase } from '../src/lib/db';
import { ingestSource, syncSources } from '../src/lib/ingest';
import { getSource } from '../src/lib/sources/registry';
import type { FetchResult, RawJob, SourceAdapter, SourceConfig } from '../src/lib/types';

const migrationsDir = join(process.cwd(), 'db/migrations');
const tempDirs: string[] = [];
const source = getSource('axis');

function setup(): ReturnType<typeof openDatabase> {
  const dir = mkdtempSync(join(tmpdir(), 'jobportal-ingest-'));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, 'jobs.db'));
  migrate(db, migrationsDir);
  syncSources(db, [source]);
  return db;
}

function raw(overrides: Partial<RawJob> = {}): RawJob {
  return {
    externalId: 'A-1',
    title: 'Embedded Software Intern',
    url: 'https://example.com/jobs/A-1',
    location: 'Sweden - Lund',
    description: '<p>Rust and C++ on Linux</p>',
    publishedAt: '2026-01-01',
    deadlineAt: '2030-01-01',
    ...overrides,
  };
}

function adapter(result: FetchResult | (() => Promise<FetchResult>)): SourceAdapter {
  return {
    id: 'workday',
    fetchJobs: typeof result === 'function' ? result : async () => result,
  };
}

function jobRow(db: ReturnType<typeof openDatabase>) {
  return db
    .prepare('SELECT id, external_id, description, content_hash, status, notified_at, miss_count FROM jobs')
    .get() as
    | {
        id: number;
        external_id: string;
        description: string;
        content_hash: string;
        status: string;
        notified_at: number | null;
        miss_count: number;
      }
    | undefined;
}

afterEach(() => {
  closeDatabase();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('ingestSource', () => {
  it('inserts once, is idempotent, and bootstraps silently', async () => {
    const db = setup();
    const result = { jobs: [raw()], presentExternalIds: ['A-1'] };

    const first = await ingestSource(db, source, { adapter: adapter(result), now: 1_000 });
    expect(first).toMatchObject({ status: 'success', inserted: 1, updated: 0, expired: 0 });
    expect(first.newJobIds).toEqual([]);

    const row = jobRow(db)!;
    expect(row.notified_at).toBe(1_000);
    expect(row.description).toBe('Rust and C++ on Linux');

    const second = await ingestSource(db, source, { adapter: adapter(result), now: 2_000 });
    expect(second).toMatchObject({ status: 'success', inserted: 0, updated: 0 });
    expect(jobRow(db)?.id).toBe(row.id);
    expect(jobRow(db)?.description).toBe('Rust and C++ on Linux');
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM jobs').get() as { count: number },
    ).toEqual({ count: 1 });
  });

  it('updates content and hash when the description changes', async () => {
    const db = setup();
    await ingestSource(db, source, {
      adapter: adapter({ jobs: [raw()], presentExternalIds: ['A-1'] }),
      now: 1_000,
    });
    const before = jobRow(db)!;

    const changed = await ingestSource(db, source, {
      adapter: adapter({
        jobs: [raw({ description: '<p>A new description</p>' })],
        presentExternalIds: ['A-1'],
      }),
      now: 2_000,
    });

    expect(changed.inserted).toBe(0);
    expect(changed.updated).toBe(1);
    const after = jobRow(db)!;
    expect(after.id).toBe(before.id);
    expect(after.description).toBe('A new description');
    expect(after.content_hash).not.toBe(before.content_hash);
  });

  it('touches present-only ids without blanking descriptions', async () => {
    const db = setup();
    await ingestSource(db, source, {
      adapter: adapter({ jobs: [raw()], presentExternalIds: ['A-1'] }),
      now: 1_000,
    });

    const result = await ingestSource(db, source, {
      adapter: adapter({ jobs: [], presentExternalIds: ['A-1'] }),
      now: 2_000,
    });
    expect(result.inserted).toBe(0);
    expect(result.updated).toBe(0);
    expect(jobRow(db)?.description).toBe('Rust and C++ on Linux');
    expect(jobRow(db)?.status).toBe('active');
  });

  it('marks one/two misses stale and the third expired, then revives on reappearance', async () => {
    const db = setup();
    const allowEmpty: SourceConfig = { ...source, allowEmpty: true };
    await ingestSource(db, source, {
      adapter: adapter({ jobs: [raw()], presentExternalIds: ['A-1'] }),
      now: 1_000,
    });

    await ingestSource(db, allowEmpty, {
      adapter: adapter({ jobs: [], presentExternalIds: ['A-2'] }),
      now: 2_000,
    });
    expect(jobRow(db)?.status).toBe('stale');
    expect(jobRow(db)?.miss_count).toBe(1);

    await ingestSource(db, allowEmpty, {
      adapter: adapter({ jobs: [], presentExternalIds: ['A-2'] }),
      now: 3_000,
    });
    expect(jobRow(db)?.status).toBe('stale');
    expect(jobRow(db)?.miss_count).toBe(2);

    const third = await ingestSource(db, allowEmpty, {
      adapter: adapter({ jobs: [], presentExternalIds: ['A-2'] }),
      now: 4_000,
    });
    expect(third.expired).toBe(1);
    expect(jobRow(db)?.status).toBe('expired');

    await ingestSource(db, source, {
      adapter: adapter({ jobs: [], presentExternalIds: ['A-1'] }),
      now: 5_000,
    });
    expect(jobRow(db)?.status).toBe('active');
    expect(jobRow(db)?.miss_count).toBe(0);
  });

  it('never revives a job whose deadline passed', async () => {
    const db = setup();
    const expired = raw({ deadlineAt: '2020-01-01' });
    await ingestSource(db, source, {
      adapter: adapter({ jobs: [expired], presentExternalIds: ['A-1'] }),
      now: Date.now(),
    });
    expect(jobRow(db)?.status).toBe('expired');

    await ingestSource(db, source, {
      adapter: adapter({ jobs: [], presentExternalIds: ['A-1'] }),
      now: Date.now() + 1_000,
    });
    expect(jobRow(db)?.status).toBe('expired');
  });

  it('records a 304 as a successful no-op', async () => {
    const db = setup();
    await ingestSource(db, source, {
      adapter: adapter({ jobs: [raw()], presentExternalIds: ['A-1'] }),
      now: 1_000,
    });
    const before = jobRow(db)!;

    const result = await ingestSource(db, source, {
      adapter: adapter({ jobs: [], presentExternalIds: [], notModified: true }),
      now: 2_000,
    });
    expect(result.status).toBe('not_modified');
    expect(jobRow(db)).toEqual(before);
    const run = db
      .prepare("SELECT status FROM ingest_runs ORDER BY id DESC LIMIT 1")
      .get() as { status: string };
    expect(run.status).toBe('not_modified');
  });

  it('treats an unexpected empty parse as an adapter error, not an expiry', async () => {
    const db = setup();
    await ingestSource(db, source, {
      adapter: adapter({ jobs: [raw()], presentExternalIds: ['A-1'] }),
      now: 1_000,
    });

    const result = await ingestSource(db, source, {
      adapter: adapter({ jobs: [], presentExternalIds: [] }),
      now: 2_000,
    });
    expect(result.status).toBe('error');
    expect(jobRow(db)?.status).toBe('active');
    const failure = db
      .prepare('SELECT consecutive_failures, last_error FROM sources WHERE id = ?')
      .get(source.id) as { consecutive_failures: number; last_error: string };
    expect(failure.consecutive_failures).toBe(1);
    expect(failure.last_error).toContain('zero jobs');
  });

  it('records a fetch failure without touching jobs', async () => {
    const db = setup();
    await ingestSource(db, source, {
      adapter: adapter({ jobs: [raw()], presentExternalIds: ['A-1'] }),
      now: 1_000,
    });
    const before = jobRow(db)!;

    const result = await ingestSource(db, source, {
      adapter: adapter(async () => {
        throw new Error('network down');
      }),
      now: 2_000,
    });
    expect(result.status).toBe('error');
    expect(jobRow(db)).toEqual(before);
    const row = db
      .prepare('SELECT consecutive_failures, last_error, next_run_at FROM sources WHERE id = ?')
      .get(source.id) as { consecutive_failures: number; last_error: string; next_run_at: number };
    expect(row.consecutive_failures).toBe(1);
    expect(row.last_error).toBe('network down');
    expect(row.next_run_at).toBeGreaterThan(2_000);
  });

  it('skips a URL collision with another source but commits the rest', async () => {
    const db = setup();
    db.prepare(
      `INSERT INTO sources (id, company, adapter, listing_url)
       VALUES ('other', 'Other', 'html', 'https://other.example')`,
    ).run();
    const now = 1_000;
    db.prepare(
      `INSERT INTO jobs
         (source_id, external_id, fingerprint, title, company, url,
          first_seen_at, last_seen_at, content_hash)
       VALUES ('other', 'O-1', 'f', 'Other', 'Other', 'https://example.com/jobs/A-1', ?, ?, 'h')`,
    ).run(now, now);

    const result = await ingestSource(db, source, {
      adapter: adapter({
        jobs: [raw(), raw({ externalId: 'A-2', url: 'https://example.com/jobs/A-2' })],
        presentExternalIds: ['A-1', 'A-2'],
      }),
      now: now + 1_000,
    });
    expect(result.status).toBe('success');
    expect(result.inserted).toBe(1);
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM jobs').get() as { count: number },
    ).toEqual({ count: 2 });
  });

  it('skips a secondary row when a primary source already has the fingerprint', async () => {
    const db = setup();
    const jobtech = getSource('jobtech');
    syncSources(db, [source, jobtech]);
    await ingestSource(db, source, {
      adapter: adapter({ jobs: [raw()], presentExternalIds: ['A-1'] }),
      now: 1_000,
    });
    const result = await ingestSource(db, jobtech, {
      adapter: adapter({
        jobs: [
          raw({
            externalId: 'J-1',
            company: 'Axis Communications',
            url: 'https://jobtech.example/jobs/J-1',
          }),
        ],
        presentExternalIds: ['J-1'],
      }),
      now: 2_000,
    });
    expect(result.inserted).toBe(0);
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM jobs').get() as { count: number },
    ).toEqual({ count: 1 });
  });

  it('queues non-bootstrap new student jobs for notification', async () => {
    const db = setup();
    await ingestSource(db, source, {
      adapter: adapter({ jobs: [raw()], presentExternalIds: ['A-1'] }),
      now: 1_000,
    });
    const result = await ingestSource(db, source, {
      adapter: adapter({
        jobs: [raw(), raw({ externalId: 'A-2', url: 'https://example.com/jobs/A-2' })],
        presentExternalIds: ['A-1', 'A-2'],
      }),
      now: 2_000,
    });
    expect(result.inserted).toBe(1);
    expect(result.newJobIds).toHaveLength(1);
    const second = db
      .prepare('SELECT notified_at FROM jobs WHERE external_id = ?')
      .get('A-2') as { notified_at: number | null };
    expect(second.notified_at).toBeNull();
  });
});

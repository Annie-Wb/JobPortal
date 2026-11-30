import type {
  AdapterLogger,
  BrowserFetcher,
  EmploymentType,
  FetchLike,
  FetchResult,
  IngestResult,
  NormalizedJob,
  RawJob,
  SourceAdapter,
  SourceConfig,
} from './types';
import type { Database } from './db';
import { transaction } from './db';
import {
  cleanText,
  extractKeywords,
  inferEmploymentType,
  inferWorkMode,
  locationKey,
  normalizeJob,
  stripHtml,
} from './normalize';
import { classify } from './relevance';
import { classifySourceError } from './source-error';
import { getAdapter } from './sources/registry';

const STUDENT_TYPES = new Set<EmploymentType>([
  'summer',
  'internship',
  'part_time',
  'thesis',
  'trainee',
]);

const DEFAULT_BACKOFF_CAP_SECONDS = 3_600;

export interface IngestOptions {
  now?: number;
  fetch?: FetchLike;
  browser?: BrowserFetcher;
  log?: AdapterLogger;
  /** Re-fetch details even for known ids (bootstrap or manual refresh). */
  refreshDetails?: boolean;
  /** Deterministic interval for tests; real scheduling uses source config. */
  nextRunAt?: number;
  /** Adapter override for CLI dry-runs and tests. */
  adapter?: SourceAdapter;
}

interface SourceRow {
  id: string;
  etag: string | null;
  last_modified: string | null;
  last_success_at: number | null;
  interval_seconds: number;
  consecutive_failures: number;
}

interface JobRow {
  id: number;
  source_id: string;
  external_id: string;
  content_hash: string;
  status: string;
  deadline_at: number | null;
  miss_count: number;
  first_seen_at: number;
  is_relevant: number;
  relevance_score: number;
}

const silentLog: AdapterLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function truncate(value: string, max = 1_000): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function studentType(type: EmploymentType): boolean {
  return STUDENT_TYPES.has(type);
}

function statusForDeadline(deadlineAt: number | null, now: number): 'active' | 'expired' {
  return deadlineAt !== null && deadlineAt <= now ? 'expired' : 'active';
}

function readSource(db: Database, sourceId: string): SourceRow {
  const row = db
    .prepare(
      `SELECT id, etag, last_modified, last_success_at, interval_seconds, consecutive_failures
         FROM sources WHERE id = ?`,
    )
    .get(sourceId) as SourceRow | undefined;
  if (!row) throw new Error(`source not seeded: ${sourceId}`);
  return row;
}

function knownIds(db: Database, sourceId: string): Set<string> {
  const rows = db
    .prepare('SELECT external_id FROM jobs WHERE source_id = ?')
    .all(sourceId) as Array<{ external_id: string }>;
  return new Set(rows.map((row) => row.external_id));
}

/** Normalize enough to classify, then build the final persisted row. */
export function normalizeRawJob(raw: RawJob, source: SourceConfig): NormalizedJob {
  const title = cleanText(raw.title);
  const location = raw.location?.trim() || null;
  const description = stripHtml(raw.description);
  const employmentType = inferEmploymentType(raw.employmentType, title, description);
  const workMode = inferWorkMode(raw.workMode, location, description);
  const key = locationKey(location);
  const keywords = extractKeywords(raw.keywords, title, description);
  const verdict = classify({
    title,
    description,
    keywords,
    locationKey: key,
    employmentType,
    workMode,
  });
  return normalizeJob(raw, source, verdict);
}

function dedupeJobs(
  rawJobs: RawJob[],
  source: SourceConfig,
  log: AdapterLogger,
): { jobs: NormalizedJob[]; present: Set<string>; duplicates: number } {
  const byExternalId = new Map<string, NormalizedJob>();
  const byUrl = new Map<string, string>();
  const present = new Set<string>();
  let duplicates = 0;

  for (const raw of rawJobs) {
    present.add(raw.externalId);
    if (byExternalId.has(raw.externalId)) {
      duplicates += 1;
      continue;
    }
    let normalized: NormalizedJob;
    try {
      normalized = normalizeRawJob(raw, source);
    } catch (error) {
      log.warn('job normalization failed', {
        sourceId: source.id,
        externalId: raw.externalId,
        error: errorText(error),
      });
      continue;
    }
    const existingExternalId = byUrl.get(normalized.url);
    if (existingExternalId) {
      duplicates += 1;
      log.warn('duplicate canonical URL in adapter output', {
        sourceId: source.id,
        externalId: normalized.externalId,
        duplicateOf: existingExternalId,
        url: normalized.url,
      });
      continue;
    }
    byUrl.set(normalized.url, normalized.externalId);
    byExternalId.set(normalized.externalId, normalized);
  }

  return { jobs: [...byExternalId.values()], present, duplicates };
}

function finishFailure(
  db: Database,
  source: SourceConfig,
  runId: number | null,
  now: number,
  error: unknown,
): IngestResult {
  const message = truncate(errorText(error));
  const failure = classifySourceError(message);
  if (runId !== null) {
    db.prepare(
      `UPDATE ingest_runs SET finished_at = ?, status = 'error', error = ? WHERE id = ?`,
    ).run(now, message, runId);
  }
  const sourceRow = db
    .prepare('SELECT consecutive_failures, interval_seconds FROM sources WHERE id = ?')
    .get(source.id) as { consecutive_failures: number; interval_seconds: number } | undefined;
  const failures = (sourceRow?.consecutive_failures ?? 0) + 1;
  const interval = sourceRow?.interval_seconds ?? source.intervalSeconds ?? 300;
  const backoff = Math.min(interval * 2 ** failures, DEFAULT_BACKOFF_CAP_SECONDS) * 1_000;
  db.prepare(
    `UPDATE sources
        SET last_run_at = ?, consecutive_failures = ?, last_error = ?, next_run_at = ?
      WHERE id = ?`,
  ).run(now, failures, message, now + backoff, source.id);
  return {
    sourceId: source.id,
    status: 'error',
    fetched: 0,
    inserted: 0,
    updated: 0,
    expired: 0,
    newJobIds: [],
    error: message,
    blockType: failure.blockType,
    zeroParse: failure.zeroParse,
  };
}

/**
 * Run one source: adapter → normalize → classify → dedupe → transaction.
 * A failed fetch or an empty unexpected parse writes no job rows. All job and
 * run writes for a successful run commit together.
 */
export async function ingestSource(
  db: Database,
  source: SourceConfig,
  options: IngestOptions = {},
): Promise<IngestResult> {
  const now = options.now ?? Date.now();
  const log = options.log ?? silentLog;
  const sourceRow = readSource(db, source.id);
  const bootstrap = sourceRow.last_success_at === null;
  const refreshDetails = options.refreshDetails ?? bootstrap;

  const run = db
    .prepare(
      `INSERT INTO ingest_runs (source_id, started_at, status) VALUES (?, ?, 'running')`,
    )
    .run(source.id, now);
  const runId = Number(run.lastInsertRowid);

  let result: FetchResult;
  try {
    const adapter = options.adapter ?? getAdapter(source);
    result = await adapter.fetchJobs({
      source,
      fetch: options.fetch ?? globalThis.fetch,
      log,
      state: { etag: sourceRow.etag, lastModified: sourceRow.last_modified },
      knownExternalIds: knownIds(db, source.id),
      refreshDetails,
      browser: options.browser,
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    return finishFailure(db, source, runId, now, error);
  }

  if (result.notModified) {
    db.prepare(
      `UPDATE ingest_runs SET finished_at = ?, status = 'not_modified' WHERE id = ?`,
    ).run(now, runId);
    scheduleSuccess(
      db,
      source,
      sourceRow,
      now,
      result.etag ?? sourceRow.etag,
      result.lastModified ?? sourceRow.last_modified,
      options.nextRunAt,
    );
    return {
      sourceId: source.id,
      status: 'not_modified',
      fetched: 0,
      inserted: 0,
      updated: 0,
      expired: 0,
      newJobIds: [],
    };
  }

  const listedIds = new Set(result.presentExternalIds);
  for (const job of result.jobs) listedIds.add(job.externalId);

  if (listedIds.size === 0 && !source.allowEmpty) {
    return finishFailure(
      db,
      source,
      runId,
      now,
      new Error('listing parsed to zero jobs; not expiring existing rows'),
    );
  }

  const { jobs, present, duplicates } = dedupeJobs(result.jobs, source, log);
  for (const id of listedIds) present.add(id);

  let inserted = 0;
  let updated = 0;
  let expired = 0;
  const newJobIds: number[] = [];

  try {
    transaction(db, () => {
    for (const job of jobs) {
      const existing = findExistingJob(db, job);
      if (existing && existing.source_id !== source.id) {
        log.warn('canonical URL collision with another source; skipping row', {
          sourceId: source.id,
          externalId: job.externalId,
          url: job.url,
          existingSource: existing.source_id,
        });
        continue;
      }

      if (!existing && source.tier === 'secondary') {
        const primary = db
          .prepare('SELECT 1 AS present FROM jobs WHERE fingerprint = ? LIMIT 1')
          .get(job.fingerprint);
        if (primary) {
          log.info('secondary row already covered by a primary source', {
            sourceId: source.id,
            externalId: job.externalId,
          });
          continue;
        }
      }

      if (existing) {
        const deadlineStatus = statusForDeadline(job.deadlineAt, now);
        const changed =
          existing.content_hash !== job.contentHash ||
          existing.is_relevant !== (job.isRelevant ? 1 : 0) ||
          existing.relevance_score !== job.relevanceScore;
        if (changed) {
          db.prepare(
            `UPDATE jobs SET
               external_id = ?, fingerprint = ?, title = ?, company = ?, location = ?,
               location_key = ?, work_mode = ?, employment_type = ?, description = ?,
               keywords = ?, url = ?, apply_url = ?, published_at = ?, deadline_at = ?,
               last_seen_at = ?, miss_count = 0, content_hash = ?, status = ?,
               is_relevant = ?, relevance_score = ?, relevance_reasons = ?, raw = ?
             WHERE id = ?`,
          ).run(
            job.externalId,
            job.fingerprint,
            job.title,
            job.company,
            job.location,
            job.locationKey,
            job.workMode,
            job.employmentType,
            job.description,
            JSON.stringify(job.keywords),
            job.url,
            job.applyUrl,
            job.publishedAt,
            job.deadlineAt,
            now,
            job.contentHash,
            deadlineStatus,
            job.isRelevant ? 1 : 0,
            job.relevanceScore,
            JSON.stringify(job.relevanceReasons),
            job.raw === null ? null : JSON.stringify(job.raw),
            existing.id,
          );
          updated += 1;
        } else {
          db.prepare(
            `UPDATE jobs
                SET last_seen_at = ?, miss_count = 0, status = ?
              WHERE id = ?`,
          ).run(now, deadlineStatus, existing.id);
        }
        continue;
      }

      const pushCandidate =
        !bootstrap &&
        job.isRelevant &&
        studentType(job.employmentType) &&
        statusForDeadline(job.deadlineAt, now) === 'active';
      const insertedRow = db
        .prepare(
          `INSERT INTO jobs
             (source_id, external_id, fingerprint, title, company, location, location_key,
              work_mode, employment_type, description, keywords, url, apply_url,
              published_at, deadline_at, first_seen_at, last_seen_at, miss_count,
              content_hash, status, is_relevant, relevance_score, relevance_reasons,
              notified_at, raw)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          source.id,
          job.externalId,
          job.fingerprint,
          job.title,
          job.company,
          job.location,
          job.locationKey,
          job.workMode,
          job.employmentType,
          job.description,
          JSON.stringify(job.keywords),
          job.url,
          job.applyUrl,
          job.publishedAt,
          job.deadlineAt,
          now,
          now,
          job.contentHash,
          statusForDeadline(job.deadlineAt, now),
          job.isRelevant ? 1 : 0,
          job.relevanceScore,
          JSON.stringify(job.relevanceReasons),
          bootstrap || !pushCandidate ? now : null,
          job.raw === null ? null : JSON.stringify(job.raw),
        );
      inserted += 1;
      if (pushCandidate) newJobIds.push(Number(insertedRow.lastInsertRowid));
    }

    for (const externalId of present) {
      db.prepare(
        `UPDATE jobs
            SET last_seen_at = ?,
                miss_count = 0,
                status = CASE
                  WHEN deadline_at IS NOT NULL AND deadline_at <= ? THEN 'expired'
                  ELSE 'active'
                END
          WHERE source_id = ? AND external_id = ?`,
      ).run(now, now, source.id, externalId);
    }

    const existingIds = db
      .prepare(
        `SELECT id, external_id, miss_count, status, deadline_at
           FROM jobs WHERE source_id = ?`,
      )
      .all(source.id) as Array<{
      id: number;
      external_id: string;
      miss_count: number;
      status: string;
      deadline_at: number | null;
    }>;

    for (const row of existingIds) {
      if (present.has(row.external_id)) continue;
      if (row.status === 'expired') continue;
      const deadlinePassed = row.deadline_at !== null && row.deadline_at <= now;
      const misses = row.miss_count + 1;
      const nextStatus = deadlinePassed || misses >= 3 ? 'expired' : 'stale';
      db.prepare('UPDATE jobs SET miss_count = ?, status = ? WHERE id = ?').run(
        misses,
        nextStatus,
        row.id,
      );
      if (nextStatus === 'expired') expired += 1;
    }
    });
  } catch (error) {
    return finishFailure(db, source, runId, now, error);
  }

  db.prepare(
    `UPDATE ingest_runs
        SET finished_at = ?, status = 'success', fetched = ?, inserted = ?,
            updated = ?, expired = ?
      WHERE id = ?`,
  ).run(now, result.jobs.length, inserted, updated, expired, runId);

  scheduleSuccess(
    db,
    source,
    sourceRow,
    now,
    result.etag ?? sourceRow.etag,
    result.lastModified ?? sourceRow.last_modified,
    options.nextRunAt,
  );

  log.info('source ingested', {
    sourceId: source.id,
    fetched: result.jobs.length,
    inserted,
    updated,
    expired,
    present: present.size,
    duplicates,
  });

  return {
    sourceId: source.id,
    status: 'success',
    fetched: result.jobs.length,
    inserted,
    updated,
    expired,
    newJobIds,
  };
}

function findExistingJob(db: Database, job: NormalizedJob): JobRow | undefined {
  const byExternal = db
    .prepare(
      `SELECT id, source_id, external_id, content_hash, status, deadline_at, miss_count,
              first_seen_at, is_relevant, relevance_score
         FROM jobs WHERE source_id = ? AND external_id = ?`,
    )
    .get(job.sourceId, job.externalId) as JobRow | undefined;
  if (byExternal) return byExternal;

  // Same canonical URL: safe if it is our own row (an id changed upstream).
  const byUrl = db
    .prepare(
      `SELECT id, source_id, external_id, content_hash, status, deadline_at, miss_count,
              first_seen_at, is_relevant, relevance_score
         FROM jobs WHERE url = ?`,
    )
    .get(job.url) as JobRow | undefined;
  return byUrl;
}

function scheduleSuccess(
  db: Database,
  source: SourceConfig,
  sourceRow: SourceRow,
  now: number,
  etag: string | null,
  lastModified: string | null,
  nextRunAt: number | undefined,
): void {
  const interval = sourceRow.interval_seconds || source.intervalSeconds || 300;
  db.prepare(
    `UPDATE sources
        SET last_run_at = ?, last_success_at = ?, consecutive_failures = 0,
            last_error = NULL, etag = ?, last_modified = ?, next_run_at = ?
      WHERE id = ?`,
  ).run(
    now,
    now,
    etag,
    lastModified,
    nextRunAt ?? now + interval * 1_000,
    source.id,
  );
}

export interface SyncResult {
  seeded: number;
  disabled: number;
}

/**
 * Copy registry config into `sources` without clobbering runtime state
 * (schedule, ETag, failure counts). Sources removed from the registry are
 * disabled rather than deleted, preserving their jobs and links.
 */
export function syncSources(db: Database, sources: SourceConfig[]): SyncResult {
  const upsert = db.prepare(
    `INSERT INTO sources
       (id, company, adapter, listing_url, homepage_url, enabled, interval_seconds, meta)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       company = excluded.company,
       adapter = excluded.adapter,
       listing_url = excluded.listing_url,
       homepage_url = excluded.homepage_url,
       enabled = excluded.enabled,
       interval_seconds = excluded.interval_seconds,
       meta = excluded.meta`,
  );
  const now = Date.now();
  for (const source of sources) {
    upsert.run(
      source.id,
      source.company,
      source.adapter,
      source.listingUrl,
      source.homepageUrl ?? null,
      source.enabled === false ? 0 : 1,
      source.intervalSeconds ?? 300,
      JSON.stringify(source.meta ?? {}),
    );
  }
  const ids = sources.map((source) => source.id);
  let disabled = 0;
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(', ');
    const result = db
      .prepare(`UPDATE sources SET enabled = 0 WHERE id NOT IN (${placeholders})`)
      .run(...ids);
    disabled = Number(result.changes);
  }
  db.prepare('UPDATE sources SET next_run_at = ? WHERE enabled = 1 AND next_run_at = 0').run(now);
  return { seeded: sources.length, disabled };
}

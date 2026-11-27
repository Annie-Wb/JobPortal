-- 0001_init.sql — initial schema for the Lund Computer Engineering job portal.
--
-- Conventions:
--   * All timestamps are Unix epoch milliseconds (INTEGER, UTC).
--   * Booleans are INTEGER 0/1 because SQLite has no native boolean.
--   * JSON columns are TEXT validated with json_valid().
--   * Apply only through scripts/migrate.ts; never edit a migration that has shipped.
--
-- The migration runner sets PRAGMA user_version to the number in the filename
-- after the migration commits.

-- ---------------------------------------------------------------------------
-- Sources: one row per employer career page / ATS board we poll.
-- ---------------------------------------------------------------------------
CREATE TABLE sources (
  id                    TEXT PRIMARY KEY,              -- stable slug, e.g. 'axis'
  company               TEXT NOT NULL,                 -- display name, e.g. 'Axis Communications'
  adapter               TEXT NOT NULL,                 -- adapter id, e.g. 'workday'
  listing_url           TEXT NOT NULL,                 -- exact endpoint or careers page
  homepage_url          TEXT,                          -- human-facing careers page
  enabled               INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  interval_seconds      INTEGER NOT NULL DEFAULT 300 CHECK (interval_seconds >= 60),
  next_run_at           INTEGER NOT NULL DEFAULT 0,    -- scheduler cursor (epoch ms)
  last_run_at           INTEGER,
  last_success_at       INTEGER,
  etag                  TEXT,                          -- conditional GET state
  last_modified         TEXT,
  consecutive_failures  INTEGER NOT NULL DEFAULT 0,
  last_error            TEXT,
  meta                  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta))
) STRICT;

CREATE INDEX sources_schedule_idx ON sources (enabled, next_run_at);

-- ---------------------------------------------------------------------------
-- Jobs: append-only identity, mutable content. Never hard-delete a job: links
-- already marked as seen by users must keep resolving, and the original URL is
-- the user's path back to the employer.
-- ---------------------------------------------------------------------------
CREATE TABLE jobs (
  id                 INTEGER PRIMARY KEY,
  source_id          TEXT NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
  external_id        TEXT NOT NULL,                    -- ATS id, or 'url:<hash>' fallback
  fingerprint        TEXT NOT NULL,                    -- sha256(company|title|location), dedupe hint
  title              TEXT NOT NULL,
  company            TEXT NOT NULL,
  location           TEXT,
  location_key       TEXT,                             -- normalized, e.g. 'lund', 'malmo', 'remote'
  work_mode          TEXT CHECK (work_mode IN ('onsite', 'hybrid', 'remote')),
  employment_type    TEXT NOT NULL DEFAULT 'unknown'
                     CHECK (employment_type IN
                       ('summer', 'internship', 'part_time', 'thesis', 'trainee',
                        'full_time', 'other', 'unknown')),
  description        TEXT NOT NULL DEFAULT '',         -- plain text, tags stripped
  keywords           TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(keywords)),
  url                TEXT NOT NULL,                    -- canonical public posting URL
  apply_url          TEXT,
  published_at       INTEGER,
  deadline_at        INTEGER,
  first_seen_at      INTEGER NOT NULL,
  last_seen_at       INTEGER NOT NULL,
  miss_count         INTEGER NOT NULL DEFAULT 0,       -- successful runs where the job was absent
  content_hash       TEXT NOT NULL,                    -- sha256 of normalized content
  status             TEXT NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'stale', 'expired')), -- stale: 1-2 misses, shown; expired: hidden
  is_relevant        INTEGER NOT NULL DEFAULT 1 CHECK (is_relevant IN (0, 1)),
  relevance_score    INTEGER NOT NULL DEFAULT 0,
  relevance_reasons  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(relevance_reasons)),
  notified_at        INTEGER,                          -- set after the insert's notification decision
  raw                TEXT,                             -- trimmed debug payload (no recruiter PII), pruned after 30 days
  UNIQUE (source_id, external_id),
  UNIQUE (url)
) STRICT;

CREATE INDEX jobs_feed_idx       ON jobs (status, is_relevant, first_seen_at DESC, id DESC);
CREATE INDEX jobs_company_idx    ON jobs (company, first_seen_at DESC);
CREATE INDEX jobs_location_idx   ON jobs (location_key);
CREATE INDEX jobs_published_idx  ON jobs (published_at DESC);
CREATE INDEX jobs_deadline_idx   ON jobs (deadline_at) WHERE deadline_at IS NOT NULL;
CREATE INDEX jobs_fingerprint_idx ON jobs (fingerprint);
CREATE INDEX jobs_source_seen_idx ON jobs (source_id, last_seen_at);
CREATE INDEX jobs_notify_idx ON jobs (notified_at) WHERE notified_at IS NULL;

-- Full-text search. External-content FTS5 table kept in sync by triggers.
CREATE VIRTUAL TABLE jobs_fts USING fts5 (
  title,
  company,
  description,
  keywords,
  content = 'jobs',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER jobs_fts_ai AFTER INSERT ON jobs BEGIN
  INSERT INTO jobs_fts (rowid, title, company, description, keywords)
  VALUES (new.id, new.title, new.company, new.description, new.keywords);
END;

CREATE TRIGGER jobs_fts_ad AFTER DELETE ON jobs BEGIN
  INSERT INTO jobs_fts (jobs_fts, rowid, title, company, description, keywords)
  VALUES ('delete', old.id, old.title, old.company, old.description, old.keywords);
END;

CREATE TRIGGER jobs_fts_au AFTER UPDATE OF title, company, description, keywords ON jobs BEGIN
  INSERT INTO jobs_fts (jobs_fts, rowid, title, company, description, keywords)
  VALUES ('delete', old.id, old.title, old.company, old.description, old.keywords);
  INSERT INTO jobs_fts (rowid, title, company, description, keywords)
  VALUES (new.id, new.title, new.company, new.description, new.keywords);
END;

-- ---------------------------------------------------------------------------
-- Web Push subscriptions. Anonymous: no accounts, no emails, no user ids.
-- Stale endpoints are deleted on 404/410 from the push service.
-- ---------------------------------------------------------------------------
CREATE TABLE push_subscriptions (
  id               INTEGER PRIMARY KEY,
  endpoint         TEXT NOT NULL UNIQUE,
  p256dh           TEXT NOT NULL,
  auth             TEXT NOT NULL,
  expiration_time  INTEGER,
  created_at       INTEGER NOT NULL,
  last_success_at  INTEGER,
  failure_count    INTEGER NOT NULL DEFAULT 0,
  enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))
) STRICT;

CREATE INDEX push_subscriptions_enabled_idx
  ON push_subscriptions (enabled, failure_count);

-- ---------------------------------------------------------------------------
-- Ingest telemetry: one row per source run. Pruned to 30 days by the worker.
-- ---------------------------------------------------------------------------
CREATE TABLE ingest_runs (
  id           INTEGER PRIMARY KEY,
  source_id    TEXT NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT NOT NULL
               CHECK (status IN ('running', 'success', 'not_modified', 'error')),
  fetched      INTEGER NOT NULL DEFAULT 0,
  inserted     INTEGER NOT NULL DEFAULT 0,
  updated      INTEGER NOT NULL DEFAULT 0,
  expired      INTEGER NOT NULL DEFAULT 0,
  error        TEXT
) STRICT;

CREATE INDEX ingest_runs_source_idx ON ingest_runs (source_id, started_at DESC);
CREATE INDEX ingest_runs_started_idx ON ingest_runs (started_at DESC);

PRAGMA user_version = 1;

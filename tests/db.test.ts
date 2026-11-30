import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  closeDatabase,
  ensureDatabaseDirectory,
  migrate,
  openDatabase,
  readUserVersion,
  transaction,
} from '../src/lib/db';

const migrationsDir = join(process.cwd(), 'db/migrations');
const tempDirs: string[] = [];

function tempDatabase(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'jobportal-db-'));
  tempDirs.push(dir);
  return { dir, path: join(dir, 'jobs.db') };
}

function pragma(db: ReturnType<typeof openDatabase>, name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined;
  return row?.[name];
}

afterEach(() => {
  closeDatabase();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('database bootstrap', () => {
  it('applies the initial migration once and is idempotent', () => {
    const { path } = tempDatabase();
    const db = openDatabase(path);

    const first = migrate(db, migrationsDir);
    expect(first.from).toBe(0);
    expect(first.to).toBe(1);
    expect(first.applied).toEqual([1]);
    expect(readUserVersion(db)).toBe(1);

    const second = migrate(db, migrationsDir);
    expect(second.applied).toEqual([]);
    expect(second.to).toBe(1);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'jobs'").get(),
    ).toBeTruthy();
  });

  it('sets the connection pragmas required by the app', () => {
    const { path } = tempDatabase();
    const db = openDatabase(path);
    migrate(db, migrationsDir);

    expect(String(pragma(db, 'journal_mode')).toLowerCase()).toBe('wal');
    expect(Number(pragma(db, 'foreign_keys'))).toBe(1);
    const busyTimeout = db.prepare('PRAGMA busy_timeout').get() as { timeout: number };
    expect(busyTimeout.timeout).toBe(5000);
  });

  it('rolls back a failed transaction', () => {
    const { path } = tempDatabase();
    const db = openDatabase(path);
    migrate(db, migrationsDir);

    expect(() =>
      transaction(db, () => {
        db.prepare(
          `INSERT INTO sources (id, company, adapter, listing_url)
           VALUES ('x', 'X', 'html', 'https://example.com')`,
        ).run();
        throw new Error('boom');
      }),
    ).toThrow('boom');

    const row = db.prepare('SELECT COUNT(*) AS count FROM sources').get() as {
      count: number;
    };
    expect(row.count).toBe(0);
  });

  it('enforces the canonical URL uniqueness invariant', () => {
    const { path } = tempDatabase();
    const db = openDatabase(path);
    migrate(db, migrationsDir);

    db.prepare(
      `INSERT INTO sources (id, company, adapter, listing_url)
       VALUES ('a', 'A', 'html', 'https://a.example')`,
    ).run();
    db.prepare(
      `INSERT INTO sources (id, company, adapter, listing_url)
       VALUES ('b', 'B', 'html', 'https://b.example')`,
    ).run();

    const insert = db.prepare(
      `INSERT INTO jobs
         (source_id, external_id, fingerprint, title, company, url,
          first_seen_at, last_seen_at, content_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const now = Date.now();
    insert.run('a', '1', 'f1', 'Embedded developer', 'A', 'https://example.com/job/1', now, now, 'h1');

    expect(() =>
      insert.run('b', '2', 'f2', 'Embedded developer', 'B', 'https://example.com/job/1', now, now, 'h2'),
    ).toThrow();
  });

  it('keeps the FTS index in sync with jobs', () => {
    const { path } = tempDatabase();
    const db = openDatabase(path);
    migrate(db, migrationsDir);

    db.prepare(
      `INSERT INTO sources (id, company, adapter, listing_url)
       VALUES ('a', 'A', 'html', 'https://a.example')`,
    ).run();
    const now = Date.now();
    db.prepare(
      `INSERT INTO jobs
         (source_id, external_id, fingerprint, title, company, description, keywords, url,
          first_seen_at, last_seen_at, content_hash)
       VALUES ('a', '1', 'f1', 'Embedded developer', 'A', 'C and Rust on Linux', '["rust"]',
               'https://example.com/job/1', ?, ?, 'h1')`,
    ).run(now, now);

    const hit = db
      .prepare("SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH 'embedded'")
      .get() as { rowid: number } | undefined;
    expect(hit?.rowid).toBe(1);

    db.prepare("UPDATE jobs SET title = 'Data engineer' WHERE id = 1").run();
    const old = db
      .prepare("SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH 'embedded'")
      .get() as { rowid: number } | undefined;
    const fresh = db
      .prepare("SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH 'engineer'")
      .get() as { rowid: number } | undefined;
    expect(old).toBeUndefined();
    expect(fresh?.rowid).toBe(1);
  });

  it('creates a missing database directory', () => {
    const { dir } = tempDatabase();
    const nested = join(dir, 'a', 'b', 'jobs.db');
    ensureDatabaseDirectory(nested);
    const db = openDatabase(nested);
    migrate(db, migrationsDir);
    expect(readUserVersion(db)).toBe(1);
  });
});

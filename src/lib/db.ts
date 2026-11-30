import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { getConfig } from './config';

export type Database = DatabaseSync;

const MIGRATION_FILE = /^(\d+)_[A-Za-z0-9._-]+\.sql$/;

let database: DatabaseSync | undefined;
let databasePath: string | undefined;
const statementCache = new Map<string, StatementSync>();

/**
 * Open a database and apply the pragmas every process must use. WAL is a
 * persistent property of the file; the rest are per connection.
 */
export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  configureDatabase(db);
  return db;
}

export function configureDatabase(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
}

/** Process-wide connection used by the web server and the worker. */
export function getDatabase(): DatabaseSync {
  if (!database) {
    const config = getConfig();
    database = openDatabase(config.databasePath);
    databasePath = config.databasePath;
  }
  return database;
}

/** Close the process-wide connection; primarily for tests and graceful shutdown. */
export function closeDatabase(): void {
  statementCache.clear();
  database?.close();
  database = undefined;
  databasePath = undefined;
}

/** Prepared statements are safe to reuse for the lifetime of a connection. */
export function prepare(sql: string): StatementSync {
  const db = getDatabase();
  let statement = statementCache.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    statementCache.set(sql, statement);
  }
  return statement;
}

/**
 * Run `fn` in a write transaction. `BEGIN IMMEDIATE` claims the write lock up
 * front so two workers do not deadlock halfway through a source run.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The transaction may already be rolled back by SQLite; preserve the
      // original error, which is the useful one.
    }
    throw error;
  }
}

export interface MigrationResult {
  from: number;
  to: number;
  applied: number[];
}

/**
 * Apply `db/migrations/*.sql` in filename order. Each migration and its
 * `user_version` bump commit atomically, so an interrupted run is safe to
 * re-run.
 */
export function migrate(db: DatabaseSync, migrationsDir: string): MigrationResult {
  const from = readUserVersion(db);
  const migrations = listMigrations(migrationsDir).filter((m) => m.version > from);

  for (const migration of migrations) {
    const sql = readFileSync(migration.path, 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      // The number comes from the validated filename, never from user input.
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Preserve the migration error.
      }
      throw new Error(
        `Migration ${migration.filename} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    }
  }

  const to = readUserVersion(db);
  return { from, to, applied: migrations.map((m) => m.version) };
}

export function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as
    | { user_version?: number }
    | undefined;
  return Number(row?.user_version ?? 0);
}

export interface MigrationFile {
  version: number;
  filename: string;
  path: string;
}

/** Parse and sort migration filenames; duplicate versions are a hard error. */
export function listMigrations(migrationsDir: string): MigrationFile[] {
  if (!existsSync(migrationsDir)) {
    throw new Error(`migrations directory does not exist: ${migrationsDir}`);
  }
  const files: MigrationFile[] = [];
  for (const filename of readdirSync(migrationsDir)) {
    const match = MIGRATION_FILE.exec(filename);
    if (!match) continue;
    files.push({
      version: Number(match[1]),
      filename,
      path: join(migrationsDir, filename),
    });
  }
  files.sort((a, b) => a.version - b.version || a.filename.localeCompare(b.filename));
  for (let i = 1; i < files.length; i += 1) {
    if (files[i]!.version === files[i - 1]!.version) {
      throw new Error(`duplicate migration version ${files[i]!.version}`);
    }
  }
  return files;
}

/** Create the parent directory for a database path; used by the migrate CLI. */
export function ensureDatabaseDirectory(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}

/** Exposed so tests can assert the connection actually points at the file. */
export function getDatabasePath(): string | undefined {
  return databasePath;
}

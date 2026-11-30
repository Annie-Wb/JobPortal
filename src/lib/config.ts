import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AppConfig } from './types';

const DEFAULT_DATABASE_PATH = './data/jobs.db';
const DEFAULT_SITE_URL = 'http://localhost:4321';
const DEFAULT_USER_AGENT =
  'JobPortal/0.1 (+https://example.com/about; contact@example.com)';
const DEFAULT_BROWSER_TIMEOUT_MS = 45_000;
const DEFAULT_BROWSER_PROFILE_DIR = './data/browser-profile';

const LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error'] as const);

type LogLevel = AppConfig['logLevel'];

export interface LoadConfigOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** Check that the DB parent directory exists and is writable (default true). */
  requireDatabase?: boolean;
}

function fail(message: string): never {
  throw new Error(`Invalid configuration: ${message}`);
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    fail(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function parseSiteUrl(value: string | undefined): string {
  const raw = value?.trim() || DEFAULT_SITE_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail(`SITE_URL is not a valid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail('SITE_URL must use http or https');
  }
  if (url.search || url.hash) {
    fail('SITE_URL must not contain a query string or fragment');
  }
  if (url.username || url.password) {
    fail('SITE_URL must not contain credentials');
  }
  if (url.pathname !== '/') {
    fail('SITE_URL must be an origin without a path');
  }
  // A trailing slash makes `new URL(path, siteUrl)` behave inconsistently.
  return url.toString().replace(/\/$/, '');
}

function parseLogLevel(value: string | undefined): LogLevel {
  const level = (value?.trim().toLowerCase() || 'info') as LogLevel;
  if (!LOG_LEVELS.has(level)) {
    fail(`LOG_LEVEL must be one of ${[...LOG_LEVELS].join(', ')}`);
  }
  return level;
}

function checkDatabasePath(databasePath: string): void {
  const dir = dirname(databasePath);
  if (!existsSync(dir)) {
    fail(
      `database directory does not exist: ${dir}. Run \`npm run db:migrate\` first.`,
    );
  }
  const dirStat = statSync(dir);
  if (!dirStat.isDirectory()) {
    fail(`database parent is not a directory: ${dir}`);
  }
  try {
    accessSync(dir, constants.W_OK);
  } catch {
    fail(`database directory is not writable: ${dir}`);
  }
  if (existsSync(databasePath)) {
    const fileStat = statSync(databasePath);
    if (!fileStat.isFile()) fail(`DATABASE_PATH is not a file: ${databasePath}`);
    try {
      accessSync(databasePath, constants.R_OK | constants.W_OK);
    } catch {
      fail(`database file is not readable/writable: ${databasePath}`);
    }
  }
}

function parseContactEmail(value: string | undefined): string | null {
  const email = value?.trim();
  if (!email) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fail('CONTACT_EMAIL must be a plain email address');
  }
  return email;
}

function parseBrowserBackend(value: string | undefined): 'browse' | 'playwright' {
  const backend = value?.trim().toLowerCase() || 'browse';
  if (backend !== 'browse' && backend !== 'playwright') {
    fail('BROWSER_BACKEND must be browse or playwright');
  }
  return backend;
}

function parseVapidKey(value: string | undefined): string | null {
  const key = value?.trim();
  return key ? key : null;
}

/**
 * Read and validate configuration once per process. Throws a clear error rather
 * than letting the app start with an unusable DB or a malformed public URL.
 */
export function loadConfig(options: LoadConfigOptions = {}): AppConfig {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const requireDatabase = options.requireDatabase ?? true;

  const databasePath = resolve(cwd, env.DATABASE_PATH?.trim() || DEFAULT_DATABASE_PATH);
  if (requireDatabase) checkDatabasePath(databasePath);

  return {
    databasePath,
    siteUrl: parseSiteUrl(env.SITE_URL),
    host: env.HOST?.trim() || '127.0.0.1',
    trustedHosts: (env.TRUSTED_HOSTS ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
    port: parseInteger(env.PORT, 4321, 'PORT', 1, 65_535),
    contactEmail: parseContactEmail(env.CONTACT_EMAIL),
    browserBackend: parseBrowserBackend(env.BROWSER_BACKEND),
    browserBin: env.BROWSER_BIN?.trim() || 'browse',
    browserTimeoutMs: parseInteger(
      env.BROWSER_TIMEOUT_MS,
      DEFAULT_BROWSER_TIMEOUT_MS,
      'BROWSER_TIMEOUT_MS',
      5_000,
      120_000,
    ),
    browserProfileDir: resolve(
      cwd,
      env.BROWSER_PROFILE_DIR?.trim() || DEFAULT_BROWSER_PROFILE_DIR,
    ),
    playwrightExecutablePath: parseVapidKey(env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH),
    vapidPublicKey: parseVapidKey(env.VAPID_PUBLIC_KEY),
    vapidPrivateKey: parseVapidKey(env.VAPID_PRIVATE_KEY),
    vapidSubject: env.VAPID_SUBJECT?.trim() || 'mailto:you@example.com',
    ingestConcurrency: parseInteger(env.INGEST_CONCURRENCY, 6, 'INGEST_CONCURRENCY', 1, 32),
    ingestUserAgent: env.INGEST_USER_AGENT?.trim() || DEFAULT_USER_AGENT,
    logLevel: parseLogLevel(env.LOG_LEVEL),
  };
}

let cached: AppConfig | undefined;

/** Process-wide config; useful for route handlers and the worker. */
export function getConfig(): AppConfig {
  cached ??= loadConfig();
  return cached;
}

/** Test-only reset for the process-wide cache. */
export function resetConfigCache(): void {
  cached = undefined;
}

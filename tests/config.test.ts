import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/lib/config';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jobportal-config-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('loadConfig', () => {
  it('resolves a relative database path against the working directory', () => {
    const cwd = tempDir();
    const config = loadConfig({
      cwd,
      requireDatabase: false,
      env: { DATABASE_PATH: './data/jobs.db' } as NodeJS.ProcessEnv,
    });
    expect(config.databasePath).toBe(resolve(cwd, 'data/jobs.db'));
  });

  it('rejects an invalid or non-http SITE_URL', () => {
    expect(() =>
      loadConfig({ requireDatabase: false, env: { SITE_URL: 'not a url' } as NodeJS.ProcessEnv }),
    ).toThrow(/SITE_URL/);

    expect(() =>
      loadConfig({
        requireDatabase: false,
        env: { SITE_URL: 'ftp://example.com' } as NodeJS.ProcessEnv,
      }),
    ).toThrow(/http/);
  });

  it('trims a trailing slash from SITE_URL', () => {
    const config = loadConfig({
      requireDatabase: false,
      env: { SITE_URL: 'https://jobs.example.com/' } as NodeJS.ProcessEnv,
    });
    expect(config.siteUrl).toBe('https://jobs.example.com');
  });

  it('parses browser/contact defaults and overrides', () => {
    const defaults = loadConfig({ requireDatabase: false, env: {} as NodeJS.ProcessEnv });
    expect(defaults.browserBackend).toBe('browse');
    expect(defaults.browserTimeoutMs).toBe(45_000);
    expect(defaults.contactEmail).toBeNull();

    const custom = loadConfig({
      requireDatabase: false,
      env: {
        BROWSER_BACKEND: 'playwright',
        BROWSER_TIMEOUT_MS: '60000',
        CONTACT_EMAIL: 'jobs@example.com',
        PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: '/usr/bin/chromium',
      } as NodeJS.ProcessEnv,
    });
    expect(custom.browserBackend).toBe('playwright');
    expect(custom.browserTimeoutMs).toBe(60_000);
    expect(custom.contactEmail).toBe('jobs@example.com');
    expect(custom.playwrightExecutablePath).toBe('/usr/bin/chromium');
  });

  it('rejects credentials or a path in SITE_URL', () => {
    for (const siteUrl of [
      'https://user:pass@jobs.example.com',
      'https://jobs.example.com/app',
    ]) {
      expect(() => loadConfig({ requireDatabase: false, env: { SITE_URL: siteUrl } })).toThrow(
        /SITE_URL/,
      );
    }
  });

  it('fails fast when the database directory is missing', () => {
    const cwd = tempDir();
    expect(() =>
      loadConfig({
        cwd,
        env: { DATABASE_PATH: './missing/jobs.db' } as NodeJS.ProcessEnv,
      }),
    ).toThrow(/db:migrate/);
  });

  it('parses bounded integers and the log level', () => {
    const config = loadConfig({
      requireDatabase: false,
      env: {
        PORT: '8080',
        INGEST_CONCURRENCY: '3',
        LOG_LEVEL: 'warn',
      } as NodeJS.ProcessEnv,
    });
    expect(config.port).toBe(8080);
    expect(config.ingestConcurrency).toBe(3);
    expect(config.logLevel).toBe('warn');

    expect(() =>
      loadConfig({
        requireDatabase: false,
        env: { PORT: '70000' } as NodeJS.ProcessEnv,
      }),
    ).toThrow(/PORT/);
    expect(() =>
      loadConfig({
        requireDatabase: false,
        env: { LOG_LEVEL: 'verbose' } as NodeJS.ProcessEnv,
      }),
    ).toThrow(/LOG_LEVEL/);
  });

  it('defaults to loopback and parses trusted hosts', () => {
    const config = loadConfig({
      requireDatabase: false,
      env: { TRUSTED_HOSTS: 'jobs.example.com, admin.example.com' } as NodeJS.ProcessEnv,
    });
    expect(config.host).toBe('127.0.0.1');
    expect(config.trustedHosts).toEqual(['jobs.example.com', 'admin.example.com']);
  });

  it('leaves VAPID optional for the web process', () => {
    const config = loadConfig({ requireDatabase: false, env: {} as NodeJS.ProcessEnv });
    expect(config.vapidPublicKey).toBeNull();
    expect(config.vapidPrivateKey).toBeNull();
    expect(config.vapidSubject).toMatch(/^mailto:/);
  });
});

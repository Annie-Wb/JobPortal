/**
 * Browser lane — use a real Chromium for public pages that curl cannot read
 * (JS-only listings, Akamai/Cloudflare edge blocks). Two backends are planned:
 *
 *   - `browse`: the OpenCode Browse CLI + extension (real signed-in browser,
 *     background tabs, human handoff). Best for local development/discovery.
 *   - `playwright`: a headless Chromium in the worker container for unattended
 *     polling (implemented in M7).
 *
 * This module implements the `browse` backend (CLI 0.1+). It must never be
 * called from the web process and must not be used to bypass a login, captcha,
 * robots disallow or ban. Only public/authorized pages, one tab at a time, low
 * frequency.
 */

import { spawnSync } from 'node:child_process';
import type {
  AppConfig,
  BrowserExtractResult,
  BrowserFetcher,
  BrowserResult,
} from './types';
import { createPlaywrightFetcher } from './browser-playwright';

export interface BrowseFetcherOptions {
  /** `browse` binary; defaults to $BROWSER_BIN or `browse`. */
  bin?: string;
  /** Per-page navigation timeout. */
  timeoutMs?: number;
  /** Extra settle time after DOMContentLoaded for client-side rendering. */
  waitMs?: number;
  /** Retries for transient browser/network failures (default 1). */
  retries?: number;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function renderScript(url: string, waitMs: number, timeoutMs: number): string {
  return `
const response = await page.goto(${JSON.stringify(url)}, {
  waitUntil: 'domcontentloaded',
  timeout: ${Math.max(5_000, timeoutMs)},
});
await page.waitForTimeout(${Math.max(0, waitMs)});
const value = {
  status: response ? response.status() : 0,
  finalUrl: page.url(),
  html: await page.content(),
};
await page.close().catch(() => {});
return value;
`;
}

function extractScript(url: string, body: string, waitMs: number, timeoutMs: number): string {
  const extraction = `(async () => {\n${body}\n})()`;
  return `
const response = await page.goto(${JSON.stringify(url)}, {
  waitUntil: 'domcontentloaded',
  timeout: ${Math.max(5_000, timeoutMs)},
});
await page.waitForTimeout(${Math.max(0, waitMs)});
const result = await page.evaluate(${JSON.stringify(extraction)});
const value = {
  status: response ? response.status() : 0,
  finalUrl: page.url(),
  value: result,
};
await page.close().catch(() => {});
return value;
`;
}

/**
 * Browse 0.1+ takes JavaScript as a positional argument and prints the returned
 * JSON value directly. It no longer accepts `--rm`/`--file`; keep this wrapper
 * in sync with `browse execute --help`.
 */
function executeScript(bin: string, source: string, timeoutMs: number): unknown {
  const result = spawnSync(
    bin,
    ['execute', source, `--timeoutMs=${timeoutMs}`],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: timeoutMs + 30_000,
    },
  );

  if (result.error) {
    throw new Error(
      `browse is not available (${errorMessage(result.error)}). Install it with ` +
        '`npx @opencode/browse install` or set BROWSER_BIN.',
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `browse exited ${result.status}: ${(result.stderr || '').trim().slice(0, 500)}`,
    );
  }
  const output = (result.stdout || '').trim();
  if (!output) throw new Error('browse returned no output');
  // Browse can prefix `tab: <id>` and append a human-readable `Page: ...`
  // summary. Find the JSON line in between; HTML newlines are escaped.
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    if (!/^[[{"\d-]/.test(line)) continue;
    try {
      return JSON.parse(line) as unknown;
    } catch {
      // Keep looking: a log line can begin with a digit or quote.
    }
  }
  throw new Error(`browse returned non-JSON output: ${output.slice(0, 300)}`);
}

async function withRetries<T>(
  retries: number,
  run: (attempt: number) => Promise<T> | T,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await run(attempt);
    } catch (error) {
      lastError = error;
      if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export function createBrowseFetcher(options: BrowseFetcherOptions = {}): BrowserFetcher {
  const bin = options.bin ?? process.env.BROWSER_BIN ?? 'browse';
  const retries = Math.max(0, options.retries ?? 1);

  const readOptions = (overrides: { timeoutMs?: number; waitMs?: number }) => ({
    timeoutMs: overrides.timeoutMs ?? options.timeoutMs ?? 45_000,
    waitMs: overrides.waitMs ?? options.waitMs ?? 2_500,
  });

  return {
    async get(url, overrides = {}): Promise<BrowserResult> {
      const { timeoutMs, waitMs } = readOptions(overrides);
      return withRetries(retries, () => {
        const value = executeScript(bin, renderScript(url, waitMs, timeoutMs), timeoutMs) as
          | Partial<BrowserResult>
          | undefined;
        if (!value || typeof value.html !== 'string' || typeof value.finalUrl !== 'string') {
          throw new Error('browse returned no page HTML');
        }
        return {
          status: typeof value.status === 'number' ? value.status : 0,
          finalUrl: value.finalUrl,
          html: value.html,
        };
      });
    },

    async extract<T = unknown>(
      url: string,
      body: string,
      overrides: { timeoutMs?: number; waitMs?: number } = {},
    ): Promise<BrowserExtractResult<T>> {
      const { timeoutMs, waitMs } = readOptions(overrides);
      return withRetries(retries, () => {
        const value = executeScript(bin, extractScript(url, body, waitMs, timeoutMs), timeoutMs) as
          | Partial<BrowserExtractResult<T>>
          | undefined;
        if (!value || typeof value.finalUrl !== 'string' || !('value' in value)) {
          throw new Error('browse returned no extraction value');
        }
        return {
          status: typeof value.status === 'number' ? value.status : 0,
          finalUrl: value.finalUrl,
          value: value.value as T,
        };
      });
    },
  };
}


/** Pick the configured browser backend. Only workers with browser sources call this. */
export function createBrowserFetcher(config: AppConfig): BrowserFetcher {
  if (config.browserBackend === 'playwright') {
    return createPlaywrightFetcher({
      executablePath: config.playwrightExecutablePath,
      profileDir: config.browserProfileDir,
      timeoutMs: config.browserTimeoutMs,
    });
  }
  return createBrowseFetcher({
    bin: config.browserBin,
    timeoutMs: config.browserTimeoutMs,
  });
}

import { mkdirSync } from 'node:fs';
import { chromium, type BrowserContext } from 'playwright-core';
import type { BrowserExtractResult, BrowserFetcher, BrowserResult } from './types';

export interface PlaywrightFetcherOptions {
  /** System Chromium/Chrome executable. Playwright-core has no bundled browser. */
  executablePath?: string | null;
  /** Persistent profile so consent/locale cookies survive between runs. */
  profileDir: string;
  timeoutMs?: number;
  waitMs?: number;
  headless?: boolean;
  /** Add --no-sandbox for containers; required in most Docker runtimes. */
  noSandbox?: boolean;
}

/**
 * Production browser backend. One persistent Chromium context, one page at a
 * time, public/authorized pages only. This is deliberately separate from the
 * HTTP adapter path: a browser source must opt in with `fetchMode: 'browser'`.
 */
export function createPlaywrightFetcher(
  options: PlaywrightFetcherOptions,
): BrowserFetcher {
  const timeoutMs = Math.max(5_000, options.timeoutMs ?? 45_000);
  const waitMs = Math.max(0, options.waitMs ?? 2_500);
  const args = [
    '--disable-dev-shm-usage',
    '--disable-gpu',
    ...(options.noSandbox === false ? [] : ['--no-sandbox']),
  ];

  let contextPromise: Promise<BrowserContext> | null = null;

  async function getContext(): Promise<BrowserContext> {
    if (contextPromise) return contextPromise;
    mkdirSync(options.profileDir, { recursive: true });
    contextPromise = chromium
      .launchPersistentContext(options.profileDir, {
        headless: options.headless ?? true,
        executablePath: options.executablePath ?? undefined,
        args,
        timeout: timeoutMs,
        acceptDownloads: false,
      })
      .catch((error: unknown) => {
        contextPromise = null;
        throw error;
      });
    return contextPromise;
  }

  async function withPage<T>(run: (page: Awaited<ReturnType<BrowserContext['newPage']>>) => Promise<T>): Promise<T> {
    const context = await getContext();
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    try {
      return await run(page);
    } finally {
      await page.close().catch(() => {});
    }
  }

  return {
    async get(url, overrides = {}): Promise<BrowserResult> {
      const wait = overrides.waitMs ?? waitMs;
      return withPage(async (page) => {
        const response = await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: overrides.timeoutMs ?? timeoutMs,
        });
        await page.waitForTimeout(Math.max(0, wait));
        return {
          status: response?.status() ?? 0,
          finalUrl: page.url(),
          html: await page.content(),
        };
      });
    },

    async extract<T = unknown>(
      url: string,
      body: string,
      overrides: { timeoutMs?: number; waitMs?: number } = {},
    ): Promise<BrowserExtractResult<T>> {
      const wait = overrides.waitMs ?? waitMs;
      return withPage(async (page) => {
        const response = await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: overrides.timeoutMs ?? timeoutMs,
        });
        await page.waitForTimeout(Math.max(0, wait));
        const value = await page.evaluate(`(async () => { ${body} })()`);
        return {
          status: response?.status() ?? 0,
          finalUrl: page.url(),
          value: value as T,
        };
      });
    },

    async close(): Promise<void> {
      if (!contextPromise) return;
      const context = await contextPromise.catch(() => null);
      contextPromise = null;
      await context?.close().catch(() => {});
    },
  };
}

import type { FetchLike } from '../types';

export interface HttpClientOptions {
  userAgent: string;
  timeoutMs?: number;
  retries?: number;
  maxPerHost?: number;
  /** Injectable for tests; defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

export class HttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly url: string;

  constructor(status: number, url: string, retryAfterMs: number | null = null) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.min(Math.max(0, date - Date.now()), 30_000);
  return null;
}

function isRetryable(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** A tiny per-host queue so a source cannot fan out into a burst. */
class HostLimiter {
  private readonly limit: number;
  private readonly active = new Map<string, number>();
  private readonly queues = new Map<string, Array<() => void>>();

  constructor(limit: number) {
    this.limit = limit;
  }

  async acquire(host: string): Promise<() => void> {
    const current = this.active.get(host) ?? 0;
    if (current < this.limit) {
      this.active.set(host, current + 1);
      return () => this.release(host);
    }
    await new Promise<void>((resolve) => {
      const queue = this.queues.get(host) ?? [];
      queue.push(resolve);
      this.queues.set(host, queue);
    });
    return () => this.release(host);
  }

  private release(host: string): void {
    const queue = this.queues.get(host);
    if (queue?.length) {
      const next = queue.shift()!;
      next();
      return;
    }
    const current = this.active.get(host) ?? 1;
    if (current <= 1) this.active.delete(host);
    else this.active.set(host, current - 1);
  }
}

/**
 * Politeness wrapper around fetch: timeout, two retries with exponential
 * backoff, Retry-After support and a per-host concurrency cap. It never follows
 * user-supplied URLs; adapters call it only with registry endpoints.
 */
export function createHttpClient(options: HttpClientOptions): FetchLike {
  const baseFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const retries = Math.max(0, options.retries ?? 2);
  const limiter = new HostLimiter(options.maxPerHost ?? 2);
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  return async (input, init = {}) => {
    const url = input;
    const host = (() => {
      try {
        return new URL(url).host;
      } catch {
        throw new Error(`invalid URL passed to HTTP client: ${url}`);
      }
    })();

    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const release = await limiter.acquire(host);
      try {
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const signal = init.signal
          ? AbortSignal.any([init.signal, timeoutSignal])
          : timeoutSignal;
        const response = await baseFetch(input, {
          ...init,
          signal,
          headers: {
            'user-agent': options.userAgent,
            accept: 'application/json, text/html;q=0.9, */*;q=0.8',
            ...init.headers,
          },
        });

        if (response.status === 304) return response;
        if (!response.ok && isRetryable(response.status)) {
          const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
          lastError = new HttpError(response.status, url, retryAfterMs);
          if (attempt < retries) {
            const backoff = retryAfterMs ?? Math.min(250 * 2 ** attempt, 4_000);
            await sleep(backoff);
            continue;
          }
        }
        return response;
      } catch (error) {
        lastError = error;
        if (attempt < retries) {
          await sleep(Math.min(250 * 2 ** attempt, 4_000));
          continue;
        }
      } finally {
        release();
      }
    }

    if (lastError instanceof Error) throw lastError;
    throw new Error(`request failed: ${url}`);
  };
}

import { getDatabase, closeDatabase } from '../src/lib/db';
import { getConfig } from '../src/lib/config';
import { syncSources, ingestSource } from '../src/lib/ingest';
import { createLogger } from '../src/lib/log';
import { createHttpClient } from '../src/lib/sources/http';
import { createBrowserFetcher } from '../src/lib/browser';
import { notifyNewJobs } from '../src/lib/notify';
import { SOURCE_REGISTRY, getSource } from '../src/lib/sources/registry';

const config = getConfig();
const log = createLogger(config.logLevel);
const db = getDatabase();
const fetch = createHttpClient({ userAgent: config.ingestUserAgent });
const browser = SOURCE_REGISTRY.some(
  (source) => source.enabled && source.fetchMode === 'browser',
)
  ? createBrowserFetcher(config)
  : undefined;
let stopping = false;
let current: string | null = null;

syncSources(db, SOURCE_REGISTRY);
log.info('worker started', { database: config.databasePath, sources: SOURCE_REGISTRY.length });

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requestStop(signal: string): void {
  if (stopping) return;
  stopping = true;
  log.info('worker stopping', { signal, current });
}

process.on('SIGTERM', () => requestStop('SIGTERM'));
process.on('SIGINT', () => requestStop('SIGINT'));

async function runOnce(): Promise<boolean> {
  const now = Date.now();
  const due = db
    .prepare(
      `SELECT id FROM sources
        WHERE enabled = 1 AND next_run_at <= ?
        ORDER BY next_run_at ASC
        LIMIT 1`,
    )
    .get(now) as { id: string } | undefined;
  if (!due) return false;

  // Lease the source so a second worker process does not pick it up.
  db.prepare('UPDATE sources SET next_run_at = ? WHERE id = ?').run(now + 300_000, due.id);

  let source;
  try {
    source = getSource(due.id);
  } catch {
    db.prepare('UPDATE sources SET enabled = 0, last_error = ? WHERE id = ?').run(
      'source removed from registry',
      due.id,
    );
    log.warn('disabled source missing from registry', { sourceId: due.id });
    return true;
  }

  current = due.id;
  const result = await ingestSource(db, source, { fetch, log, browser });
  current = null;

  if (result.status !== 'error') {
    const interval = (source.intervalSeconds ?? 300) * 1_000;
    const jitter = 0.9 + Math.random() * 0.2;
    db.prepare('UPDATE sources SET next_run_at = ? WHERE id = ?').run(
      Date.now() + Math.round(interval * jitter),
      source.id,
    );
  }
  if (result.newJobIds.length > 0) {
    const push = await notifyNewJobs(db, result.newJobIds, config);
    log.info('push fan-out', { sourceId: source.id, ...push });
  }
  log.info('source run finished', { ...result });
  return true;
}

async function main(): Promise<void> {
  while (!stopping) {
    try {
      const ran = await runOnce();
      if (!ran) await sleep(1_000);
    } catch (error) {
      log.error('worker loop error', {
        error: error instanceof Error ? error.message : String(error),
      });
      await sleep(5_000);
    }
  }
  await browser?.close?.();
  closeDatabase();
  log.info('worker stopped');
}

await main();

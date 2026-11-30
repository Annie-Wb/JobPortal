import { loadConfig } from '../src/lib/config';
import { openDatabase } from '../src/lib/db';
import { ingestSource, normalizeRawJob, syncSources } from '../src/lib/ingest';
import { createLogger } from '../src/lib/log';
import { createHttpClient } from '../src/lib/sources/http';
import { createBrowserFetcher } from '../src/lib/browser';
import { SOURCE_REGISTRY, getAdapter, getSource } from '../src/lib/sources/registry';

if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

const args = process.argv.slice(2);
const sourceId = args.find((arg) => !arg.startsWith('--'));
if (!sourceId) {
  console.error('usage: npm run ingest -- <source-id> [--force] [--dry-run]');
  process.exit(2);
}
const force = args.includes('--force');
const dryRun = args.includes('--dry-run');

const config = loadConfig();
const log = createLogger(config.logLevel);
const source = getSource(sourceId);
const fetch = createHttpClient({ userAgent: config.ingestUserAgent });
const browser = source.fetchMode === 'browser' ? createBrowserFetcher(config) : undefined;

if (dryRun) {
  const adapter = getAdapter(source);
  const result = await adapter.fetchJobs({
    source,
    fetch,
    log,
    state: { etag: null, lastModified: null },
    knownExternalIds: new Set(),
    refreshDetails: true,
    signal: AbortSignal.timeout(60_000),
  });
  const preview = result.jobs.slice(0, 10).map((job) => {
    const normalized = normalizeRawJob(job, source);
    return {
      externalId: normalized.externalId,
      title: normalized.title,
      location: normalized.location,
      type: normalized.employmentType,
      score: normalized.relevanceScore,
      relevant: normalized.isRelevant,
      url: normalized.url,
    };
  });
  console.log(
    JSON.stringify(
      {
        dryRun: true,
        source: source.id,
        fetched: result.jobs.length,
        present: result.presentExternalIds.length,
        notModified: result.notModified ?? false,
        preview,
      },
      null,
      2,
    ),
  );
  await browser?.close?.();
  process.exit(0);
}

const db = openDatabase(config.databasePath);
try {
  syncSources(db, SOURCE_REGISTRY);
  const result = await ingestSource(db, source, { fetch, log, refreshDetails: force });
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'error') process.exitCode = 1;
} finally {
  await browser?.close?.();
  db.close();
}

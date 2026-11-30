import { loadConfig } from '../src/lib/config';
import { openDatabase } from '../src/lib/db';
import { normalizeRawJob } from '../src/lib/ingest';
import { createLogger } from '../src/lib/log';
import { createHttpClient } from '../src/lib/sources/http';
import { createBrowserFetcher } from '../src/lib/browser';
import { getAdapter, getSource } from '../src/lib/sources/registry';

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
  console.error('usage: npm run sources:check -- <source-id> [--json]');
  process.exit(2);
}
const asJson = args.includes('--json');

const config = loadConfig();
const log = createLogger(config.logLevel);
const source = getSource(sourceId);
const adapter = getAdapter(source);
const fetch = createHttpClient({ userAgent: config.ingestUserAgent });
const browser = source.fetchMode === 'browser' ? createBrowserFetcher(config) : undefined;

const db = openDatabase(config.databasePath);
let knownExternalIds = new Set<string>();
try {
  const rows = db
    .prepare('SELECT external_id FROM jobs WHERE source_id = ?')
    .all(source.id) as Array<{ external_id: string }>;
  knownExternalIds = new Set(rows.map((row) => row.external_id));
} finally {
  db.close();
}

const result = await adapter.fetchJobs({
  source,
  fetch,
  log,
  browser,
  state: { etag: null, lastModified: null },
  knownExternalIds,
  refreshDetails: true,
  signal: AbortSignal.timeout(120_000),
});
await browser?.close?.();

const normalized = result.jobs.map((job) => normalizeRawJob(job, source));
const relevant = normalized.filter((job) => job.isRelevant);
const summary = {
  source: source.id,
  fetched: result.jobs.length,
  present: result.presentExternalIds.length,
  relevant: relevant.length,
  notModified: result.notModified ?? false,
  sample: relevant.slice(0, 10).map((job) => ({
    title: job.title,
    location: job.location,
    type: job.employmentType,
    score: job.relevanceScore,
    reasons: job.relevanceReasons,
  })),
};

if (asJson) console.log(JSON.stringify(summary, null, 2));
else {
  console.log(
    `${source.id}: fetched ${summary.fetched}, present ${summary.present}, relevant ${summary.relevant}`,
  );
  for (const job of summary.sample) {
    console.log(
      `- ${job.title} | ${job.location ?? '?'} | ${job.type} | score ${job.score} | ${job.reasons.join(', ')}`,
    );
  }
}

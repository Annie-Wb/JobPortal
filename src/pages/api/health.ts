import type { APIRoute } from 'astro';
import { getDatabase } from '../../lib/db';
import { classifySourceError } from '../../lib/source-error';

export const prerender = false;

interface HealthBody {
  ok: boolean;
  database: 'ok' | 'error';
  version: number | null;
  failingSources: number | null;
  blockedSources: Array<{ sourceId: string; blockType: string; failures: number }>;
  zeroParseSources: string[];
  error?: string;
}

export const GET: APIRoute = ({ url }) => {
  const body: HealthBody = {
    ok: false,
    database: 'error',
    version: null,
    failingSources: null,
    blockedSources: [],
    zeroParseSources: [],
  };

  try {
    const db = getDatabase();
    db.prepare('SELECT 1 AS ok').get();

    if (url.searchParams.get('deep') === '1') {
      const check = db.prepare('PRAGMA quick_check').get() as
        | { quick_check?: string }
        | undefined;
      if (check?.quick_check !== 'ok') {
        throw new Error(`quick_check: ${check?.quick_check ?? 'unknown'}`);
      }
    }

    const version = db.prepare('PRAGMA user_version').get() as
      | { user_version?: number }
      | undefined;
    const failing = db
      .prepare(
        `SELECT COUNT(*) AS count
           FROM sources
          WHERE enabled = 1 AND consecutive_failures >= 3`,
      )
      .get() as { count?: number } | undefined;

    body.database = 'ok';
    body.version = Number(version?.user_version ?? 0);
    body.failingSources = Number(failing?.count ?? 0);
    const failedRows = db
      .prepare(
        `SELECT id, last_error, consecutive_failures
           FROM sources
          WHERE enabled = 1 AND consecutive_failures > 0`,
      )
      .all() as Array<{
      id: string;
      last_error: string | null;
      consecutive_failures: number;
    }>;
    body.blockedSources = failedRows.map((row) => {
      const failure = classifySourceError(row.last_error);
      return {
        sourceId: row.id,
        blockType: failure.blockType,
        failures: row.consecutive_failures,
      };
    });
    body.zeroParseSources = body.blockedSources
      .filter((row) => row.blockType === 'zero_parse')
      .map((row) => row.sourceId);
    body.ok = body.failingSources === 0;
  } catch (error) {
    body.error = error instanceof Error ? error.message : String(error);
  }

  return new Response(JSON.stringify(body), {
    status: body.ok ? 200 : 503,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
};

import type { Database } from './db';
import {
  configureWebPush,
  listSubscriptions,
  markPushFailure,
  markPushSuccess,
  sendPush,
  type PushOutcome,
} from './push';
import type { AppConfig, PushPayload, PushSubscriptionRecord } from './types';

export interface NotifyOptions {
  now?: number;
  send?: (subscription: PushSubscriptionRecord, payload: PushPayload) => Promise<PushOutcome>;
}

export interface NotifyResult {
  jobs: number;
  subscriptions: number;
  sent: number;
  failed: number;
  removed: number;
  skipped: boolean;
}

/**
 * Send a push for newly inserted student jobs, then mark every candidate
 * notified even if there are no subscribers or some sends fail. A missed push
 * is preferable to re-sending the same batch on every worker run.
 */
export async function notifyNewJobs(
  db: Database,
  jobIds: number[],
  config: AppConfig,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  const ids = [...new Set(jobIds)].filter((id) => Number.isInteger(id) && id > 0);
  const result: NotifyResult = {
    jobs: ids.length,
    subscriptions: 0,
    sent: 0,
    failed: 0,
    removed: 0,
    skipped: false,
  };
  if (ids.length === 0) return result;

  const now = options.now ?? Date.now();
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, title, company, location
         FROM jobs
        WHERE id IN (${placeholders})
          AND notified_at IS NULL
          AND is_relevant = 1
          AND status = 'active'`,
    )
    .all(...ids) as Array<{
    id: number;
    title: string;
    company: string;
    location: string | null;
  }>;

  if (rows.length === 0) return result;

  const markNotified = () => {
    db.prepare(
      `UPDATE jobs SET notified_at = ? WHERE id IN (${rows.map(() => '?').join(', ')})`,
    ).run(now, ...rows.map((row) => row.id));
  };

  let configured = false;
  try {
    configured = configureWebPush(config);
  } catch {
    configured = false;
  }
  if (!configured) {
    markNotified();
    result.skipped = true;
    return result;
  }

  const subscriptions = listSubscriptions(db);
  result.subscriptions = subscriptions.length;
  if (subscriptions.length === 0) {
    markNotified();
    return result;
  }

  const payloads: PushPayload[] =
    rows.length > 3
      ? [
          {
            title: 'New student jobs in Lund',
            body: `${rows.length} new roles were added. Open the feed to see them.`,
            url: '/',
            tag: 'jobportal-digest',
          },
        ]
      : rows.map((row) => ({
          title: row.title,
          body: row.location ? `${row.company} · ${row.location}` : row.company,
          url: `/jobs/${row.id}`,
          jobId: row.id,
          tag: `jobportal-job-${row.id}`,
        }));

  const send = options.send ?? sendPush;
  for (const subscription of subscriptions) {
    for (const payload of payloads) {
      let outcome: PushOutcome;
      try {
        outcome = await send(subscription, payload);
      } catch {
        outcome = 'failed';
      }
      if (outcome === 'ok') {
        markPushSuccess(db, subscription.id, now);
        result.sent += 1;
      } else if (outcome === 'gone') {
        markPushFailure(db, subscription.id, true);
        result.removed += 1;
      } else {
        markPushFailure(db, subscription.id, false);
        result.failed += 1;
      }
    }
  }

  markNotified();
  return result;
}

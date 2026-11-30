import * as webpush from 'web-push';
import type { Database } from './db';
import type {
  AppConfig,
  PushPayload,
  PushSubscriptionInput,
  PushSubscriptionRecord,
} from './types';

/** Push services we are willing to send to; prevents SSRF via a forged endpoint. */
export const PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'notify.windows.com',
  'wns.windows.com',
  'push.apple.com',
  'web.push.apple.com',
];

export interface ValidationResult {
  ok: boolean;
  error?: string;
}

export function validatePushEndpoint(endpoint: string): ValidationResult {
  if (typeof endpoint !== 'string' || endpoint.length < 10 || endpoint.length > 2_048) {
    return { ok: false, error: 'invalid endpoint length' };
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, error: 'invalid endpoint URL' };
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'endpoint must use HTTPS' };
  const host = url.hostname.toLowerCase();
  if (!PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
    return { ok: false, error: 'unknown push service' };
  }
  return { ok: true };
}

const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export function validateSubscription(input: PushSubscriptionInput): ValidationResult {
  if (!input || typeof input.endpoint !== 'string') {
    return { ok: false, error: 'missing endpoint' };
  }
  const endpoint = validatePushEndpoint(input.endpoint);
  if (!endpoint.ok) return endpoint;
  if (
    !input.keys ||
    typeof input.keys.p256dh !== 'string' ||
    typeof input.keys.auth !== 'string' ||
    !BASE64URL.test(input.keys.p256dh) ||
    !BASE64URL.test(input.keys.auth) ||
    input.keys.p256dh.length > 512 ||
    input.keys.auth.length > 512
  ) {
    return { ok: false, error: 'invalid subscription keys' };
  }
  if (
    input.expirationTime !== undefined &&
    input.expirationTime !== null &&
    !Number.isFinite(input.expirationTime)
  ) {
    return { ok: false, error: 'invalid expirationTime' };
  }
  return { ok: true };
}

export function configureWebPush(config: AppConfig): boolean {
  if (!config.vapidPublicKey || !config.vapidPrivateKey) return false;
  webpush.setVapidDetails(
    config.vapidSubject,
    config.vapidPublicKey,
    config.vapidPrivateKey,
  );
  return true;
}

export function upsertSubscription(
  db: Database,
  input: PushSubscriptionInput,
  now = Date.now(),
): number {
  const row = db
    .prepare(
      `INSERT INTO push_subscriptions
         (endpoint, p256dh, auth, expiration_time, created_at, failure_count, enabled)
       VALUES (?, ?, ?, ?, ?, 0, 1)
       ON CONFLICT(endpoint) DO UPDATE SET
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         expiration_time = excluded.expiration_time,
         failure_count = 0,
         enabled = 1
       RETURNING id`,
    )
    .get(input.endpoint, input.keys.p256dh, input.keys.auth, input.expirationTime ?? null, now) as
    | { id: number }
    | undefined;
  return Number(row?.id ?? 0);
}

export function deleteSubscription(
  db: Database,
  endpoint: string,
  auth: string,
): boolean {
  const result = db
    .prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND auth = ?')
    .run(endpoint, auth);
  return Number(result.changes) > 0;
}

export function listSubscriptions(db: Database): PushSubscriptionRecord[] {
  const rows = db
    .prepare(
      `SELECT id, endpoint, p256dh, auth, expiration_time, created_at, last_success_at,
              failure_count, enabled
         FROM push_subscriptions
        WHERE enabled = 1
        ORDER BY id`,
    )
    .all() as Array<{
    id: number;
    endpoint: string;
    p256dh: string;
    auth: string;
    expiration_time: number | null;
    created_at: number;
    last_success_at: number | null;
    failure_count: number;
    enabled: number;
  }>;
  return rows.map((row) => ({
    id: row.id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    expirationTime: row.expiration_time,
    createdAt: row.created_at,
    lastSuccessAt: row.last_success_at,
    failureCount: row.failure_count,
    enabled: row.enabled === 1,
  }));
}

export type PushOutcome = 'ok' | 'gone' | 'failed';

export async function sendPush(
  subscription: PushSubscriptionRecord,
  payload: PushPayload,
): Promise<PushOutcome> {
  try {
    await webpush.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      },
      JSON.stringify(payload),
      { TTL: 60 * 60 * 24 },
    );
    return 'ok';
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) return 'gone';
    return 'failed';
  }
}

export function markPushSuccess(db: Database, id: number, now = Date.now()): void {
  db.prepare(
    `UPDATE push_subscriptions
        SET last_success_at = ?, failure_count = 0
      WHERE id = ?`,
  ).run(now, id);
}

export function markPushFailure(db: Database, id: number, gone = false): void {
  if (gone) {
    db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
    return;
  }
  db.prepare(
    `UPDATE push_subscriptions
        SET failure_count = failure_count + 1,
            enabled = CASE WHEN failure_count + 1 >= 10 THEN 0 ELSE enabled END
      WHERE id = ?`,
  ).run(id);
}

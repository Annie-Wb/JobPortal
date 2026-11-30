import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as webpush from 'web-push';
import { afterEach, describe, expect, it } from 'vitest';
import { closeDatabase, migrate, openDatabase } from '../src/lib/db';
import { notifyNewJobs } from '../src/lib/notify';
import {
  deleteSubscription,
  listSubscriptions,
  markPushFailure,
  upsertSubscription,
  validatePushEndpoint,
  validateSubscription,
} from '../src/lib/push';
import type { AppConfig } from '../src/lib/types';

const migrationsDir = join(process.cwd(), 'db/migrations');
const tempDirs: string[] = [];
const vapid = webpush.generateVAPIDKeys();

const config: AppConfig = {
  databasePath: '/tmp/unused.db',
  siteUrl: 'https://jobs.example.com',
  host: '127.0.0.1',
  port: 4321,
  trustedHosts: [],
  contactEmail: null,
  browserBackend: 'browse',
  browserBin: 'browse',
  browserTimeoutMs: 45_000,
  browserProfileDir: '/tmp/unused-browser-profile',
  playwrightExecutablePath: null,
  vapidPublicKey: vapid.publicKey,
  vapidPrivateKey: vapid.privateKey,
  vapidSubject: 'mailto:test@example.com',
  ingestConcurrency: 1,
  ingestUserAgent: 'test',
  logLevel: 'error',
};

function setup(): ReturnType<typeof openDatabase> {
  const dir = mkdtempSync(join(tmpdir(), 'jobportal-push-'));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, 'jobs.db'));
  migrate(db, migrationsDir);
  db.prepare(
    `INSERT INTO sources (id, company, adapter, listing_url)
     VALUES ('axis', 'Axis Communications', 'workday', 'https://axis.example')`,
  ).run();
  return db;
}

function job(
  db: ReturnType<typeof openDatabase>,
  id: number,
  overrides: { notified?: number | null } = {},
): void {
  const now = 1_000;
  db.prepare(
    `INSERT INTO jobs
       (id, source_id, external_id, fingerprint, title, company, location, location_key,
        employment_type, keywords, url, first_seen_at, last_seen_at, content_hash,
        status, is_relevant, relevance_score, notified_at)
     VALUES (?, 'axis', ?, 'f', ?, 'Axis Communications', 'Lund', 'lund',
             'internship', '[]', ?, ?, ?, 'h', 'active', 1, 30, ?)`,
  ).run(
    id,
    `ext-${id}`,
    `Embedded Intern ${id}`,
    `https://example.com/jobs/${id}`,
    now,
    now,
    overrides.notified ?? null,
  );
}

afterEach(() => {
  closeDatabase();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('push validation', () => {
  it('accepts known HTTPS push services', () => {
    expect(validatePushEndpoint('https://fcm.googleapis.com/fcm/send/abc').ok).toBe(true);
    expect(
      validatePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc').ok,
    ).toBe(true);
  });

  it('rejects HTTP, unknown hosts and malformed keys', () => {
    expect(validatePushEndpoint('http://fcm.googleapis.com/x').ok).toBe(false);
    expect(validatePushEndpoint('https://example.com/push').ok).toBe(false);
    expect(
      validateSubscription({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        keys: { p256dh: 'not valid!', auth: 'abc' },
      }).ok,
    ).toBe(false);
  });

  it('accepts a well-formed subscription', () => {
    expect(
      validateSubscription({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        keys: { p256dh: 'BOr6_abc-123', auth: 'def-456' },
      }).ok,
    ).toBe(true);
  });
});

describe('subscription storage', () => {
  it('upserts, lists and deletes only with the right auth key', () => {
    const db = setup();
    const input = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'BOr6_abc-123', auth: 'def-456' },
    };
    upsertSubscription(db, input, 1_000);
    expect(listSubscriptions(db)).toHaveLength(1);
    expect(deleteSubscription(db, input.endpoint, 'wrong')).toBe(false);
    expect(listSubscriptions(db)).toHaveLength(1);
    expect(deleteSubscription(db, input.endpoint, input.keys.auth)).toBe(true);
    expect(listSubscriptions(db)).toHaveLength(0);
  });

  it('disables after ten non-gone failures and deletes on gone', () => {
    const db = setup();
    upsertSubscription(db, {
      endpoint: 'https://fcm.googleapis.com/fcm/send/a',
      keys: { p256dh: 'BOr6_abc-123', auth: 'def-456' },
    });
    const id = listSubscriptions(db)[0]!.id;
    for (let i = 0; i < 10; i += 1) markPushFailure(db, id);
    expect(listSubscriptions(db)).toHaveLength(0);

    upsertSubscription(db, {
      endpoint: 'https://fcm.googleapis.com/fcm/send/b',
      keys: { p256dh: 'BOr6_abc-123', auth: 'def-456' },
    });
    markPushFailure(db, listSubscriptions(db)[0]!.id, true);
    expect(listSubscriptions(db)).toHaveLength(0);
  });
});

describe('notifyNewJobs', () => {
  it('sends one payload per new job and marks it notified', async () => {
    const db = setup();
    job(db, 1);
    const sent: Array<{ title: string; url: string }> = [];
    upsertSubscription(db, {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'BOr6_abc-123', auth: 'def-456' },
    });

    const result = await notifyNewJobs(db, [1], config, {
      now: 2_000,
      send: async (_subscription, payload) => {
        sent.push({ title: payload.title, url: payload.url });
        return 'ok';
      },
    });

    expect(result).toMatchObject({ jobs: 1, subscriptions: 1, sent: 1, failed: 0 });
    expect(sent[0]?.url).toBe('/jobs/1');
    expect(
      db.prepare('SELECT notified_at FROM jobs WHERE id = 1').get() as {
        notified_at: number;
      },
    ).toEqual({ notified_at: 2_000 });
  });

  it('sends a digest when more than three jobs are new', async () => {
    const db = setup();
    for (let id = 1; id <= 4; id += 1) job(db, id);
    upsertSubscription(db, {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'BOr6_abc-123', auth: 'def-456' },
    });
    const payloads: string[] = [];
    await notifyNewJobs(db, [1, 2, 3, 4], config, {
      now: 2_000,
      send: async (_subscription, payload) => {
        payloads.push(payload.tag ?? '');
        return 'ok';
      },
    });
    expect(payloads).toEqual(['jobportal-digest']);
  });

  it('marks jobs notified even with no subscriptions or no VAPID keys', async () => {
    const db = setup();
    job(db, 1);
    const result = await notifyNewJobs(
      db,
      [1],
      { ...config, vapidPublicKey: null, vapidPrivateKey: null },
      { now: 2_000 },
    );
    expect(result.skipped).toBe(true);
    expect(
      db.prepare('SELECT notified_at FROM jobs WHERE id = 1').get() as {
        notified_at: number;
      },
    ).toEqual({ notified_at: 2_000 });
  });

  it('does not send already-notified or inactive jobs', async () => {
    const db = setup();
    job(db, 1, { notified: 1_000 });
    upsertSubscription(db, {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'BOr6_abc-123', auth: 'def-456' },
    });
    let sends = 0;
    const result = await notifyNewJobs(db, [1], config, {
      now: 2_000,
      send: async () => {
        sends += 1;
        return 'ok';
      },
    });
    expect(result.jobs).toBe(1);
    expect(sends).toBe(0);
  });
});

# Plan

Execute milestones in order. Each milestone ends in a working state with its own
verification; do not start the next one on a red build. The architecture is in
`docs/ARCHITECTURE.md`, sources and permissions in `docs/SOURCES.md`, and the
short operating rules in `AGENTS.md`.

Commands referenced below are created milestone by milestone; today only
`npm run dev`, `npm run build`, `npm run preview` and `npm run astro` exist.

## Ground rules

- No source is enabled until: robots/ToS checked, fixture test green, one live
  `sources:check` run reviewed.
- No new runtime dependency without a line in the PR/commit message explaining
  why the standard library or an existing package is insufficient.
- Every adapter has at least one offline fixture. Live tests are manual.
- Every ingest path is idempotent: same input twice ⇒ no duplicate rows.
- Keep the first paint server-rendered. Client JS only enhances.
- Update `docs/SOURCES.md` when a source is added or an endpoint changes.

## M0 — Foundation (≈ half a day)

Goal: a runnable skeleton with a migrated DB and a health check.

Files:

- `package.json` — add `@astrojs/node`, `@astrojs/check`, `typescript`,
  `vitest`, `@types/node`, `tsx`; scripts `check`, `test`, `db:migrate`
  (`tsx scripts/migrate.ts`). The worker/ingest/source-check scripts arrive in
  M1; `push:keys` in M5.
- `astro.config.mjs` — `output: 'server'`, `adapter: node({ mode: 'standalone' })`,
  optional `security.csp`. If Vite tries to bundle `node:sqlite`, add
  `vite: { ssr: { external: ['node:sqlite'] } }`.
- `src/lib/config.ts` — read/validate env from `.env.example`; fail fast on a
  missing/unwritable DB path and a bad `SITE_URL`; VAPID keys stay optional for
  the web process.
- `src/lib/db.ts` — `node:sqlite` `DatabaseSync` singleton (the compatible name
  across Node 22.13–26; `Database` only exists on 26.11+), pragmas
  (`journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`,
  `foreign_keys=ON`), prepared-statement cache, `transaction()` helper
  (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`), `migrate()`.
- `scripts/migrate.ts` — apply `db/migrations/*.sql` where the number is greater
  than `PRAGMA user_version`, inside one transaction each; create `data/` if
  missing.
- `src/pages/api/health.ts` — `SELECT 1`, migration version, failing source
  count; 200/503.

Acceptance:

```sh
npm run db:migrate        # creates data/jobs.db, user_version = 1
npm run db:migrate        # no-op, no error
npm run check             # astro check clean
astro dev --background    # then: curl -s localhost:4321/api/health
astro dev stop
```

## M1 — Ingest core + Workday adapter (≈ 1–2 days)

Goal: Axis jobs appear in SQLite, idempotently, with no web UI yet.

Files:

- `src/lib/normalize.ts` — canonical URL, HTML→text, date parsing, location
  keys, employment-type mapping, controlled keyword extraction,
  fingerprint/content hash.
- `src/lib/relevance.ts` — scoring profile and `classify()`; config at the top of
  the file; returns reasons.
- `src/lib/ingest.ts` — adapter dispatch, `FetchResult.presentExternalIds`
  handling (touch/revive without rewriting), 304 no-op, per-row conflict skip
  (a URL clash logs and continues; it must not abort the source transaction),
  upserts, miss/expiry bookkeeping, `ingest_runs`, notification candidates.
- `src/lib/sources/registry.ts` — start with only Axis and Alfa Laval, both
  `enabled: false` until their fixtures pass; enable Axis at the end of M1 and
  Alfa Laval in M6. On worker start, sync registry config into `sources` without
  clobbering runtime state; disable removed sources.
- `src/lib/sources/http.ts` — timeout, retries, conditional GET, UA, per-host
  concurrency.
- `src/lib/sources/workday.ts` — list pagination (limit 20), facet filtering,
  detail delta fetch, external id from `bulletFields[0]`.
- `worker/index.ts` — loop, due-source claim, atomic run, backoff/jitter, prune;
  on SIGTERM stop claiming and finish the current source.
- `scripts/ingest.ts` — one-shot CLI for a source id (`--force`, `--dry-run`).
- `scripts/sources-check.ts` — live adapter check for one source.
- `package.json` — keep `tsx` as a runtime dependency; add `cheerio`
  (server-only HTML parsing); scripts `worker` (`node --env-file-if-exists=.env
  --import tsx worker/index.ts`), `ingest`, `sources:check`.
- `tests/fixtures/axis/*.json` + `tests/workday.test.ts`.
- `tests/ingest.test.ts` — temp DB, mocked fetch.

Acceptance:

```sh
npm run sources:check -- axis   # fetch+parse only, prints counts; no DB write
npm run ingest -- axis          # first run inserts; second: inserted 0, updated 0
npm test                        # fixture + idempotency tests pass
node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('data/jobs.db');console.log(d.prepare('select count(*) c from jobs').get());d.close()"
```

Specific assertions:

- Re-running against the same fixture leaves row count unchanged and does not
  blank descriptions when details are skipped (`presentExternalIds`).
- A fixture with the same posting twice yields one row.
- A URL collision with another source logs and skips one row; the rest of the
  source still commits.
- A job whose deadline has passed is not revived by a later listing.
- A changed description updates one row and bumps `content_hash`.
- One successful miss marks a job `stale`; three expire it; reappearance revives
  it to `active` without re-notifying.
- A 200 response that parses to zero jobs (without `allowEmpty`) expires nothing
  and marks the run as an adapter error.
- A 304 listing records a successful no-op and expires nothing.
- The first run inserts `notified_at` (bootstrap) and produces no push work.
- A failing source leaves jobs untouched and records `last_error` + backoff.
- A fresh DB works: worker startup seeds `sources` from the registry before the
  first ingest.

## M2 — Read-only web UI (≈ 1 day)

Goal: SSR list and detail pages that load without client data fetching.

Files:

- `src/lib/jobs.ts` — list/detail queries, indexes only, summary vs detail.
- `src/pages/index.astro` — server-rendered feed; no API waterfall.
- `src/pages/jobs/[id].astro` — detail, apply button, expired banner, canonical
  link to the employer.
- `src/components/JobCard.astro`, `JobList.astro`, `Layout.astro`.
- `src/styles/global.css` — plain CSS, custom properties, dark-mode-ready,
  system fonts. No UI framework.
- `src/pages/api/jobs.ts` — query params, ETag, 304, short public cache.
- `src/pages/api/jobs/[id].ts` — full detail.

Acceptance:

- `GET /` returns job cards in the HTML (curl without JS).
- `GET /api/jobs` p95 server time < 20 ms locally; payload < 150 KB for 300
  jobs; `If-None-Match` returns 304.
- No client JS is required to read the feed.
- Lighthouse mobile: performance ≥ 95 on a warm local build; LCP < 1 s
  simulated throttled 4G.
- Expired jobs and jobs past `deadline_at` are hidden by default; direct
  detail URLs still work.

## M3 — Seen state and filters (≈ 1 day)

Goal: browser-local seen tracking and instant client-side filtering.

Files:

- `src/scripts/seen.ts` — read/write/prune `jobportal.seen.v1` and
  `jobportal.lastVisit.v1`; safe fallback when storage is unavailable.
- `src/scripts/filters.ts` — type/location/company/search/new-only/hide-seen;
  URL state via `history.replaceState`; no network per keystroke.
- `src/components/SeenBootstrap.astro` — inline pre-paint script applying
  `.is-seen`; CSP hash if CSP is on.
- `src/components/JobCard.astro` — `data-job-id`, `data-first-seen`,
  `data-location`, `data-type`, `data-company`, `data-keywords`.
- `src/components/NewJobsTemplate.astro` — `<template>` used by M4.

Acceptance:

- Clicking a card/Apply marks it seen; reload preserves it.
- "New" badge only for unseen jobs whose `firstSeenAt` is after the previous
  visit (first visit baseline: now − 7 days).
- "Mark all seen" clears the badge count.
- Filters combine; refresh keeps them (URL params); clearing storage resets.
- No flash of unseen state on reload; no-JS view still lists everything.

## M4 — Live updates over SSE (≈ half a day)

Goal: an open tab sees new jobs without polling the API from the client.

Files:

- `src/lib/live.ts` — module-level SQLite poller (3 s), subscriber set,
  `globalThis` guard for dev HMR.
- `src/pages/api/events.ts` — `ReadableStream`, `retry: 10000`, 25 s heartbeat,
  cleanup on cancel; `X-Accel-Buffering: no`.
- `src/scripts/live.ts` — `EventSource`, prepend from the template, toast/badge;
  reconnect is native; ignore duplicate ids.
- Caddy config note: disable response buffering for `/api/events`.

Acceptance:

- Insert a synthetic row via `node:sqlite` (or a fixture-driven ingest) → event
  received within 5 s.
- Kill/restart the server → EventSource reconnects automatically.
- Two tabs each receive one event; no duplicate cards.
- No event replay storm on first connect (poller starts at current max id).

## M5 — Web Push (≈ 1 day)

Goal: notifications with the tab closed.

Files:

- `package.json` — add `web-push` and `@types/web-push`; script `push:keys`.
- `public/sw.js` — `push` → `showNotification`; `notificationclick` → focus or
  open `/jobs/<id>`; no HTML caching.
- `public/manifest.webmanifest` + icons — required for installing the PWA on
  iOS, which is a prerequisite for Web Push there.
- `scripts/push-keys.ts` — print VAPID keys for `.env`.
- `src/lib/push.ts` — `web-push` wrapper, subscription upsert/delete, 404/410
  cleanup, failure counter. Validates each endpoint: HTTPS, max length, known
  push-host suffix, same-origin request; reject everything else with 400.
- `src/pages/api/push/subscribe.ts`, `unsubscribe.ts`, `public-key.ts`.
  Unsubscribe requires the endpoint **and** the subscription's `auth` key to
  match, so knowing an endpoint alone cannot silence a user.
- `src/scripts/push.ts` — permission only on explicit click; subscribe;
  status UI; unsubscribe.
- `src/lib/notify.ts` — called by the worker after commit; per-job payload or
  digest when >3 new jobs; sets `notified_at`.

Acceptance:

- Subscription stored; enabling shows "on"; disabling removes it. Unsubscribe
  with the wrong `auth` key is rejected.
- With the tab closed, a fixture-driven ingest that inserts a new job produces
  one notification in Chrome and Firefox; click opens the job detail.
- A 410 endpoint is deleted; 10 non-410 failures disable it.
- Duplicate pushes with the same `tag` collapse.
- A focused tab suppresses the system notification (the SSE toast is enough);
  a closed tab still shows it.
- No notification on bootstrap/backfill runs.
- iOS note: Web Push requires an installed PWA (16.4+); the UI states this.

## M6 — Source expansion + relevance tuning (≈ 2 days)

Goal: the seven launch sources from `docs/SOURCES.md` are live and clean.

Adapters, in order:

1. `eightfold` — Ericsson (7 Lund URLs) and Qlik (1). Sitemap `lastmod` +
   detail JSON-LD.
2. `varbi` — Lund University and Lunds kommun; list + detail; external id
   `jobID`.
3. `html` — Massive (selectors in `meta`); no SmartRecruiters API.
4. `rss` — implement and fixture-test; keep E.ON disabled until a permitted,
   non-empty feed exists.
5. Workday — enable Alfa Laval (Lund facet).

Acceptance:

```sh
npm run sources:check -- ericsson
npm run sources:check -- qlik
npm run sources:check -- lu
npm run sources:check -- lundskommun
npm run sources:check -- massive
npm run sources:check -- alfalaval
# then ingest each twice: second run must report inserted 0, updated 0
```

- Each source has a fixture test and a live check reviewed manually.
- No source produces duplicate rows across two runs.
- A dry-run of the relevance classifier is eyeballed against the live list:
  software/embedded/data/thesis roles kept; sales/HR/senior roles filtered.
- `/api/health` shows all sources fresh; no source above 2 consecutive
  failures.
- Update `docs/SOURCES.md` with any endpoint drift.

## M7 — Hardening and deploy (≈ 1 day)

Goal: one-command deploy, backups, and failure visibility.

Files:

- `Dockerfile` (multi-stage) + `docker-compose.yml` (`web`, `worker`, shared
  `/data` volume) + `Caddyfile`.
- `.github/workflows/ci.yml` — `npm ci`, `npm run check`, `npm test`,
  `npm run build`.
- `scripts/backup.ts` — `VACUUM INTO` with timestamped retention.
- structured logger (`src/lib/log.ts`) — JSON lines, no push endpoints.
- `docs/OPERATIONS.md` — deploy, restore, rotate VAPID, add a source, incident
  checklist.
- Required: `src/pages/about.astro` — attribution, privacy, takedown contact
  (the crawler User-Agent links here).

Acceptance:

- Fresh clone → `docker compose up -d --build` → migrations applied, web healthy,
  worker polling.
- CI is green on a fresh clone (same commands as local).
- Kill the worker mid-run → restart resumes; no duplicate jobs.
- Restore a backup into a clean volume and verify row counts + health.
- Nightly backup file exists; pruning keeps 7 daily + 4 weekly.
- `/api/health` turns 503 when a source has ≥3 consecutive failures or the DB
  is unreadable.
- CSP enabled; no inline script without a hash/nonce.

## Test matrix

| Layer | What | Where | Runs in CI |
| --- | --- | --- | --- |
| Unit | URL canonicalization, hashing, date parsing, HTML→text, relevance | `tests/unit/*.test.ts` | yes |
| Adapter | Fixture → `FetchResult`; pagination; detail delta; 304 | `tests/adapters/*.test.ts` | yes |
| Integration | Upsert idempotency, change detection, expiry/revival, bootstrap, rollback, push cleanup | `tests/ingest.test.ts` | yes |
| Web | `astro check`, `astro build`, API 200/304/404 | `npm run check && npm run build` | yes |
| E2E (optional) | List renders, seen persists, SSE event appears | Playwright | no (manual) |
| Live | `sources:check` against real endpoints | CLI | no (manual, reviewed) |

## Parallel work lanes (disjoint write scopes)

After M0:

- **Lane A (web):** `src/pages/index.astro`, `src/pages/jobs/`, `src/lib/jobs.ts`,
  `src/pages/api/jobs*`, `src/components/`, `src/styles/`,
  `src/scripts/filters.ts`, `src/scripts/seen.ts`. Owns M2–M3.
- **Lane B (ingest):** `src/lib/normalize.ts`, `relevance.ts`, `ingest.ts`,
  `src/lib/sources/*`, `worker/`, `scripts/ingest.ts`, adapter fixtures. Owns
  M1 and M6.
- **Lane C (realtime):** `src/lib/live.ts`, `src/pages/api/events.ts`,
  `src/scripts/live.ts`, `public/sw.js`, `src/lib/push.ts`,
  `src/pages/api/push/*`, `src/scripts/push.ts`. Owns M4–M5 after M1.

Shared files (`types.ts`, `db.ts`, `config.ts`, `package.json`,
`astro.config.mjs`) change only in M0 or by the orchestrator. Reconcile before
running the full `check`/`test`/`build`.

## Definition of done (every milestone)

- `npm run check`, `npm test`, `npm run build` all pass.
- The acceptance command(s) above were run and their output recorded.
- No secrets or real push endpoints in the repo or fixtures.
- New source/endpoint facts written to `docs/SOURCES.md`.
- Any deviation from the architecture documented in the same PR/commit.

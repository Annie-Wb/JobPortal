# Architecture

Status: planned (no application code beyond contracts yet). This document is the
source of truth for structure; `docs/PLAN.md` turns it into ordered work and
`AGENTS.md` is the short operating manual.

## 1. What we are building

A single-purpose job board for **Computer Engineering students in Lund**. It
polls employers' own career pages and ATS boards (the postings that never reach
aggregators), normalizes and deduplicates them into SQLite, and serves a fast
list with:

- **seen / unseen state per browser** (localStorage, no accounts),
- **live updates while a tab is open** (SSE),
- **background notifications when the tab is closed** (Web Push).

Non-goals for v1: user accounts, in-app applications, CVs, email digests,
scraping LinkedIn/Indeed, mobile apps, full coverage of every employer in Skåne.

## 2. System shape

```
                    ┌─────────────────────────────────────────────┐
  employers' ATS    │  worker process (Node)                      │
  APIs / JSON-LD ──▶│  scheduler → adapter → normalize → filter  │
                    │      → dedupe/upsert (SQLite transaction)   │
                    │      → Web Push fan-out                     │
                    └──────────────────────┬──────────────────────┘
                                           │ writes
                                    ┌──────▼──────┐
                                    │   SQLite    │  WAL, FTS5
                                    │  data/jobs  │
                                    └──────┬──────┘
                                           │ reads
                    ┌──────────────────────▼──────────────────────┐
  browser ◀────SSE──│  web process (Astro SSR, @astrojs/node)     │
  browser ◀───HTML──│  pages + /api/jobs + /api/events + push API  │
  browser ◀───Push──┘  (push is sent by the worker, not the web)  │
```

Two processes, one database file. This keeps scraping/parsing jitter away from
request latency, lets the worker restart independently, and still deploys as one
small Docker Compose stack. SQLite WAL allows one writer and many readers
concurrently, which is exactly this workload.

### Why these choices

| Decision | Choice | Why | Rejected alternative |
| --- | --- | --- | --- |
| Web framework | Astro 7 SSR, Node adapter | Already in the repo; zero-JS HTML by default; first paint does not wait for API calls | Next.js/React (more client JS, more moving parts) |
| Runtime | Node ≥22.23, current LTS in production | Astro's supported runtime; built-in `node:sqlite` avoids a native addon | Bun (Astro support is not first-class), Deno |
| Database | SQLite via `node:sqlite`, WAL + FTS5 | Microsecond reads, zero ops, one file to back up; FTS5 gives instant search | Postgres (network hop + service to operate for <100k rows) |
| Queue | None; `sources.next_run_at` is the queue | One worker, idempotent ingestion; a crash only delays the next poll | Redis/BullMQ (another service for no current benefit) |
| Contracts scraping | ATS JSON APIs first, JSON-LD second, HTML last | APIs are stable and cheap; a headless browser is 100× the cost and brittle | Playwright for every site |
| Blocked sites | API → sitemap/RSS → JSON-LD → SSR HTML → browser discovery → permission/drop | Most 403/401 pages reveal a permitted feed; the browser is a discovery/last-resort tool, not an evasion layer | Rotating proxies/stealth browsers |
| Aggregators | JobTech as a secondary tier, never the primary feed | Official CC0 API, broad coverage, and a safety net when an employer board breaks | Scraping LinkedIn/Indeed |
| Live updates | SSE | One-way, auto-reconnect, no extra protocol; server→client only is all we need | WebSockets (bidirectional not needed) |
| Background notifications | Web Push + VAPID + service worker | Works with the tab closed; standard, no vendor account | Polling while closed (impossible), email (needs accounts) |
| Seen state | localStorage | The requirement is per-browser; no auth, no GDPR surface | Server-side user table |

## 3. Components

### 3.1 Web process

Astro in `output: 'server'` mode with `@astrojs/node` (`mode: 'standalone'`).
Responsibilities:

- `GET /` — SSR list of active jobs, queried directly from SQLite. No client
  data fetch is needed for first paint.
- `GET /jobs/[id]` — SSR detail (also the Web Push click target).
- `GET /api/jobs` — JSON summaries for filters/live updates; ETag + short cache.
- `GET /api/events` — SSE stream of newly inserted jobs.
- `POST /api/push/subscribe`, `POST /api/push/unsubscribe` — anonymous
  subscription storage; `GET /api/push/public-key` serves the VAPID key.
- `GET /api/health` — DB check + per-source freshness for uptime monitoring.

No scraping happens in this process. It opens the same SQLite file read-write
(it must store push subscriptions) but its hot path is read-only.

### 3.2 Worker process

Plain Node + TypeScript (`tsx` in dev and prod). Responsibilities:

1. On start, migrate the DB and upsert registry entries into `sources`
   (config fields only; preserve ETag/schedule/failure state, but reset
   ETag/Last-Modified when `listing_url` changes). A source removed from the
   registry is disabled, not deleted, so its jobs keep resolving.
2. Recover `running` ingest rows as errors, then every few seconds claim due
   sources: `SELECT ... WHERE enabled = 1 AND next_run_at <= now ORDER BY
   next_run_at`.
3. Run each source through its adapter with bounded concurrency
   (`INGEST_CONCURRENCY`, default 6), a per-request timeout, retries, and
   conditional GETs.
4. Normalize, classify, deduplicate and upsert in one transaction per source.
5. Mark missing jobs stale/expired; prune raw payloads and old telemetry.
6. After commit, fan out Web Push for new relevant jobs (unless this was the
   source's bootstrap run).
7. Update `sources.next_run_at` with jitter and failure backoff.

The worker is stateless apart from SQLite; killing it mid-run is safe because
each source commits atomically.

### 3.3 Browser

- Server-rendered HTML is the content. A small vanilla TypeScript bundle
  (target < 15 KB gzip) adds filters, seen state, SSE and the push opt-in.
  No React/Svelte/Vue.
- Seen state lives in `localStorage`; see §7.
- A service worker (`public/sw.js`) handles `push` and `notificationclick`.
  It does not cache HTML; freshness beats offline for this product.

## 4. Data model

The executable schema is `db/migrations/0001_init.sql`; shared TypeScript
contracts are `src/lib/types.ts`. Summary:

| Table | Purpose |
| --- | --- |
| `sources` | One row per employer board: adapter, endpoint, schedule, ETag, failure count |
| `jobs` | Normalized postings; unique per `(source_id, external_id)` and per canonical `url`; FTS5 mirror |
| `push_subscriptions` | Anonymous Web Push endpoints; deleted on 410/404 |
| `ingest_runs` | Per-run telemetry, pruned to 30 days |

Invariants:

- **Never hard-delete a job.** Expired jobs stay so old links and notification
  targets resolve; they are hidden from the default feed.
- **Timestamps are epoch milliseconds, UTC.** Display in `Europe/Stockholm`.
  Date-only deadlines are stored at 23:59:59 local time; date-only posted dates
  at 12:00 UTC to avoid timezone flips.
- **One row per real posting.** Re-running an ingest must not create a second
  row (idempotency is a tested requirement, not a hope).
- **Descriptions are plain text.** Markup is stripped at ingest; the UI never
  renders scraped HTML. `raw` is a trimmed debug payload (no recruiter emails
  or application-form fields) and is pruned after 30 days.

## 5. Ingestion pipeline

```
sources row
  → adapter.fetchJobs(ctx)          # { jobs, presentExternalIds }
  → normalize(raw)                  # URL, dates, location, type, text
  → classify(relevance profile)     # score + isRelevant, never drops the row
  → dedupeKey / contentHash
  → if notModified (304): no job writes; record a successful no-op run
  → BEGIN IMMEDIATE
       for full jobs: pre-check canonical url (same source → update that row;
         other source → log+skip), then upsert by (source_id, external_id)
       for present-only ids: reset miss_count / revive, no content write
       mark absent jobs: miss_count += 1; 1–2 → stale, 3 → expired
    COMMIT
  → if new relevant job(s) and not bootstrap: push fan-out
  → update source schedule/etag/telemetry
```

### 5.1 Adapter contract

An adapter is a thin vendor client:

```
interface SourceAdapter {
  readonly id: SourceAdapterId;
  fetchJobs(ctx: FetchContext): Promise<FetchResult>;
  // FetchResult = { jobs: RawJob[], presentExternalIds: string[] }
}
```

`presentExternalIds` is what makes two-phase fetching safe: a Workday list row
whose detail was skipped is still marked present, so it is touched/revived but
its stored description is never overwritten with an empty value. `notModified`
handles a 304 listing: record a successful no-op run and do not touch or expire
any row. The core also unions every full job's id into the present set as a
safety net. Adapters never touch the database, never compute relevance and never
send notifications. The core owns all of that, so half the bugs have one home.
Adapters are selected in `src/lib/sources/registry.ts` (code, not env) and
tested against saved fixtures in `tests/fixtures/<source>/`.

### 5.2 Identity and deduplication

- Within a source: `external_id` is required from the adapter (ATS id, or a
  `url:<sha256>` the adapter computes itself). This keeps `presentExternalIds`
  and stored identities in the same namespace.
- Canonical URL: lowercase scheme/host, drop fragments and tracking parameters
  (`utm_*`, `gh_src`, `lever-source`, `source`, `ref`, …), remove a trailing
  slash, keep path case.
- `jobs.url` is `UNIQUE` as a safety net, not as a cross-source merge key. A
  collision with a row from another source is logged and skipped; the run
  continues. Never merge: the existing row's `source_id` cannot represent both
  boards. With one source per employer this should not happen; a persistent
  collision means the registry has two sources pointing at the same board, which
  is a config bug to fix rather than a merge case.
- `fingerprint = sha256(company|title|location)` is a *hint* for detecting a
  moved posting, never an automatic merge.
- `content_hash` covers the fields a user sees. If it is unchanged, the ingest
  does not rewrite the row; only `last_seen_at`/`miss_count` move.
- Never use `INSERT OR REPLACE` on jobs: it assigns a new row id, invalidating
  seen-state keys, push URLs and the SSE `id > ?` cursor. Use
  `ON CONFLICT … DO UPDATE`.
- Same input twice ⇒ same row count. This is asserted in integration tests.
- Deduplicate the adapter output by `external_id` and canonical URL *before*
  writing; a listing that repeats the same posting must yield one row.

### 5.3 Expiry and flapping

A single failed fetch must not expire jobs: expiry only happens after a
**successful** listing run in which the job was absent. `miss_count` increments
once per successful miss; after one or two misses the job is `stale` and still
shown, after three (default) it becomes `expired` and is hidden. If the job
reappears, it is revived to `active` and `miss_count` resets; revived jobs do
not re-notify. This absorbs vendor hiccups and seasonal reposts.

A passed `deadline_at` means expired permanently: a listing that still shows
the job does not revive it (the upsert stores `expired` when the deadline is
past), and feed queries also filter `deadline_at IS NULL OR deadline_at > now`,
so a stale status cannot reintroduce an expired posting. A 200 response that parses to **zero** jobs is treated as an
adapter failure (unless the source sets `allowEmpty`), so a layout change cannot
wipe the feed.

### 5.4 Bootstrap and notification rules

The first successful run of a source is a **backfill**: it inserts history
silently (`notified_at` set) so subscribers are not blasted with old postings.
Later inserts are notification candidates only when `is_relevant = 1`,
`status = 'active'`, and the employment type is a student type (summer,
internship, part-time, thesis, trainee); full-time roles stay in the feed
toggle but do not push by default. If one run finds more than three new jobs for
a company, send one digest push instead of N pushes. `notified_at` is set even
when there are zero subscribers, so a future subscriber is not sent history. It
is set on every newly inserted job after the fan-out pass (including
non-candidates), so a later relevance tweak cannot notify old postings; it is
set after the attempt even if some pushes fail: a missed push is preferable to
retrying the whole batch and duplicating notifications (the job is still in the
feed).

### 5.5 Keywords

Keywords are a small controlled vocabulary, not NLP: adapter-provided tags
(Workday categories, Massive family, Varbi department) plus case-insensitive
matches on title/description for `c`, `c++`, `c#`, `python`, `java`, `rust`,
`javascript`, `typescript`, `embedded`, `firmware`, `fpga`, `asic`, `linux`,
`data`, `ml`, `ai`, `computer vision`, `security`, `cloud`, `devops`, `frontend`,
`backend`, `fullstack`, `test`, `signal processing`, `networking`, and their
Swedish equivalents. Store lowercase, deduplicated, max 20 tags. They feed
search, filters and relevance; they are not a substitute for the description.

### 5.6 Access modes, blocking and the browser lane

Every source is classified before implementation:

| Mode | Use |
| --- | --- |
| `api` / `rss` | Official JSON/XML, preferred |
| `jsonld` | `JobPosting` on public detail pages |
| `html` | Server-rendered listing/detail pages |
| `browser-discovery` | Render once to reveal an ATS/API, then poll HTTP |
| `browser-poll` | Render every poll; last resort |
| prohibited | Robots/ToS/login forbid automation |

Try the ladder in that order. Most "blocked" sites are solved one step earlier
than a browser: Sony's 403 page revealed a Workday board; Ericsson/Qlik's 401
API gave way to a sitemap + JSON-LD; Arm's `/search-jobs/` is disallowed but its
sitemap/location pages are allowed.

- **Primary vs secondary.** `SourceConfig.tier = 'primary'` for employer-owned
  boards; `'secondary'` for JobTech/aggregators. A secondary row is skipped when
  a primary row with the same fingerprint exists. Secondary queries exclude
  employers already covered directly.
- **Browser lane.** `SourceConfig.fetchMode = 'browser'` routes a source through
  a separate `BrowserFetcher`, never the normal fetch client. Local/personal
  deployments can use the OpenCode Browse CLI (`src/lib/browser.ts`,
  `createBrowseFetcher()`); unattended deployments use a Playwright/Chromium
  backend behind the same contract. Use `get()` for rendered HTML on small
  pages and `extract()` for compact in-page data (links, JSON-LD, rows) on
  large pages — the browse CLI caps a single result value. One tab at a time,
  30–60 min minimum interval, 45 s timeout, persistent profile, no
  stealth/proxy tricks.
- **No evasion.** A browser must not be used to bypass a login, captcha, robots
  disallow or ban. If a public page still blocks after rendering, request
  permission, use JobTech's official API, or drop the source.
- **JobTech is the fallback.** It is an official CC0 API and covers Region Skåne,
  Arm, Tetra Pak, LU/MAX IV, Axis, Ericsson and the staffing agencies. When a
  direct source is degraded, the feed can stay populated from the secondary tier
  without a browser.
- **Never expire on a block.** A 403/429/Cloudflare page or a zero-parse run is
  an adapter failure; keep the last good rows and back off.

### 5.7 Failure isolation and politeness

- Per-request timeout (20 s) and a per-source budget (60 s); each request has
  two retries with exponential backoff, and `ETag` / `If-Modified-Since` make
  most polls cheap 304s.
- Jitter the schedule (±20%) so sources do not align.
- On failure: keep the old data, increment `consecutive_failures`, back off
  `interval × 2^failures` capped at 1 hour, store a truncated error.
- Respect `429`/`Retry-After`; identify the crawler with `INGEST_USER_AGENT`
  and a contact URL; never fetch user-supplied URLs.
- Headless browsers are not part of the default path. A source that needs one
  is a last resort and would run in a separate, rate-limited lane.
- A per-posting detail failure skips that posting and logs a warning; it does
  not fail the whole source run or expire the existing row.

## 6. Relevance profile

We store every job but only show/notify the relevant ones by default. This
avoids silently losing data when a heuristic is wrong and makes tuning possible
without re-scraping.

Positive signals (weight in parentheses, tuned in one config module):

- Student job types: summer/sommarjobb (+12), internship/praktik (+12),
  part-time/deltid (+10), thesis/exjobb/examensarbete (+10), trainee (+6),
  studentmedarbetare/amanuens (+8).
- Role families in title/keywords: software, embedded, firmware, full-stack,
  backend, frontend, data, ML/AI, DevOps/cloud, security, test/verification,
  FPGA/ASIC, electronics, signal processing, robotics, computer vision,
  networking (+3 to +8, title matches weigh most). Swedish equivalents
  (mjukvaruutvecklare, inbyggda system, dataingenjör, elektronik,
  signalbehandling, maskininlärning, cybersäkerhet) count the same.
- Location: Lund (+10), Malmö (+6), Helsingborg/Eslöv/Landskrona (+3),
  Copenhagen/Øresund (+2), remote within Sweden (+2).
- Negative: senior/principal/lead/manager/director in the title (−30);
  non-technical role family (sales, marketing, HR, finance, admin, art, audio)
  even for a student role (−25).

`is_relevant = score >= threshold` (initial 8). A student HR intern in Lund
scores 12 + 10 − 25 = −3 and is filtered; a student embedded-software intern
scores 12 + 10 + 8 = 30 and is kept. `relevance_reasons` stores the audit
trail. The UI always offers "show all fetched jobs" so a false negative is
recoverable. The default feed shows student types (summer, internship,
part-time, thesis, trainee); full-time roles stay available under "All types".

## 7. Seen state (browser-only)

- Keys: `jobportal.seen.v1` (`{ [jobId]: epochMs }`) and
  `jobportal.lastVisit.v1` (epoch ms).
- A job is **seen** after the user opens its card/detail or clicks Apply;
  "Mark all seen" is explicit. Merely rendering a card does not mark it seen.
- A job is **new** when it is unseen and `firstSeenAt > lastVisit`; on a first
  visit the baseline is `now − 7 days` to avoid a wall of badges.
- An inline script applies seen classes before first paint to avoid flashing.
- Prune entries older than 180 days or beyond 5,000 ids. If
  `localStorage` is unavailable/quota-exceeded, degrade to in-memory state.
- This is per-browser by design. Clearing site data resets it; there is no
  cross-device sync without accounts, which is an accepted trade-off. Keys use
  numeric job ids; bump the `.v1` suffix if the database is rebuilt.

## 8. HTTP API

| Route | Behavior |
| --- | --- |
| `GET /api/jobs` | Query: `q`, `type`, `location`, `company`, `includeIrrelevant`, `includeExpired`, `limit`, `cursor`. Returns summaries without descriptions; hides expired and past-deadline rows by default. `ETag` + `Cache-Control: public, max-age=30, stale-while-revalidate=120`. Ordering (with or without `q`) is `first_seen_at DESC, id DESC`; FTS rank is not used for keyset pagination. |
| `GET /api/jobs/[id]` | Full detail or 404. Short public cache. |
| `GET /api/events` | `text/event-stream`; `event: jobs` with new summaries; `retry: 10000`; heartbeat comment every 25 s; `X-Accel-Buffering: no`. |
| `POST /api/push/subscribe` | Validate and upsert a subscription by endpoint. 201. Rate-limited. |
| `POST /api/push/unsubscribe` | Delete by endpoint + matching `auth` key. 204. |
| `GET /api/push/public-key` | VAPID public key for `pushManager.subscribe`; public cache. |
| `GET /api/health` | 200 when DB is readable and no source is failing repeatedly; 503 otherwise. No secrets. |

The HTML page calls the same query functions as the API; it does not fetch its
own API over HTTP. Descriptions are excluded from list payloads (a 300-job page
stays under ~150 KB) and loaded on the detail page.

## 9. Live updates and notifications

**While a tab is open (SSE).** The web process keeps a module-level poller over
SQLite (`SELECT ... WHERE id > ?`) every 3 s and broadcasts to connected SSE
clients. This is deliberately simpler than a cross-process message bus and
costs microseconds per poll. New items are prepended from a `<template>` and a
badge/toast appears. EventSource reconnects automatically.

**While closed (Web Push).** The worker sends pushes immediately after commit.
Subscriptions are anonymous. Payload:
`{ title, body, url: "/jobs/<id>", jobId, tag }`. `tag` collapses duplicates.
`notificationclick` focuses an existing tab or opens the job detail. The
service worker suppresses the system notification when a focused client
exists, because the open page already shows the SSE update. Stale
subscriptions (404/410) are deleted; repeated other failures disable after 10.

Honest latency statement: **detection is polling-based** (default 5 min per
source; 10 min for boards with >100 postings). Notification delivery after
detection is sub-second. There is no universal "new job" webhook across ATS
vendors; pretending otherwise would be dishonest in the docs and the UI.

## 10. Performance budgets

| Path | Budget |
| --- | --- |
| `GET /api/jobs` server time | p95 < 20 ms, payload < 150 KB |
| SSR page TTFB (local) | < 100 ms; LCP < 1 s on throttled 4G |
| Client bundle | < 15 KB gzip, no framework runtime |
| One source ingest | per-request timeout 20 s; per-source budget 60 s; full cycle typical < 60 s, worst case < 5 min |
| DB | 10k jobs with indexed queries; no query > 10 ms |

Techniques, in order of value: prepared statements + indexes; select only
summary columns; FTS5 for search; ETag/304; a short HTML cache at the proxy; no
client-side data waterfall; no ORM. An in-memory cache is *not* planned until a
profile shows SQLite itself is the bottleneck (it won't be at this scale).

## 11. Operations

- **Deploy:** Docker Compose with `nginx`, `web`, `worker` and a one-shot
  `migrate` service sharing a `/data` volume. NGINX runs as a Compose service and is the only published
  listener (TLS 1.3/HTTP3, compression, rate limiting); it reaches the web
  service as `web:4321` over the private network. The reference proxy is
  [`deploy/nginx.conf`](../deploy/nginx.conf). The web server is
  `node dist/server/entry.mjs`; the worker is
  `node --import tsx worker/index.ts` with `tsx` installed in the image and
  environment variables supplied by Compose (not `--env-file`).
- **Migrations:** numbered SQL files under `db/migrations/`, applied by
  `scripts/migrate.ts` under `BEGIN IMMEDIATE`, tracked with
  `PRAGMA user_version`. Run once on deploy (init service) or automatically at
  process start; both processes re-check under the write lock.
- **Browser lane (optional):** local/personal deployments use the OpenCode
  Browse CLI and the user's signed-in Chromium (`src/lib/browser.ts`); a server
  deployment uses a small Playwright/Chromium worker with a dedicated profile.
  It is a separate queue with concurrency 1, a 45 s timeout and a 30–60 min
  minimum interval per source. It never runs in the web process.
- **Backups:** deferred for this pass. The intended design is nightly
  `VACUUM INTO` (or `.backup`) with 7 daily + 4 weekly copies off the volume;
  restore must be tested, not assumed.
- **Health:** `/api/health` checks `SELECT 1`, the newest `ingest_runs`, and
  sources with `consecutive_failures >= 3`. `PRAGMA quick_check` runs at startup
  and in the nightly job, not on every request.
- **Logs:** one JSON line per event to stdout; per-run summary; never log push
  endpoints.
- **Scaling path:** if one box is no longer enough, move SQLite to Postgres and
  replace the SSE poller with Redis pub/sub. Until then, extra infrastructure
  would only add failure modes.

## 12. Security, privacy, legality

- Scraped text is untrusted: strip HTML at ingest, escape at render, never
  `set:html`; if HTML display is ever needed, sanitize server-side.
- No user-supplied URL is ever fetched (SSRF); adapters only fetch registry
  endpoints. The HTTP client allows HTTPS only, follows at most three redirects,
  and never forwards auth headers across hosts.
- All SQL is parameterized. JSON bodies are size-limited and schema-checked.
  Push subscribe/unsubscribe require `Content-Type: application/json` and a
  same-origin `Origin` check; every request also passes a `Host` allowlist
  (`SITE_URL` + `TRUSTED_HOSTS`). The final rate limiter lives in NGINX and
  uses the trusted `X-Forwarded-For` when behind it.
- Push endpoints are the only personal data stored; provide unsubscribe,
  delete on 410, and keep them out of logs. Validate that an endpoint is HTTPS
  and belongs to a known push-service host suffix (Google FCM, Mozilla, Apple,
  Microsoft WNS, …); otherwise the worker could be used as an SSRF proxy.
- The browser lane drives a real browser profile with cookies and possibly
  logins. Keep the profile `0700`, never commit it, never expose it over HTTP,
  and do not use a personal profile for unattended polling. Browser automation
  must not bypass a login, captcha, robots disallow or ban.
- Respect robots.txt/ToS, keep request rates low, identify the crawler, link to
  the original posting, and provide a takedown/removal contact. Public job ads
  are the source; when an employer objects, remove that source.
- CSP is enabled in Astro with hashes for inline scripts/styles; the app adds
  `frame-ancestors 'none'` and security headers. `/api/health` is denied to
  external clients by the reference proxy; see `docs/SECURITY.md`.

## 13. Known risks

| Risk | Mitigation |
| --- | --- |
| ATS endpoint changes or blocks us | Fixture tests, per-source health, JSON-LD fallback, quick adapter swap |
| Vendors rate-limit or ban polling | Conditional GETs, 5–10 min intervals, jitter, backoff, contact UA; JobTech secondary fallback |
| Edge blocks (Cloudflare/Akamai) or JS-only pages | Discover an API with the browser once; browser lane only for permitted public pages; otherwise permission/drop |
| `node:sqlite` is stability 1.2 (release candidate); Node 26.11 renamed `DatabaseSync` → `Database` | Pin the Node major in Docker; import `DatabaseSync` (available on Node 22.13–26; `Database` only exists on 26.11+); fallback is a thin `better-sqlite3` swap behind `db.ts` |
| False negatives in relevance | Store everything, show score/reasons, "show all" toggle |
| Notification spam | Opt-in, per-job dedupe tag, digest when >3 new in a run |
| Single-node failure | Health endpoint, documented restore (backups deferred) |
| Legal complaint | Attribution, link-out, takedown path, conservative crawling |

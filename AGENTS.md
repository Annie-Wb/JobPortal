# AGENTS

Operating manual for this repo. Read this first, then the linked docs.

## What this is

A fast, single-purpose job board for **Computer Engineering students in Lund**.
It polls employers' own career pages/ATS boards, normalizes and deduplicates
postings into SQLite, and serves a server-rendered list with:

- per-browser seen state (localStorage, no accounts),
- live updates over SSE while a tab is open,
- Web Push notifications with the tab closed.

Non-goals: accounts, in-app applications, CVs, email digests, LinkedIn/Indeed
scraping, mobile apps.

## Current state

- M0–M7 are implemented: SSR web app, SQLite/FTS, ingest worker, seen state,
  filters, SSE, Web Push, M6 sources, Docker/compose, CI and the Playwright
  browser lane. Backups are intentionally deferred.
- Contracts: `src/lib/types.ts`, `db/migrations/0001_init.sql`, `.env.example`,
  and the browser lane (`src/lib/browser.ts`, `browser-playwright.ts`).
- The dev database is `data/jobs.db`; run `npm run db:migrate` first.
- Enabled sources: Axis, Alfa Laval, Huawei Sweden R&D, Advenica, Tetra Pak,
  Arm, Ericsson, Exjobb, and JobTech/Platsbanken. Minc is registered but disabled
  (empty feed); the remaining requested employers are covered by JobTech's
  employer filter.
- OpenCode Browse CLI is installed and verified; `browse execute` works without
  the MCP server. Use it for discovery and the local browser lane.
- The research and implementation order are complete:
  - `docs/ARCHITECTURE.md` — decisions, components, data flow, budgets.
  - `docs/SOURCES.md` — verified endpoints, robots status, exclusions.
  - `docs/SOURCE-MATRIX.md` — full source inventory, browser requirements,
    anti-blocking playbook.
  - `docs/PLAN.md` — M0–M7 with acceptance criteria.
  - `docs/OPERATIONS.md` — deploy, VAPID rotation, browser lane, incidents.
- M7 deployment: `Dockerfile`, `docker-compose.yml` (NGINX + web + worker),
  `.github/workflows/ci.yml`, `docs/OPERATIONS.md`. Only the NGINX container
  publishes host ports; `web` is reached as `web:4321` on the Compose network.

## Commands

Working today:

```sh
npm run dev
npm run build
npm run preview
npm run check
npm test
npm run db:migrate
npm run worker
npm run ingest -- <id>
npm run sources:check -- <id>
npm run push:keys
npm run browser:check -- <url>
```

`npm run ingest` runs one source once; `--force` refreshes details, `--dry-run`
fetches without writing. The worker runs until SIGTERM and schedules from
`sources.next_run_at`. Docker: `docker compose up -d --build`; the `migrate`
service must complete before web/worker start.

Use the Astro background mode in this environment:

```sh
astro dev --background
astro dev status
astro dev logs --follow
astro dev stop
```

## Browser discovery (local, not production)

The OpenCode Browse CLI is installed and drives the real Chromium:

```sh
browse status
browse execute 'return await page.goto("https://example.com");' --timeoutMs=90000
```

`src/lib/browser.ts` wraps this as `createBrowseFetcher()` for local use:
`get()` returns rendered HTML for small/medium pages; `extract()` runs a focused
in-page script and returns compact data (links, JSON-LD, row data) for large
pages where `get()` would exceed the browse value limit. Use it only on
public/authorized pages; never to bypass a login, captcha or robots disallow.
Server deployments use the Playwright backend in `browser-playwright.ts`.

## Architecture at a glance

```
worker (Node) → adapters → normalize → relevance → dedupe/upsert → SQLite
                                                          ↓
browser ← HTML/SSE ← Astro SSR web process ← SQLite (WAL, FTS5)
browser ← Web Push ← worker (after commit)
```

- Web: Astro 7 SSR, `@astrojs/node` standalone. No React/Vue. Plain CSS.
- DB: `node:sqlite`, WAL, prepared statements. One file: `DATABASE_PATH`.
- Worker: separate process, `tsx`, schedules from `sources.next_run_at`.
- Scraping: ATS JSON first, JSON-LD second, server-rendered HTML last. No
  headless browser in the default path.
- Push: `web-push` + VAPID; subscriptions are anonymous.
- Seen state: browser-only; never add a user table for it.

Full rationale and invariants: `docs/ARCHITECTURE.md`.

## Target layout

```
db/migrations/          numbered SQL, append-only
docs/                   architecture, sources, plan, operations
public/sw.js            service worker (push + notificationclick)
scripts/                migrate, ingest CLI, live source check, push keys
src/lib/                db, config, jobs queries, normalize, relevance, ingest,
                        browser (local browse lane)
src/lib/sources/        registry + http client + one file per adapter
src/pages/              index.astro, jobs/[id].astro, api/*
src/components/         JobCard, JobList, Layout, SeenBootstrap
src/scripts/            browser-only: seen, filters, live, push
src/styles/             global.css (custom properties, system fonts)
tests/fixtures/<id>/    real trimmed responses, no PII
tests/adapters/         offline adapter tests
worker/                 scheduler + run loop
```

## Non-negotiable rules

1. **Idempotent ingest.** Same input twice ⇒ same rows. Unique
   `(source_id, external_id)` and canonical `url`; test it. Never
   `INSERT OR REPLACE` (it changes row ids and breaks seen state).
2. **Never hard-delete jobs.** Expire them; old links and notifications must
   resolve.
3. **Never trust scraped HTML.** Strip tags at ingest; never `set:html`
   scraped content. Escape output (Astro does by default).
4. **No user-supplied URL is fetched.** Adapters only fetch registry endpoints.
5. **All SQL is parameterized.** JSON columns validated by the schema.
6. **No source without permission.** `robots.txt`/ToS checked and recorded in
   `docs/SOURCES.md`; its §3 is the full exclusion list (SmartRecruiters API,
   Arm, Sony, E.ON `/services/`, LinkedIn/Indeed/Glassdoor). Do not work around
   a block.
7. **Two-phase detail fetching.** List each run; details only for new ids plus
   a small rolling refresh. Never fetch hundreds of details per cycle.
8. **Access ladder.** API → RSS/sitemap → JSON-LD → SSR HTML → browser
   discovery → permission/drop. The browser is never the first choice. The
   OpenCode Browse CLI (`browse execute`) and `src/lib/browser.ts` are for
   public/authorized pages; a browser must never bypass a login, captcha, robots
   disallow or ban. No rotating proxies or stealth plugins.
9. **Primary vs secondary.** Employer-owned boards are primary; JobTech is a
   secondary coverage net. Skip a secondary row when a primary row with the same
   fingerprint exists, and exclude directly covered employers from JobTech.
10. **Politeness.** Default 300 s interval (600 s for large boards), jitter,
    timeout 20 s, two retries, backoff, identifiable User-Agent with contact.
11. **Bootstrap is silent.** A source's first successful run must not push
    historical jobs (`notified_at` set).
12. **Seen state stays local.** No accounts, no server-side per-user tracking.
13. **Keep first paint server-rendered.** Client JS < 15 KB gzip and only
    enhances; the feed must work without it.
14. **Migrations are append-only.** Never edit a migration that has run; add a
    new numbered file.
15. **Never expose the Node port.** Bind `HOST=127.0.0.1` for bare Node. In
    Docker, bind `0.0.0.0` inside the container and publish no `web` port; the
    `nginx` service publishes 80/443 and proxies to `web:4321`. Keep
    `/api/health` off the public proxy. The request `Host` must match `SITE_URL`
    or `TRUSTED_HOSTS` (add a loopback host there for direct local checks). See
    `docs/SECURITY.md`.

## Adding a source (short version)

1. Follow `docs/SOURCES.md` §4: check robots, find a permitted endpoint, verify
   it live, identify a stable external id and description source.
2. Add one adapter file or reuse a contract (`workday`, `eightfold`, `varbi`,
   `html`, `rss`, `jsonld`). Set `tier: 'primary'` or `'secondary'` and
   `fetchMode: 'http'` or `'browser'`. Adapters return a `FetchResult`
   (`{ jobs, presentExternalIds }`) and never touch the DB.
3. Save a trimmed fixture under `tests/fixtures/<source>/` and write an offline
   test.
4. Register it in `src/lib/sources/registry.ts` with `enabled: false`.
5. `npm run sources:check -- <id>`, review the dry-run relevance, then enable.
6. Update `docs/SOURCES.md` (date, confidence, robots, interval).

## Conventions

- TypeScript strict; no `any` in shared code (use `unknown` + narrowing).
- `src/lib` must stay runtime-neutral: no `astro:*` imports, no browser-only
  globals. The worker imports the same modules with `tsx`.
- Timestamps are epoch milliseconds UTC; display in `Europe/Stockholm`.
  Date-only deadlines: 23:59:59 local; date-only posted dates: 12:00 UTC.
  Parse ISO 8601/date-only; never parse relative prose (`Posted 2 Days Ago`).
- Booleans in SQLite are `0`/`1`; JSON columns are `TEXT` + `json_valid`.
- URL canonicalization strips only known tracking params; keep functional ones
  (e.g. `domain` on Eightfold URLs).
- Employment types and work modes use the unions in `src/lib/types.ts`.
- Relevance stores every job; it only flags (`is_relevant`, score, reasons).
- Query the FTS table with bound, quoted terms; never interpolate raw user
  input into `MATCH` syntax.
- Log one JSON line per event; never log push endpoints or scraped personal data.
- Commits: imperative subject, one concern per commit; mention source/endpoint
  changes.

## Verification before saying "done"

```sh
npm run check
npm test
npm run build
```

Plus the milestone acceptance command in `docs/PLAN.md` (e.g. a second ingest
with `inserted 0`, an SSE event received, a push delivered). A summary is not
evidence; paste the exact command and result.

## Docs

- `docs/ARCHITECTURE.md` — why the system looks like this.
- `docs/SOURCES.md` — what we crawl, what we must not crawl, how to add one.
- `docs/SOURCE-MATRIX.md` — every verified source, browser/blocking status,
  access ladder, JobTech fallback and dedupe policy.
- `docs/PLAN.md` — M0–M7, file-level tasks, acceptance criteria, test matrix.
- `docs/SECURITY.md` — public/private network boundary and deployment controls.
- `deploy/nginx.conf` — reference TLS/HTTP3 proxy; never expose the Node port.
- Astro: https://docs.astro.build
  - Routing/pages: https://docs.astro.build/en/guides/routing/
  - Endpoints: https://docs.astro.build/en/guides/endpoints/
  - On-demand rendering: https://docs.astro.build/en/guides/on-demand-rendering/
  - Node adapter: https://docs.astro.build/en/guides/integrations-guide/node/
  - Styling: https://docs.astro.build/en/guides/styling/

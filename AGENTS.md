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

- Astro 7 minimal scaffold, no adapter, no DB, no app code.
- Contracts are pinned: `src/lib/types.ts`, `db/migrations/0001_init.sql`,
  `.env.example`.
- The research and implementation order are complete:
  - `docs/ARCHITECTURE.md` — decisions, components, data flow, budgets.
  - `docs/SOURCES.md` — verified endpoints, robots status, exclusions.
  - `docs/PLAN.md` — M0–M7 with acceptance criteria.
- **Next task: M0 in `docs/PLAN.md`.** Do not skip it; it creates the commands
  and DB plumbing every later task depends on.

## Commands

Working today:

```sh
npm run dev              # currently: astro dev
npm run build
npm run preview
```

Use the Astro background mode in this environment:

```sh
astro dev --background
astro dev status
astro dev logs --follow
astro dev stop
```

Added across M0–M5 (do not assume they exist yet):

| Command | Added in |
| --- | --- |
| `npm run check` | M0 |
| `npm test` | M0 |
| `npm run db:migrate` | M0 |
| `npm run worker` | M1 |
| `npm run ingest -- <id>` | M1 |
| `npm run sources:check -- <id>` | M1 |
| `npm run push:keys` | M5 |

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
src/lib/                db, config, jobs queries, normalize, relevance, ingest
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
8. **Politeness.** Default 300 s interval (600 s for large boards), jitter,
   timeout 20 s, two retries, backoff, identifiable User-Agent with contact.
9. **Bootstrap is silent.** A source's first successful run must not push
   historical jobs (`notified_at` set).
10. **Seen state stays local.** No accounts, no server-side per-user tracking.
11. **Keep first paint server-rendered.** Client JS < 15 KB gzip and only
    enhances; the feed must work without it.
12. **Migrations are append-only.** Never edit a migration that has run; add a
    new numbered file.

## Adding a source (short version)

1. Follow `docs/SOURCES.md` §4: check robots, find a permitted endpoint, verify
   it live, identify a stable external id and description source.
2. Add one adapter file or reuse a contract (`workday`, `eightfold`, `varbi`,
   `html`, `rss`, `jsonld`). Adapters return a `FetchResult`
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
- `docs/PLAN.md` — M0–M7, file-level tasks, acceptance criteria, test matrix.
- Astro: https://docs.astro.build
  - Routing/pages: https://docs.astro.build/en/guides/routing/
  - Endpoints: https://docs.astro.build/en/guides/endpoints/
  - On-demand rendering: https://docs.astro.build/en/guides/on-demand-rendering/
  - Node adapter: https://docs.astro.build/en/guides/integrations-guide/node/
  - Styling: https://docs.astro.build/en/guides/styling/

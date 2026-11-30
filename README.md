# Lund CE Jobs

A fast job board for **Computer Engineering students in Lund**. It polls
employers' own career pages and ATS boards for summer jobs, internships,
part-time roles and thesis projects, deduplicates them in SQLite, and serves a
server-rendered feed with browser-local seen state, live updates and Web Push
notifications.

**Status: M0–M7 implemented.** The SSR feed, SQLite/FTS database, ingest worker,
browser-local seen state, filters, SSE, Web Push, M6 sources, Docker/compose with
NGINX/HTTP3, CI and the Playwright browser lane are in place. Backups are
intentionally deferred. See [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

## Documentation

- [`AGENTS.md`](AGENTS.md) — how to work in this repo (read first).
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — system design and decisions.
- [`docs/SOURCES.md`](docs/SOURCES.md) — verified employers/endpoints, robots
  status, and the playbook for adding a source.
- [`docs/SOURCE-MATRIX.md`](docs/SOURCE-MATRIX.md) — the full source inventory,
  browser requirements, anti-blocking playbook and JobTech fallback.
- [`docs/PLAN.md`](docs/PLAN.md) — milestones and acceptance criteria.
- [`docs/OPERATIONS.md`](docs/OPERATIONS.md) — deploy, VAPID rotation, browser
  lane, health and incident runbook.
- [`docs/SECURITY.md`](docs/SECURITY.md) — deployment boundary, headers, CSP and
  reverse-proxy checklist.
- [`deploy/nginx.conf`](deploy/nginx.conf) — reference TLS/HTTP3 reverse proxy.
- [`docker-compose.yml`](docker-compose.yml) — NGINX/web/worker/migrate stack.
- [`src/lib/types.ts`](src/lib/types.ts) — shared domain contracts.
- [`db/migrations/0001_init.sql`](db/migrations/0001_init.sql) — database schema.

## Quick start

```sh
npm install
npm run db:migrate
npm run ingest -- axis
npm run worker        # in a second terminal
npm run dev
```

Docker (NGINX + web + worker + one-time migrations):

```sh
mkdir -p certs certbot-www   # fullchain.pem + privkey.pem
cp .env.example .env
# set SITE_URL, CONTACT_EMAIL and VAPID keys
docker compose up -d --build
docker compose ps
```

The dev server runs at `http://localhost:4321` and binds loopback by default.
In production, the Docker stack puts NGINX in front and publishes no web port;
see
[`docs/SECURITY.md`](docs/SECURITY.md). In this environment, prefer background
mode:

```sh
astro dev --background
astro dev status
astro dev logs --follow
astro dev stop
```

`npm run ingest -- <source> --dry-run` fetches without writing. Run the worker
and the web process against the same `DATABASE_PATH`.

## Design in one paragraph

Two Node processes share one SQLite file (WAL + FTS5). A worker polls each
employer board through a small adapter, normalizes and scores postings, and
upserts them idempotently; the Astro SSR web process reads the same DB and
serves HTML, JSON and an SSE stream. Seen state lives in `localStorage`; closed
tabs are reached with Web Push. A separate browser lane (`src/lib/browser.ts`,
OpenCode Browse locally; Playwright on a server) handles permitted JS-only pages
without bypassing logins or robots rules. No accounts, no client framework, no
scraping of aggregators.

## License / use

Personal student project. Job data belongs to the employers; every listing links
back to the original posting. See `docs/SOURCES.md` for the crawling policy.

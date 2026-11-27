# Lund CE Jobs

A fast job board for **Computer Engineering students in Lund**. It polls
employers' own career pages and ATS boards for summer jobs, internships,
part-time roles and thesis projects, deduplicates them in SQLite, and serves a
server-rendered feed with browser-local seen state, live updates and Web Push
notifications.

**Status: architecture and contracts are complete; implementation starts at
M0 in [`docs/PLAN.md`](docs/PLAN.md).** The Astro app is still the minimal
starter — there is no feed yet.

## Documentation

- [`AGENTS.md`](AGENTS.md) — how to work in this repo (read first).
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — system design and decisions.
- [`docs/SOURCES.md`](docs/SOURCES.md) — verified employers/endpoints, robots
  status, and the playbook for adding a source.
- [`docs/PLAN.md`](docs/PLAN.md) — M0–M7 with acceptance criteria.
- [`src/lib/types.ts`](src/lib/types.ts) — shared domain contracts.
- [`db/migrations/0001_init.sql`](db/migrations/0001_init.sql) — database schema.

## Quick start

```sh
npm install
npm run dev
```

The dev server runs at `http://localhost:4321`. In this environment, prefer the
background mode:

```sh
astro dev --background
astro dev status
astro dev logs --follow
astro dev stop
```

Database migration, ingestion, tests and the worker are added in M0–M1; see
`docs/PLAN.md`.

## Design in one paragraph

Two Node processes share one SQLite file (WAL + FTS5). A worker polls each
employer board through a small adapter, normalizes and scores postings, and
upserts them idempotently; the Astro SSR web process reads the same DB and
serves HTML, JSON and an SSE stream. Seen state lives in `localStorage`; closed
tabs are reached with Web Push. No accounts, no client framework, no scraping
of aggregators.

## License / use

Personal student project. Job data belongs to the employers; every listing links
back to the original posting. See `docs/SOURCES.md` for the crawling policy.

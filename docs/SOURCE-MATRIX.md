# Source matrix — Lund/Malmö student CS & engineering jobs

Research snapshot: **2026-11-27**. Every endpoint below was probed live with a
desktop Chrome UA; "verified" means real listings were returned. This is the
inventory and access/blocking playbook; `docs/SOURCES.md` holds the detailed
adapter contracts for the direct employer boards.

## 0. The short answer

- **The ATS/API/RSS/JSON-LD portfolio needs no browser for ongoing polling.**
  Direct ATS APIs, sitemaps, RSS, JSON-LD and server-rendered HTML cover all of
  them. ARKAD's curated `/jobs` page is the one useful browser-poll source.
- **The OpenCode Browse extension works here.** `browse execute` drives the real
  Chromium (with existing logins) and `src/lib/browser.ts` wraps it. The MCP
  server is not configured, but the CLI is enough for discovery and a local
  browser lane. Verified: Region Skåne's blocked sitemap yielded 1,417 URLs,
  ARKAD rendered 48 external jobs, Tarsier's Simployer page is curl-readable with
  0 jobs, and CareerHub redirects to LU SSO.
- **Region Skåne is the only high-value site that blocks curl** (Akamai 403 on
  every path). Its 79 Lund ads are available through JobTech, so a browser lane
  is optional.
- **Browser useful for discovery:** Sony global careers (403). Ideon's company
  directory and Tarsier's Simployer page are curl-readable, but easier to
  inspect rendered. ARKAD (Squarespace SPA with a curated external-job list)
  needs a browser on every refresh; it is optional but high-discovery.
- **Do not automate:** SmartRecruiters API, Arm iCIMS apply pages,
  LinkedIn/Indeed/Glassdoor, LTH's `/exjobb` API (401 token), JobTeaser/CareerHub
  (SSO), and aggregators whose robots disallow job/search paths.
- Browser automation is **not** a way around a robots disallow, login, captcha or
  ban. It renders public pages; if that still fails, request permission or drop
  the source.

## 1. Access modes

| Mode | Meaning | Production use |
| --- | --- | --- |
| `api` | Public JSON/XML API | Preferred |
| `rss` | RSS/Atom feed | Preferred |
| `jsonld` | `JobPosting` JSON-LD on public pages | Preferred, two-phase |
| `html` | Server-rendered listing/detail pages | Allowed, low rate |
| `browser-discovery` | Browser renders once to reveal an API/ATS | One-off; then `api`/`html` |
| `browser-poll` | Render every poll | Last resort, separate lane |
| `prohibited` | Robots/ToS/login forbid automation | Do not crawl |

## 2. Tier 1 — implement now (HTTP, verified)

| # | Source | Category | Entry point | Mode | Yield on 2026-11-27 | Robots | Browser |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Axis** | Lund tech employer | `POST https://axis.wd3.myworkdayjobs.com/wday/cxs/axis/External_Career_Site/jobs` | `api` | 46 Lund | Allowed (only `/refreshFacet/` disallowed) | No |
| 2 | **Alfa Laval** | Lund tech employer | `POST https://alfalaval.wd3.myworkdayjobs.com/wday/cxs/alfalaval/Alfa_Laval_jobs/jobs` | `api` | 28 Lund | Allowed | No |
| 3 | **Arm** | Lund tech employer | `https://careers.arm.com/location/lund-skane-county-sweden-jobs/33099/2661886-3337385-2693678/4` → `/job/lund/...` | `jsonld` | **15 Lund** (3 interns, 6 graduates) | Only `/search-jobs/` disallowed; sitemap/location/job allowed | No |
| 4 | **Ericsson** | Lund tech employer | `https://jobs.ericsson.com/careers/sitemap_index.xml?domain=ericsson.com` | `jsonld` | 7 Lund | Allowed `/careers` + sitemap | No |
| 5 | **Qlik** | Lund tech employer | `https://careerhub.qlik.com/careers/sitemap_index.xml?domain=qlik.com` | `jsonld` | 1 Lund (allowEmpty) | Allowed `/careers` | No |
| 6 | **Tetra Pak** | Lund tech employer | `https://jobs.tetrapak.com/sitemap.xml` (RSS, 204 items) | `rss` | 13 Lund | Allowed; avoid `/applybutton/`, `/services/` | No |
| 7 | **Massive (Ubisoft)** | Malmö games | `https://www.massive.se/career/jobs/` → `/job/<slug>-<id>/` | `html` | ~10 Malmö | Allowed | No |
| 8 | **Lund University** | University | `https://lu.varbi.com/en/` → `what:job/jobID:<id>` | `html` | 132; CS amanuensis/student roles | Named SEO bots only | No |
| 9 | **Lunds kommun** | Municipality | `https://lund.varbi.com/?s=1&o=1&ss=2&os=1` | `html` | Mostly non-tech | Allowed | No |
| 10 | **Exjobb.com** | Thesis marketplace | `https://exjobb.com/ort/lund` (and `/ort/malmo`) → `/exjobb/<slug>-<hex>` | `jsonld` | **41 Lund, 3 Malmö** | Allowed; sitemap | No |
| 11 | **Academic Work** | Student staffing | `https://www.academicwork.se/lediga-jobb/it`; `/lediga-jobb/malm%C3%B6/teknik` | `html` contract; JobTech coverage | 93 IT Sweden; 12 Malmö tech | `/api/` disallowed; HTML allowed | No |
| 12 | **StudentConsulting** | Student staffing | `https://www.studentconsulting.com/sv/lediga-jobb/lund?city=118`; `/malmo?city=117`; `/it?cat=8` | `html` contract; JobTech coverage | 20 Lund; Axis extra jobs, junior testare | No explicit directives; content-signal preamble | No |
| 13 | **JobTech (Platsbanken)** | National API / coverage net | `GET https://jobsearch.api.jobtechdev.se/search` | `jobtech` | 760 Lund; 210 Data/IT; 173 technical; 35 within 30 km of Lund | CC0; public, no key | No |
| 14 | **JobTech Links** | Link aggregator | `GET https://links.api.jobtechdev.se/joblinks?q=...` | `api` | ~30 % extra ads; truncated; link-out required | CC0 | No |
| 15 | **Huawei Sweden R&D** | Lund tech employer | `https://huaweisweden.teamtailor.com/jobs.rss` | `rss` | 8 Lund (6 master's theses, AI/6G/LLM + program) | Teamtailor RSS; `tt:city`; robots allows public jobs | No |
| 16 | **Advenica** | Malmö tech employer | `https://advenica.teamtailor.com/jobs.rss` | `rss` | 7 Malmö (Rust, FPGA, embedded, pentest) | Same Teamtailor contract; `tt:city=Malmö`; mostly experienced, keep student filter | No |

Verified details that matter:

- **Arm** — `careers.arm.com/robots.txt` is just `User-agent: * / Disallow:
  /search-jobs/`. Do **not** use `/search-jobs/` or the iCIMS apply host
  (`earlycareers-arm.icims.com`, `Disallow: /`). The location page and every
  `/job/lund/...` page are allowed and carry `JobPosting` JSON-LD. Examples:
  *GPU Compiler Intern*, *GPU Hardware Intern*, *ML Software Engineering Intern*,
  *Graduate ML Software Engineer*.
- **Tetra Pak** — `sitemap.xml` is actually an RSS 2.0 feed (2 MB, 204 items).
  Items have only `title`, HTML `description`, `link`; no `pubDate`. 13 Lund
  items, e.g. *Future Talent - Service Engineer*, *Commissioning Specialist*.
- **Exjobb.com** — 41 Lund / 3 Malmö theses; detail pages have `JobPosting`
  JSON-LD; sitemap has 419 detail URLs. Robots allows everything except
  `/admin`, `/panel`, `/profil`, `/claim/`. Thesis titles are high-signal for CS.
- **Academic Work** — server-rendered; `/lediga-jobb/it` shows 93 IT jobs and
  detail URLs like `/lediga-jobb/j/<slug>/<id>`. Do not call `/api/`; use the
  sitemap and city/category pages. `?city=117` is Malmö.
- **StudentConsulting** — stable numeric id at the end of
  `/sv/lediga-jobb/<city>/<slug>/<id>`. Lund page had 20 jobs including
  *Extrajobb för studenter till Axis*, *Junior testare*, *Instruktör i
  cybersäkerhet*. No explicit `Disallow` lines, but the robots file is a
  content-signal preamble; keep it low-rate and link out.
- **JobTech** — Government API, ads are CC0. Use:
  `municipality=muSY_tsR_vDZ` (Lund) and `oYPt_yRA_Smm` (Malmö);
  `occupation-field=apaJ_2ja_LuF` (Data/IT),
  `6Hq3_tKo_V57` (technical), `kJeN_wmw_9wX` (natural science);
  `worktime-extent=947z_JGS_Uk2` (part-time); `limit` max 100, `offset` max 2000.
  The app uses `resdet=full` (it carries the address and description) and does
  **not** fan out into `/ad/{id}` on a run: 100-hit pages, 3 municipality
  groups, local employer and technical-field filters. Example hit: *Student in
  AI: RAG for MAX IV data (part-time, temporary)* at Lund University.
- **JobTech is a coverage net, not the primary feed.** It also contains Axis,
  Ericsson, LU, Arm, Tetra Pak and the staffing agencies. Use it as a secondary
  tier and exclude employers already covered directly (see §8).
- **Huawei Sweden R&D** — Teamtailor RSS (`/jobs.rss`) has 28 items, 8 in
  Lund: six master's theses (AI-native 6G, on-device LLM policy, system
  simulator, AI accelerators, human-AI interaction, AI experiences), plus the
  Huawei Competition Talent Program. `tt:city` gives the location; robots
  disallows only `/app/`, `/messages/`, `/jobs/internal/`.
- **Advenica** — Teamtailor RSS has 7 Malmö roles: Rust, FPGA verification,
  FPGA design, embedded, pentest. `tt:city=Malmö`; student relevance is role-
  dependent, so keep the relevance filter.
- **Teamtailor contract** — `GET https://<company>.teamtailor.com/jobs.rss`;
  items carry `title`, `description`/`content:encoded`, `link`, `pubDate`,
  `tt:city`, `tt:department`; external id is the trailing numeric id in the
  link (`/jobs/<id>-<slug>`). Robots allows public job pages.


### Requested employer coverage

Direct employer boards (implemented, enabled unless noted): Axis, Alfa Laval,
Huawei Sweden R&D, Advenica, Tetra Pak, Arm, Ericsson. Exjobb.com is a
secondary thesis marketplace. JobTech (Platsbanken) is the secondary coverage
net and is queried for the remaining requested employers and the public sector:

- **Tech / industry:** E.ON, Sinch, Combain, Tactel, Parkster, Frontit,
  Capgemini, Alstom, Scania, Saab, Neo4j, Schneider Electric, Scanfil, Combine
  Control Systems, Rivian, Sandberg, Lime, Novotek, Bring, Axiom (formerly Flex
  Power Modules), AFRY, Bosch, Combitech, Nordea, Handelsbanken, Xenergic,
  Netcompany, Knightec Group, Siemens Energy, ABB, Regin, CGI, ASSA ABLOY,
  Zenseact, Hitachi Energy, Granitor Systems.
- **Staffing / student:** Academic Work, StudentConsulting, Adecco, Randstad,
  Manpower, SJR, Poolia.
- **Public sector:** Lunds universitet, Lunds kommun, Malmö kommun, Region Skåne,
  Malmö universitet, Skånetrafiken, Länsstyrelsen Skåne, MAX IV.

JobTech's `employer` filter is full-text, not exact, so the adapter queries the
configured municipalities and filters the employer name locally. An employer
listed here is *queried* every cycle; it only appears if it has an active local
posting. Minc's Teamtailor feed is currently empty and stays disabled.

### Near-misses (discovered, not added)

- **Sinch (Malmö)** — 3 current roles via JobTech (`Senior Data Platform
  Engineer`, `Sr Product Designer`). Its own site is Oracle Recruiting Cloud
  with a JS shell; use JobTech, not a custom scraper.
- **Sectra** — 60 openings but essentially Linköping (plus US/EU); no Lund
  presence in the current feed. Skip.
- **Netcompany** — Copenhagen/Aarhus/Aalborg consulting; only useful for
  Greater Copenhagen, not Lund.

## 3. Tier 2 — public sector and coverage (HTTP, low current yield)

| Source | Entry point | Mode | Yield | Notes |
| --- | --- | --- | --- | --- |
| **Region Skåne** | `https://www.skane.se/skanejobssitemap.xml` | `browser-poll` / JobTech | 1,417 URLs; 79 Lund via JobTech | Curl gets Akamai 403 on every path; Chromium returns 200 and JSON-LD. Prefer JobTech `employer=Region Skåne` + `municipality=Lund`; browser lane only if coverage is insufficient. |
| **Malmö stad** | `https://web103.reachmee.com/ext/I021/1614/main?site=13&lang=SE&validator=bc3d29f17186d3d441b1b97e1652e40a` | `html` | 111 jobs; no current CS | ReachMee; detail `job_id`; robots allows. |
| **Malmö University** | `https://web103.reachmee.com/ext/I005/1015/main?site=6&validator=df9f5539db53eab37b3e3087d2a2669b&lang=SE` | `html` | 13 SE / 2 EN; no current CS | ReachMee; low but correct coverage. |
| **ESS** | `https://web103.reachmee.com/ext/I003/307/main?site=5&validator=81c6ac3b129d9934819125b0bee9b3b9&lang=UK` | `html` | 2 jobs, no student | ReachMee; `www.ess.eu` 530; keep disabled. |
| **Offentliga jobb** | `https://offentligajobb.se/lediga-jobb/lan/sk%C3%A5ne-l%C3%A4n`; `/lediga-jobb/lan/lund`; `/lediga-jobb/yrke/data-it` | `html` | 25 Skåne/Lund; no current Lund IT | Aggregator; GUID in detail URL; only if public-sector coverage matters. |
| **StudentJob.se** | `https://www.studentjob.se/deltidsjobb/lund`; `/deltidsjobb/malmo`; `/examensarbete/lund` (0) | `html` | 13 part-time Lund; low tech | `data-job-opening-id`; robots disallows `/api/`, `/vacancies*`, search. |
| **Sommarjobb.se** | `https://sommarjobb.se/sommarjobb-i-lund/`; sitemap | `html` | Sparse | WordPress; city pages; low tech. |
| **Ingenjörsjobb.se** | `https://ingenjorsjobb.se/jobs?q=Lund` | `html` | Unverified | `Crawl-delay: 1`; `/rss/` disallowed. |
| **Ny Teknik** | `https://beta-jobb.nyteknik.se/` | `html`/`jsonld` | Low | `ItemList` JSON-LD; no Lund hits on index. |
| **Randstad** | `https://www.randstad.se/jobb/` | `html` | Weak | 770 KB unfiltered; robots disallows many search permutations; parse city from slug. |
| **ARKAD** | `https://www.arkadtlth.se/jobs` | `browser-poll` | 48 external jobs on 2026-11-27 (Sinch, Advenica, Netcompany, Axis theses, …) | Squarespace SPA; robots allows; curated and high discovery value; refresh weekly or 30–60 min |
| **Länsstyrelsen Skåne** | `https://lansstyrelsen.varbi.com/se/` | `html` | 80 national; 0 Skåne today | Keep disabled until Skåne jobs appear. |
| **Skånetrafiken** | `https://www.skanetrafiken.se/om-oss/jobba-hos-oss/` | — | None | No own listings. |

## 4. Tier 3 — low yield, keep disabled

| Source | Entry point | Why disabled |
| --- | --- | --- |
| **Sony (Lund)** | `POST https://sonyglobal.wd1.myworkdayjobs.com/wday/cxs/sonyglobal/Sony_Europe_Careers/jobs` | API and sitemap show 29 jobs, no current Lund; the indexed Lund thesis page is inconsistent/stale. Global careers is 403 to curl; use browser only to rediscover. |
| **King (Malmö)** | `POST https://xboxgaming.wd1.myworkdayjobs.com/wday/cxs/xboxgaming/King_External_Careers/jobs` | 1 Malmö senior backend; 1 Stockholm PhD intern; not student-heavy. |
| **Sharkmob (Malmö)** | `https://career.sharkmob.com/jobs.rss` | 8 Malmö jobs, mostly senior. |
| **Minc (Malmö)** | `https://startupjobs.minc.se/jobs.rss` | Valid Teamtailor RSS, 0 items. |
| **Baxter/Gambro** | `POST https://baxter.wd1.myworkdayjobs.com/wday/cxs/baxter/baxter/jobs` | Workday works; no Lund roles (3 Sweden). |
| **Tarsier Studios** | `https://tarsier.recruitment.simployer.com/careers` | Simployer ATS: Next.js `__NEXT_DATA__` is curl-readable; currently 0 jobs. No browser needed if it reopens. |
| **Ideon Science Park** | `https://ideon.se/companies-a-z/` | Company directory (400+ employers), **not a job feed**; use as employer discovery. |
| **IKEA, Neo4j, Verisure, Oatly, consultancies** | various | Unverified ATS; use JobTech/browser discovery before adding. |

## 5. Browser-required / browser-blocked

| Site | What happens with plain HTTP | Browser needed? | Workaround | Production path |
| --- | --- | --- | --- | --- |
| **Region Skåne** | 403 Akamai on pages, sitemap, robots, static JS | **Yes, every poll** if direct | OpenCode Browse or Chromium gets 200; sitemap + `JobPosting` JSON-LD | Use JobTech (`employer=Region Skåne`, 79 Lund) first; browser lane at 60 min only if needed |
| **Sony global careers** | 403 on `sony.com`; Workday API 200 but incomplete | Discovery only | Browser reveals Workday; poll Workday | Disabled until Lund roles appear on the board |
| **Ideon** | 200; company directory, no job feed | No | Parse `companies-a-z` for employer names | Discovery list, not a source |
| **Tarsier** | 200; Simployer `__NEXT_DATA__`; 0 jobs | No | Parse JSON if jobs return | Disabled until jobs appear |
| **ARKAD** | Squarespace SPA; job cards render client-side | **Yes, every refresh** | OpenCode Browse or Chromium; extract external `Show ad` links | Browser lane 30–60 min or weekly; curated external jobs, high discovery value |
| **ErasmusIntern** | Cloudflare challenge even on robots | No | Drop | Do not evade |
| **CareerHub / JobTeaser** | 302 to LU SSO | No | University-sanctioned feed only; user-initiated browse handoff for a one-off snapshot | Do not automate; no login bypass |
| **LTH `/exjobb` API** | 401 `token` required | No | Student login only | Drop; use Exjobb.com |
| **Arm iCIMS apply** | Robots `Disallow: /` | No | Use Arm JSON-LD and link out | Never crawl apply pages |
| **SmartRecruiters API** | Robots allows only LinkedInBot | No | Employer HTML (Massive) or permission | Do not use |
| **LinkedIn / Indeed / Glassdoor** | ToS/robots prohibit | No | — | Never |
| **EURES API** | 307 → 403 `sorry.ec.europa.eu` | No | Manual/portal only | Drop |
| **Adecco / Manpower** | SPA shells; no endpoint found | Discovery | Browser may reveal an API | Drop until verified |

### Login-gated sources

CareerHub/JobTeaser, LTH's exjobb portal and LinkedIn/Indeed are **not** public
job feeds. For the user's own CareerHub/LTH access, the Browse extension can do
a **user-initiated handoff**: open the tab, let the user log in, then read the
page once. Do not schedule that as a crawler, do not store session cookies, and
do not automate LinkedIn/Indeed. If a university feed is needed, ask LU for a
sanctioned export.

### Browser command used for discovery

The OpenCode Browse extension is installed and the `browse` CLI works. The MCP
server is not configured in this workspace, but the CLI is enough:

```sh
# Render a public page in the real browser and print a JSON envelope.
browse execute 'return await page.goto("https://example.com");' --timeoutMs=90000
# The execute body has `page` in scope for navigation; return a value.
# A BrowserFetcher extract body runs inside the page with DOM globals and
# must return small JSON (links, JSON-LD, rows), never the whole DOM.
```

`src/lib/browser.ts` wraps this as `createBrowseFetcher()` and is the local
browser lane. It renders the page, returns `{ status, finalUrl, html }`, and is
only for public/authorized pages. The extension supports human handoff for
logins/2FA, but an unattended crawler must not rely on a signed-in session or
use it to bypass a login/robots/captcha.

For a headless fallback without Browse:

```sh
timeout 45 chromium --headless=new --no-sandbox --disable-gpu \
  --disable-dev-shm-usage \
  --user-agent="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36" \
  --virtual-time-budget=10000 --dump-dom "<url>" > /tmp/out.html 2>/dev/null
```

Use either to inspect the DOM for ATS links, JSON-LD, `__NEXT_DATA__` or XHR
endpoints, then poll the discovered API with plain HTTP. For a production
browser lane, use Playwright/CDP with a persistent profile, concurrency 1,
30–60 min intervals, a 45 s timeout and no stealth/proxy tricks.

### Discovery-only lists (not job feeds)

- **Ideon companies A–Z** — `https://ideon.se/companies-a-z/` lists 400+
  employers in Lund (ARM, Axis, Arriver, Axiell, …). Use it to seed the source
  registry, not as a job source.
- **ARKAD** — `/jobs` (curated external job links) and `/exhibitors` (~130
  companies). Browser-rendered; excellent for finding employers and thesis
  openings. Refresh weekly or 30–60 min.
- **GitHub internship lists** — `cavlero/Tech-Internships-Europe` and
  `dreamworkhq/Open-Tech-Internships-2027` (raw markdown, updated daily). Use as
  discovery for Arm/Ericsson-type roles; never as canonical rows.
- **Ideon/Medicon/Minc portfolio pages** — company discovery, not jobs.

## 6. Prohibited / dead / no feed

**Prohibited or login-gated:** SmartRecruiters API, Arm iCIMS apply pages,
LinkedIn, Indeed, Glassdoor, LTH exjobb API, JobTeaser/CareerHub, ErasmusIntern,
EURES API (403), Careerjet/Jooble/Talent.com/StepStone/Monster (robots disallow
job/search/API paths).

**Dead or no usable feed (checked 2026-11-27):** Blocket Jobb (DNS fail), The
Local Jobs (redirects to editorial tag), LUS (`lus.se` parked), LARM Lund
(`larm.nu`, `arena.lth.se` DNS fail), Nordic Game Jobs / GameJobs (dead/parked),
Teknologkåren `teknologkaren.se` (455; real site is `tlth.se`, no job board),
Skånetrafiken (no own listings), ESS `www.ess.eu` (530; use ReachMee),
Computer Sweden jobs (404), AIESEC Lund (no feed).

## 7. Anti-blocking playbook

### 7.1 Access ladder

For every source, try in order:

1. Official API/XML/JSON.
2. RSS/Atom or sitemap (with `lastmod`).
3. `JobPosting` JSON-LD on public detail pages.
4. Server-rendered HTML listing.
5. Browser **discovery** (one-off) to find an API/ATS.
6. Browser **polling** (last resort, separate lane).
7. Permission request, secondary aggregator, or drop.

Never jump to 5–6 before checking 1–4.

### 7.2 HTTP client rules

- **Identify honestly where the site permits crawlers.** Use
  `INGEST_USER_AGENT` with a contact URL for feeds/APIs. A desktop browser UA is
  only for pages that require it and whose robots allow access; do not use it to
  evade a block.
- **Headers:** `Accept`, `Accept-Language: en-US,en;q=0.9,sv;q=0.8`,
  `Accept-Encoding: gzip, deflate, br`, a sensible `Referer` (careers page),
  and `Cache-Control: no-cache`.
- **Cookie jar per host** for locale, consent and Cloudflare clearance cookies.
  Do not share cookies across hosts.
- **Conditional GET:** `If-None-Match`/`If-Modified-Since`; treat 304 as a
  successful no-op.
- **Per-host concurrency 1–2**, 1 request/1–2 s, jitter ±20 %. Global ingest
  concurrency stays at 6, but a single host never sees parallel bursts.
- **Backoff:** 429/503 → `Retry-After` or `2^failures` capped at 1 h; circuit
  breaker after 3 consecutive failures.
- **Two-phase fetch:** list all ids; fetch details only for new/changed ids
  (`presentExternalIds`), never hundreds of details per cycle.
- **Cache** raw responses and parsed listings; prune after 30 days. Most polls
  should be 304s or small list responses.

### 7.3 Browser lane rules

- Only for a source with `fetchMode: 'browser'` and robots-allowed public pages.
- Separate process, concurrency 1, ≥30 min interval, 45 s timeout, memory cap.
- Persistent profile (`BROWSER_PROFILE_DIR`), normal desktop UA, no stealth
  plugins, no rotating proxies, no captcha solving.
- `src/lib/browser.ts` implements the local `browse` backend
  (`createBrowseFetcher()`): `get()` for rendered HTML, `extract()` for compact
  in-page data when the DOM exceeds the browse value limit. Production adds a
  Playwright backend behind the same `BrowserFetcher` contract.
- Render, then parse the DOM/JSON-LD; if an API appears in the network log, move
  the adapter to HTTP and stop rendering.
- If Cloudflare/login remains, mark the source degraded and stop; do not fight
  it.

### 7.4 Fallback and monitoring

- Primary source fails 3× → mark degraded; keep old jobs; alert.
- If a secondary aggregator covers the same employer, keep the feed populated
  (JobTech for Region Skåne/Axis/Ericsson/LU/Arm/Tetra Pak/staffing).
- Health should expose: last success, consecutive failures, HTTP status, block
  type (403/429/Cloudflare/parse-zero), fetched count, inserted/updated count.
- Alert on a sudden zero-parse run; never expire the feed on a 403 or a zero
  parse.

## 8. Deduplication across primary and secondary sources

- `SourceConfig.tier = 'primary'` for employer-owned boards; `'secondary'` for
  JobTech, JobTech Links and Offentliga jobb.
- **Primary wins.** A secondary row is skipped when an existing primary job has
  the same `fingerprint` (company + normalized title + location). The secondary
  id is logged; a future `job_aliases` table can keep the mapping if needed.
- **Exclude direct employers from secondary queries.** JobTech supports
  `employer=...`; skip Axis, Alfa Laval, Ericsson, Qlik, Arm, Tetra Pak, LU,
  Lunds kommun, Massive, Academic Work and StudentConsulting when they are
  covered directly. Use JobTech for the long tail (Region Skåne, small firms,
  startups, public sector) and for discovery.
- Never merge two rows across sources; the schema's `source_id` cannot represent
  both. Canonical URL is a safety net, not a merge key.
- JobTech Links can duplicate JobTech Search; dedupe by `id`/URL and prefer
  Search's richer record.

## 9. Recommended implementation order

1. **Arm** — best student yield (15 Lund; interns/graduates), allowed, JSON-LD.
2. **Huawei Sweden R&D** — 8 Lund, six master's theses; Teamtailor RSS.
3. **JobTech** — coverage net and employer discovery; official CC0 API.
4. **Exjobb.com** — 41 Lund theses; high signal for CS.
5. **Academic Work** — 93 IT jobs; student staffing; SSR HTML.
6. **StudentConsulting** — 20 Lund student/extrajobb; SSR HTML.
7. **Advenica** — 7 Malmö Rust/FPGA/embedded; Teamtailor RSS.
8. **Tetra Pak** — 13 Lund; trivial RSS adapter.
9. **Region Skåne via JobTech** — 79 Lund; avoids the Akamai browser block.
10. **Malmö stad / Malmö University** — ReachMee; low current CS yield but
    correct public-sector coverage.
11. **Sony / King / Sharkmob / ESS / Minc** — disabled until a live student role
    appears.
12. **ARKAD `/jobs`** — browser-only curated external jobs; refresh weekly or
    30–60 min; high discovery value but not a canonical employer feed.
13. **Browser lane** — `src/lib/browser.ts` (browse) is available now; add a
    Playwright backend for unattended deployment only when a real source needs
    it. Region Skåne is already covered by JobTech, so the lane is optional.

## 10. What this means for the architecture

- Keep the normal worker HTTP-only. `fetchMode: 'browser'` is an isolated lane,
  not the default.
- Store `tier` and `fetchMode` in the source registry; the DB only stores
  runtime state.
- Use `presentExternalIds` and 304 no-ops so a blocked/partial fetch never
  expires jobs.
- JobTech is the safety net: it is an official API, CC0, and covers the
  employers whose own sites are fragile.
- Do not build around evasion. The reliable strategy is official APIs,
  sitemaps/RSS, JSON-LD, polite HTML, and a permission request when a site says
  no.

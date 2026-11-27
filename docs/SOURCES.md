# Sources

The launch set and exclusion reasons below were checked against the live site on
**2026-11-27**. Confidence is stated explicitly; do not "upgrade" an unverified
endpoint in code without repeating the check. Employer career pages change ATS
vendors without notice.

The goal is **employers' own postings**, not aggregators. Prefer a public ATS
API, then JSON-LD, then server-rendered HTML. Never plan around a headless
browser unless a permitted, high-value source has no alternative.

## 1. Launch set (enabled)

| # | Employer | Where | Adapter | Endpoint / entry point | Robots | Verified |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **Axis Communications** | Lund HQ | `workday` | `POST https://axis.wd3.myworkdayjobs.com/wday/cxs/axis/External_Career_Site/jobs` | Allowed (only `/refreshFacet/` disallowed; sitemap advertised) | API + detail |
| 2 | **Alfa Laval** | Lund | `workday` | `POST https://alfalaval.wd3.myworkdayjobs.com/wday/cxs/alfalaval/Alfa_Laval_jobs/jobs` | Allowed (`/Alfa_Laval_jobs/` explicitly allowed) | API + detail |
| 3 | **Ericsson** | Lund | `eightfold` | `GET https://jobs.ericsson.com/careers/sitemap_index.xml?domain=ericsson.com` → `sitemap.xml?domain=ericsson.com` | Allowed (`/careers`, sitemap; other paths disallowed) | Sitemap + detail JSON-LD |
| 4 | **Qlik** | Lund | `eightfold` | `GET https://careerhub.qlik.com/careers/sitemap_index.xml?domain=qlik.com` → `sitemap.xml?domain=qlik.com` | Same Eightfold policy; sitemap path under `/careers` | Sitemap; detail not spot-checked |
| 5 | **Massive Entertainment (Ubisoft)** | Malmö | `html` | `GET https://www.massive.se/career/jobs/` then `/job/<slug>-<id>/` | Allowed (`Disallow:` empty) | Listing + detail HTML |
| 6 | **Lund University** | Lund | `varbi` | `GET https://lu.varbi.com/en/` | Allowed (only named SEO bots blocked) | Listing + detail HTML |
| 7 | **Lunds kommun** | Lund | `varbi` | `GET https://lund.varbi.com/?s=1&o=1&ss=2&os=1` | Allowed (same policy) | Listing + detail HTML |

Notes:

- **Axis and Alfa Laval use the same Workday CXS contract.** One adapter, two
  tenant/site pairs in `SourceConfig.meta`.
- **Ericsson and Qlik use Eightfold.** Their JSON APIs return `401`; the
  allowed route is the sitemap, then the public detail page's
  `JobPosting` JSON-LD. Ericsson's sitemap had 558 URLs, 7 containing `lund`;
  Qlik's had 1 Lund URL (tax accountant — likely filtered out by relevance).
  Set `allowEmpty: true` for Qlik: zero Lund roles is a valid state.
- **Massive's SmartRecruiters API is off-limits** (see §3), but its own
  server-rendered careers site is allowed and contains everything needed.
- **Varbi** has no JSON API. Both tenants are server-rendered; parse the list,
  then the detail page for the description and deadline.

## 2. Verified endpoint contracts

### 2.1 Workday CXS (Axis, Alfa Laval)

Listing request:

```http
POST /wday/cxs/{tenant}/{site}/jobs
Content-Type: application/json

{
  "appliedFacets": {
    "locations": ["<location facet id>"]
  },
  "limit": 20,
  "offset": 0,
  "searchText": ""
}
```

- `limit` is capped in practice: 20 is the verified page size; 100 returns
  `400`. Paginate `offset` in steps of 20.
- Axis Lund facet: `899a51749f1801c0c487d75b6903a05c` (46 jobs at check time).
- Alfa Laval Lund facet: `c74f6a3522b40129f5c1c4b4ec028b0a` (28 jobs).
- `facets` in the response is nested: `locationMainGroup.values[]` contains
  `locationCountry` and `locations` groups; read facet ids from the response
  instead of hardcoding when possible.
- List row shape:

```json
{
  "title": "Embedded Software Engineer – Radar team",
  "externalPath": "/job/Sweden---Lund/Embedded-Software-Engineer---Radar-team_R-124xxx",
  "locationsText": "Sweden - Lund",
  "postedOn": "Posted 2 Days Ago",
  "remoteType": "On-Site",
  "bulletFields": ["R-124xxx"]
}
```

- `externalId` = `bulletFields[0]` (falls back to the requisition id in
  `externalPath`).
- `postedOn` is relative prose; do not parse it. Fetch the detail for the date.

Detail request:

```http
GET /wday/cxs/{tenant}/{site}{externalPath}
```

```json
{
  "jobPostingInfo": {
    "title": "Embedded Software Engineer – Radar team",
    "jobDescription": "<div>…HTML…</div>",
    "location": "Sweden - Lund",
    "startDate": "2026-11-26",
    "jobReqId": "R-124xxx",
    "remoteType": "On-Site",
    "endDate": "…",
    "jobPostingEndDateAsText": "…",
    "externalUrl": "…"
  }
}
```

Two-phase fetch is mandatory: dozens of detail requests every poll is impolite.
The list pass identifies ids; every list id goes into `presentExternalIds`, and
detail is fetched only for ids not in `knownExternalIds`, plus a slow refresh
(see §5). The public job URL for `jobs.url` is
`https://{tenant}.wd3.myworkdayjobs.com/en-US/{site}{externalPath}`
(verified 200 for Axis), or `jobPostingInfo.externalUrl` when present.

### 2.2 Eightfold sitemap (Ericsson, Qlik)

```http
GET https://jobs.ericsson.com/careers/sitemap_index.xml?domain=ericsson.com
GET https://jobs.ericsson.com/careers/sitemap.xml?domain=ericsson.com
```

```xml
<url>
  <loc>https://jobs.ericsson.com/careers/job/563121777330050-entry-level-6g-baseband-software-engineer-lund-sk%C3%A5ne-sweden?domain=ericsson.com</loc>
  <lastmod>2026-11-10T08:22:13Z</lastmod>
</url>
```

- Filter `loc` by `-lund-` / `-malmo-` slug (and nearby towns) before fetching.
- Numeric prefix (`563121777330050`) is the external id.
- `lastmod` drives re-fetch: known id + unchanged `lastmod` = skip. Every
  sitemap id for the location filter goes into `presentExternalIds`, even when
  its detail is skipped.
- Detail page contains one `script[type="application/ld+json"]` with
  `"@type": "JobPosting"`:

```json
{
  "@type": "JobPosting",
  "datePosted": "2026-11-10T14:35:11",
  "description": "## Join our Team\n\n…",
  "employmentType": "…",
  "hiringOrganization": { "name": "Ericsson" },
  "jobLocation": { "…": "…" }
}
```

- The `description` can be Markdown-ish; store as plain text.
- Do **not** call `/api/*`; it is disallowed/blocked.

### 2.3 Massive Entertainment (HTML)

Listing `https://www.massive.se/career/jobs/` is server-rendered (exact markup):

```html
<a href="https://www.massive.se/job/graphics-programmer-744000163692459/"
   title="Graphics Programmer" class="row no-gutters jobs__row pr js-jobs-row">
  <div class="col-12 col-sm-4 jobs__column">
    <div class="jobs__cell-inner" data-sort="title">
      <h4 class="mb-0 jobs__title">Graphics Programmer</h4>
      <div class="d-xs-block d-sm-none">Software Development, Malmö, Snowdrop</div>
    </div>
  </div>
  <div class="jobs__cell-inner" data-sort="family">Software Development</div>
  <div class="jobs__cell-inner" data-sort="location">Malmö</div>
</a>
```

Selectors: `a.js-jobs-row`, `h4.jobs__title`, `[data-sort="family"]`,
`[data-sort="location"]`.

- External id = trailing numeric segment of the URL
  (`744000163692459`).
- Location is in the card metadata; parse `Malmö`/`Montreal` and keep
  Skåne/remote only.
- Detail pages are server-rendered with the description in normal HTML, but
  **no `JobPosting` JSON-LD** (only Yoast `WebPage`). Use the `html` adapter
  with selectors; do not use the SmartRecruiters API. All listing ids go into
  `presentExternalIds`; fetch details only for new/changed rows.
- Massive is a game studio; filter for software/tech roles and exclude
  art/audio/HR by the relevance profile.

### 2.4 Varbi (Lund University, Lunds kommun)

- No JSON API; all endpoints tried (`/api/...`, `/rss/`, `/what:json/`)
  returned 404.
- Use the plain listing `https://lu.varbi.com/en/` (200, 132 job links); the
  longer `what:iframe/...` URL also works but is a widget URL, not a stable
  entry point.
- Listing links look like `what:job/jobID:989828`; normalize to
  `https://lu.varbi.com/en/what:job/jobID:989828/` (or the tenant's locale).
- External id = `jobID`.
- Listing rows carry title, city/department, deadline; the detail page carries
  the description and application deadline. Known unchanged ids go into
  `presentExternalIds`; fetch detail only for new/changed rows.
- LU posts include PhD/faculty roles; the relevance profile must filter these.
  Lunds kommun posts are all Lund-area but mostly non-tech; filter by role.

### 2.5 E.ON (do not enable yet)

- The careers page links an RSS feed:
  `https://careers.eon.com/services/rss/category/?catid=3727901`.
- **Robots disallows `/services/`**, which covers that feed. Do not poll it.
- `https://jobs.eon.com/robots.txt` allows crawling and advertises
  `https://jobs.eon.com/sitemap.xml`, but the Sweden category currently has
  **0 open positions**.
- Keep E.ON disabled; revisit if a permitted feed with actual Lund/Malmö jobs
  appears.

## 3. Explicitly excluded (do not crawl)

| Employer / source | Why | What would change it |
| --- | --- | --- |
| **Sony (Lund)** | `sony.com`/`sony.se` career pages return `403 Access Denied`; no verified public endpoint | A permitted ATS board or written permission |
| **Arm (Lund)** | `careers.arm.com/robots.txt` disallows `/search-jobs/`, the only listing path; AJAX endpoint needs browser payload | A permitted API/feed or permission |
| **SmartRecruiters API** (`api.smartrecruiters.com`) | `robots.txt` allows only `LinkedInBot`; disallows everyone else | Written permission; use employer-owned HTML until then |
| **AFRY direct SR API** | Same upstream SmartRecruiters policy, even though `afry.com` itself is allowed | Use `afry.com/api/afp-hr-smartrecruiteres-job-list` only after reviewing its terms |
| **Tetra Pak** | SuccessFactors, no machine-readable endpoint verified; SmartRecruiters board is stale (2018) | A verified permitted endpoint (search page HTML is the likely route) |
| **LinkedIn / Indeed / Glassdoor** | Aggregators, ToS prohibit scraping, and they are not the employer's own page | Never |
| **Consid / Knowit / Sigma / Combitech** | No ATS endpoint detected; SPAs or blocked paths | Discover a public JSON/HTML feed (see §4) |

Arm and Sony are major Lund employers, so this hurts coverage. Re-check them
quarterly; do not work around a block.

## 4. Discovery playbook (adding a source)

Time-box: 20 minutes per employer. Stop as soon as a permitted machine-readable
source is found.

1. **Open the careers page** and filter to Sweden/Lund. Note the ATS vendor from
   the URL, HTML comments, or network requests.
2. **Check `robots.txt` first.** Record `Allow`/`Disallow` for the candidate
   path. A disallowed path ends the investigation for automated polling.
3. **Inspect XHR/fetch** in browser DevTools while filtering. Look for JSON
   responses containing `jobs`, `postings`, `total`, `offset`. Copy the request
   URL, method, headers and body; replay it with `curl`. A 200 with real jobs =
   verified.
4. **Try known ATS contracts** (see §6) before inventing a parser.
5. **Check sitemaps/RSS.** `robots.txt` often advertises `Sitemap:`. Try
   `/sitemap.xml`, `/sitemap_index.xml`, `/careers/sitemap.xml?domain=…`, and
   `<link rel="alternate" type="application/rss+xml">` in the HTML.
6. **Check JSON-LD.** Fetch a detail page and look for
   `<script type="application/ld+json">` with `"@type":"JobPosting"`. If present,
   the `jsonld` adapter is usually enough.
7. **Fall back to HTML** only if the listing is server-rendered and stable.
   Write selectors against semantic attributes (`data-*`, `itemprop`, stable
   classes), not generated hashes.
8. **Save a fixture** (`tests/fixtures/<source>/list.html` or `list.json`) with
   the real response, trimmed to 2–3 postings and stripped of personal data.
9. **Register the source** in `src/lib/sources/registry.ts` with
   `enabled: false` until the fixture test passes and the politeness check is
   documented.

### Source checklist

- [ ] Robots/ToS checked; path allowed; interval documented.
- [ ] Endpoint verified live on today's date, with method/headers/body.
- [ ] Pagination handled (or proven absent); server-side location filter used.
- [ ] Stable external id identified (or URL hash fallback).
- [ ] Description source identified (detail page or payload).
- [ ] Date semantics known (`datePosted`, `startDate`, `lastmod`, or none).
- [ ] Fixture committed; parser test passes offline.
- [ ] `npm run sources:check -- <id>` passes live.
- [ ] Relevance dry-run reviewed: no obviously wrong roles in the feed.
- [ ] Source enabled; first run is a silent backfill.

## 5. Politeness rules (non-negotiable)

- Identify as `JobPortal/0.1 (+<site>/about; <contact>)`; never impersonate a
  browser.
- Default interval: 300 s per source (5 min). Boards with >100 postings use
  600 s. Never below 300 s. Jitter ±20%.
- Conditional requests where the vendor supports them (`ETag`,
  `If-Modified-Since`). Workday POST listings may not support them; rely on
  detail-delta fetching instead.
- Two-phase detail fetching: list every run, details only for new ids plus a
  rolling refresh of ~10 known ids per run. Never fetch 400 details per cycle.
- Timeout 20 s; max 2 retries (1 s, 4 s + jitter); honor `Retry-After` on 429.
- On failure: exponential backoff capped at 1 h; after 3 consecutive failures,
  surface the source in `/api/health`.
- No crawling of search/filter permutations; construct only the minimal
  location-filtered query.
- Do not store or republish full application-form content, recruiter emails, or
  anything beyond the public posting fields in the schema.

## 6. ATS quick reference (for future sources)

| ATS | Public board API | Notes |
| --- | --- | --- |
| Workday | `POST /wday/cxs/{tenant}/{site}/jobs` + `GET …{externalPath}` | Limit 20; facets; detail per job; same for all tenants |
| Greenhouse | `GET https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true` | One request with descriptions; `id` stable |
| Lever | `GET https://api.lever.co/v0/postings/{company}?mode=json` | Includes `createdAt`, `categories`, description |
| Ashby | `GET https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true` | Public posting API |
| SmartRecruiters | `GET https://api.smartrecruiters.com/v1/companies/{company}/postings` | **robots disallows non-LinkedInBot; do not use without permission** |
| Teamtailor | Board HTML + JSON-LD; some boards expose `/jobs.json` | Verify per tenant |
| Personio | `GET https://{company}.jobs.personio.de/xml` | XML feed |
| Recruitee | `GET https://{company}.recruitee.com/api/offers/` | JSON |
| Eightfold | Sitemap + detail JSON-LD | `/api/*` often 401; sitemap is the allowed route |
| Varbi | HTML only | `jobID` stable |
| SuccessFactors | HTML search; `api2.successfactors.eu` internals | Fragile; last resort |

This table is a starting point, not permission. Always check the live
`robots.txt` and terms for the specific tenant.

## 7. Coverage backlog

Ordered by expected value to Lund computer-engineering students:

1. **Tetra Pak** (Lund) — verify the SuccessFactors search HTML and a stable
   listing path.
2. **ESS / MAX IV** (Lund) — research their ATS (likely Varbi/ReachMee); strong
   software/engineering thesis and student roles.
3. **Sony** and **Arm** (Lund) — only with permission/a permitted feed.
4. **Consultancies** (AFRY, Consid, Knowit, Sigma Connectivity, Combitech) —
   lower signal, but good for internships; AFRY's own JSON proxy is the first
   candidate.
5. **Baxter/Gambro, NKT, Perstorp** and other Skåne employers — use the
   playbook; do not add without a verified endpoint.
6. **E.ON** — revisit when a permitted feed shows Sweden openings.

The current launch set is deliberately small and verified. Coverage grows by
the checklist, not by guessing endpoints.

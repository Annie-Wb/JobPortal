/**
 * Shared domain contracts for the web app, the ingest worker, and adapter
 * tests. This file is types-only: it must never import runtime code, so both
 * Astro and plain Node can consume it.
 *
 * Timestamps are Unix epoch milliseconds in UTC. Database columns use the same
 * representation (see db/migrations/0001_init.sql).
 */

export type EpochMs = number;

/** How a student could take this job. Normalized from listing text/metadata. */
export type EmploymentType =
  | 'summer'
  | 'internship'
  | 'part_time'
  | 'thesis'
  | 'trainee'
  | 'full_time'
  | 'other'
  | 'unknown';

export type WorkMode = 'onsite' | 'hybrid' | 'remote';

/**
 * `stale` means the job disappeared from a successful listing run but has not
 * yet crossed the expiry threshold. `expired` is hidden from the default feed.
 */
export type JobStatus = 'active' | 'stale' | 'expired';

/**
 * Adapter identifiers. Add a value here before adding a new adapter so the
 * source registry and DB stay typed. Most are ATS vendors with a public board
 * API; `jsonld` and `html` are generic fallbacks.
 */
export type SourceAdapterId =
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'workday'
  | 'smartrecruiters'
  | 'teamtailor'
  | 'personio'
  | 'recruitee'
  | 'eightfold'
  | 'jobtech'
  | 'talentech'
  | 'varbi'
  | 'rss'
  | 'jsonld'
  | 'html';

/**
 * Primary = employer-owned board (the canonical posting). Secondary = an
 * aggregator/fallback (JobTech, Offentliga jobb). Secondary rows are skipped
 * when a primary job with the same fingerprint already exists.
 */
export type SourceTier = 'primary' | 'secondary';

/** HTTP is the default; `browser` is a last-resort lane for JS/403 pages. */
export type FetchMode = 'http' | 'browser';

/** One employer board. Lives in code (src/lib/sources/registry.ts), not env. */
export interface SourceConfig {
  /** Stable slug used as the DB key and in CLI flags, e.g. `axis`. */
  id: string;
  /** Display name shown on job cards and in notifications. */
  company: string;
  adapter: SourceAdapterId;
  /** Exact API endpoint when known; otherwise the careers listing URL. */
  listingUrl: string;
  /** Human-facing careers page for attribution and "view all" links. */
  homepageUrl?: string;
  enabled?: boolean;
  /** `primary` (default) or `secondary` aggregator fallback. */
  tier?: SourceTier;
  /** `http` (default) or `browser`; browser sources run in a separate lane. */
  fetchMode?: FetchMode;
  /** Poll interval in seconds. Default 300; 600 for large boards; never below 60. */
  intervalSeconds?: number;
  /** Adapter-specific configuration (tenant, site, board token, filters). */
  meta?: Record<string, unknown>;
  /**
   * A source may legitimately have zero open jobs. Without this flag, a 200
   * response that parses to zero jobs is treated as an adapter failure and does
   * not expire the existing feed.
   */
  allowEmpty?: boolean;
}

/**
 * What an adapter returns before core normalization. Keep this close to the
 * vendor payload so adapters stay thin; the core owns dedupe, relevance and
 * persistence.
 */
export interface RawJob {
  /** Stable ATS id (or `url:<sha256>` computed by the adapter). Required. */
  externalId: string;
  title: string;
  /** Actual employer when it differs from the registry source (e.g. JobTech). */
  company?: string;
  /** Public posting URL, absolute. Required: it is the dedupe safety net. */
  url: string;
  applyUrl?: string;
  location?: string;
  /** HTML or plain text; the core strips markup before storage. */
  description?: string;
  publishedAt?: EpochMs | string;
  deadlineAt?: EpochMs | string;
  /** Vendor text; the core maps it to EmploymentType. */
  employmentType?: string;
  workMode?: WorkMode;
  keywords?: string[];
  /** Trimmed debug payload (no recruiter PII); pruned after 30 days. */
  raw?: unknown;
}

/** What the core writes after normalization, relevance and hashing. */
export interface NormalizedJob {
  sourceId: string;
  externalId: string;
  fingerprint: string;
  title: string;
  company: string;
  location: string | null;
  locationKey: string | null;
  workMode: WorkMode | null;
  employmentType: EmploymentType;
  description: string;
  keywords: string[];
  url: string;
  applyUrl: string | null;
  publishedAt: EpochMs | null;
  deadlineAt: EpochMs | null;
  contentHash: string;
  isRelevant: boolean;
  relevanceScore: number;
  relevanceReasons: string[];
  raw: unknown;
}

/** Result of classifying a listing against the student relevance profile. */
export interface RelevanceVerdict {
  isRelevant: boolean;
  score: number;
  /** Human-readable audit trail, e.g. `title:embedded (+5)`, `location:lund (+10)`. */
  reasons: string[];
  employmentType: EmploymentType;
  locationKey: string | null;
  workMode: WorkMode | null;
}

/** Outcome of one source run. Mirrors the ingest_runs row. */
export interface IngestResult {
  sourceId: string;
  status: 'success' | 'not_modified' | 'error';
  fetched: number;
  inserted: number;
  updated: number;
  expired: number;
  /** Newly inserted, relevant, active, student-type jobs; used for notifications. */
  newJobIds: number[];
  error?: string;
  /** Operational label for failures; mirrors last_error classification. */
  blockType?: string;
  zeroParse?: boolean;
}

/** HTTP client handed to adapters; core adds timeout, retry and politeness. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Result of rendering one public page in the browser lane. */
export interface BrowserResult {
  status: number;
  finalUrl: string;
  html: string;
}

/** Result of a focused browser extraction. */
export interface BrowserExtractResult<T = unknown> {
  status: number;
  finalUrl: string;
  value: T;
}

/**
 * Isolated browser fetcher. Only sources with `fetchMode: 'browser'` receive
 * one; it is not a general-purpose HTTP client and never bypasses a login,
 * captcha or robots disallow.
 */
export interface BrowserFetcher {
  /** Rendered HTML. Fails on pages whose DOM exceeds the browse value limit. */
  get(
    url: string,
    options?: { timeoutMs?: number; waitMs?: number },
  ): Promise<BrowserResult>;
  /**
   * Render and run a focused extraction in the page. `body` is an async function
   * body evaluated with DOM globals (`document`, `window`), not `page`; return a
   * small JSON-serializable value (links, JSON-LD, row data), never the DOM.
   */
  extract<T = unknown>(
    url: string,
    body: string,
    options?: { timeoutMs?: number; waitMs?: number },
  ): Promise<BrowserExtractResult<T>>;
  /** Release the browser/context on worker shutdown. */
  close?(): Promise<void>;
}

export interface AdapterLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** Everything an adapter may use. Adapters must not open the DB directly. */
export interface FetchContext {
  source: SourceConfig;
  fetch: FetchLike;
  log: AdapterLogger;
  /** Conditional-GET state from the previous successful run, if any. */
  state: {
    etag: string | null;
    lastModified: string | null;
  };
  /**
   * External ids already stored for this source. Adapters that need a second
   * request per posting (Workday, sitemap feeds) should skip detail fetches
   * for these unless `refreshDetails` is true.
   */
  knownExternalIds: ReadonlySet<string>;
  /** True on bootstrap and on the periodic full-refresh run. */
  refreshDetails: boolean;
  /** Present only for sources configured with `fetchMode: 'browser'`. */
  browser?: BrowserFetcher;
  signal: AbortSignal;
}

export interface SourceAdapter {
  readonly id: SourceAdapterId;
  /**
   * Fetch and parse the current listing. Throw on unparseable payloads.
   *
   * `presentExternalIds` must include every id present in the listing, even
   * when its detail was intentionally skipped (two-phase fetch). Otherwise the
   * core would treat the job as absent and eventually expire it.
   */
  fetchJobs(ctx: FetchContext): Promise<FetchResult>;
}

export interface FetchResult {
  /** Full records whose detail was fetched this run. */
  jobs: RawJob[];
  /** All ids present in a successful listing, including detail-skipped ones. */
  presentExternalIds: string[];
  /**
   * True when the listing returned 304 Not Modified. The core records a
   * successful no-op run and must not touch, expire or re-notify any row.
   */
  notModified?: boolean;
  /** New conditional-GET state to persist after a successful run. */
  etag?: string | null;
  lastModified?: string | null;
}

/** List item returned by GET /api/jobs. Deliberately excludes `description`. */
export interface JobSummary {
  id: number;
  title: string;
  company: string;
  location: string | null;
  locationKey: string | null;
  workMode: WorkMode | null;
  employmentType: EmploymentType;
  keywords: string[];
  url: string;
  publishedAt: EpochMs | null;
  firstSeenAt: EpochMs;
  status: JobStatus;
  isRelevant: boolean;
  relevanceScore: number;
}

/** Full record returned by GET /api/jobs/[id] and the job detail page. */
export interface JobDetail extends JobSummary {
  sourceId: string;
  description: string;
  applyUrl: string | null;
  deadlineAt: EpochMs | null;
  lastSeenAt: EpochMs;
}

export interface JobsQuery {
  /** FTS5 query; empty means no text filter. Results still order by feed time. */
  q?: string;
  type?: EmploymentType[];
  locationKey?: string[];
  company?: string[];
  /** Include non-relevant jobs (default false). */
  includeIrrelevant?: boolean;
  /** Include expired jobs (default false). */
  includeExpired?: boolean;
  limit?: number;
  /** Opaque cursor from a previous response; sound because ordering is keyset. */
  cursor?: string;
}

export interface JobsPage {
  jobs: JobSummary[];
  nextCursor: string | null;
  /** Server time at response creation; clients use it for "new since" logic. */
  now: EpochMs;
  /** Cheap aggregate for badges; not a substitute for per-user seen state. */
  total: number;
}

/** Body of POST /api/push/subscribe (subset of PushSubscription.toJSON()). */
export interface PushSubscriptionInput {
  endpoint: string;
  expirationTime?: EpochMs | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

/** Body of POST /api/push/unsubscribe; the auth key proves ownership. */
export interface PushUnsubscribeInput {
  endpoint: string;
  auth: string;
}

/** Server-side row used by the push fan-out; never exposed to clients. */
export interface PushSubscriptionRecord {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  expirationTime: EpochMs | null;
  createdAt: EpochMs;
  lastSuccessAt: EpochMs | null;
  failureCount: number;
  enabled: boolean;
}

/** Payload consumed by public/sw.js. Keep it small: push payloads are capped. */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  jobId?: number;
  /** Notification tag; identical tags replace instead of stacking. */
  tag?: string;
}

/** Runtime configuration read from the environment. */
export interface AppConfig {
  databasePath: string;
  siteUrl: string;
  host: string;
  port: number;
  trustedHosts: string[];
  /** Public contact for the About/takedown page; null until configured. */
  contactEmail: string | null;
  browserBackend: 'browse' | 'playwright';
  browserBin: string;
  browserTimeoutMs: number;
  browserProfileDir: string;
  playwrightExecutablePath: string | null;
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  vapidSubject: string;
  ingestConcurrency: number;
  ingestUserAgent: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

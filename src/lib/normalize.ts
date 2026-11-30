import { createHash } from 'node:crypto';
import * as cheerio from 'cheerio';
import type {
  EmploymentType,
  NormalizedJob,
  RelevanceVerdict,
  WorkMode,
} from './types';

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gh_src',
  'lever-source',
  'mc_cid',
  'mc_eid',
  'ref',
  'referrer',
  'source',
  'trk',
  'trackingid',
]);

const LOCATIONS: Array<[RegExp, string]> = [
  [/\bremote\b|\bdistans\b/, 'remote'],
  [/\blund\b/, 'lund'],
  [/\bmalm(?:o|ö)\b/, 'malmo'],
  [/\bhelsingborg\b/, 'helsingborg'],
  [/\besl(?:o|ö)v\b/, 'eslov'],
  [/\blandskrona\b/, 'landskrona'],
  [/\b(?:copenhagen|k(?:o|ø)benhavn)\b/, 'copenhagen'],
];

const KEYWORD_PATTERNS: Array<[string, RegExp]> = [
  ['c', /(?:^|[^a-z0-9+#])c(?:[^a-z0-9+#]|$)/i],
  ['c++', /(?:^|[^a-z0-9+#])c\+\+(?:[^a-z0-9+#]|$)/i],
  ['c#', /(?:^|[^a-z0-9+#])c#(?:[^a-z0-9+#]|$)/i],
  ['python', /\bpython\b/i],
  ['java', /\bjava\b/i],
  ['rust', /\brust\b/i],
  ['javascript', /\bjavascript\b|\bjs\b/i],
  ['typescript', /\btypescript\b|\bts\b/i],
  ['embedded', /\bembedded\b|\binbyggda\b|\binbyggd\b/i],
  ['firmware', /\bfirmware\b/i],
  ['fpga', /\bfpga\b/i],
  ['asic', /\basic\b/i],
  ['linux', /\blinux\b/i],
  ['data', /\bdata\b|\bdataingenj(?:o|ö)r\b/i],
  ['ml', /\bmachine learning\b|\bmaskininl(?:a|ä)rning\b|\bml\b/i],
  ['ai', /\bartificial intelligence\b|\bai\b/i],
  ['computer vision', /\bcomputer vision\b|\bdatorseende\b/i],
  ['security', /\bsecurity\b|\bs(?:a|ä)kerhet\b|\bcybers(?:a|ä)kerhet\b/i],
  ['cloud', /\bcloud\b|\bmoln\b/i],
  ['devops', /\bdevops\b/i],
  ['frontend', /\bfrontend\b|\bfront-end\b/i],
  ['backend', /\bbackend\b|\bback-end\b/i],
  ['fullstack', /\bfullstack\b|\bfull-stack\b/i],
  ['test', /\btest\b|\btestning\b|\bverification\b|\bverifiering\b/i],
  ['signal processing', /\bsignal processing\b|\bsignalbehandling\b/i],
  ['networking', /\bnetworking\b|\bn(?:a|ä)tverk\b/i],
  ['electronics', /\belectronics\b|\belektronik\b/i],
];

/** Lowercase and remove Swedish diacritics for matching. */
export function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ø/gi, 'o')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function stripHtml(html: string | undefined | null): string {
  if (!html) return '';
  const $ = cheerio.load(html, null, false);
  $('script, style, noscript, iframe').remove();
  $('br').replaceWith('\n');
  $('p, div, li, tr, h1, h2, h3, h4, h5, h6').each((_, element) => {
    $(element).append('\n');
  });
  return $.text()
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

/** Strip tags and collapse whitespace for short fields such as titles. */
export function cleanText(value: string | undefined | null): string {
  if (!value) return '';
  return collapseWhitespace(stripHtml(value));
}

/**
 * Canonical public URL: lowercase scheme/host, no fragment/tracking params,
 * no trailing slash. Functional query params are kept and sorted.
 */
export function canonicalizeUrl(raw: string, base?: string): string {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw new Error(`invalid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`unsupported URL protocol: ${url.protocol}`);
  }
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (TRACKING_PARAMS.has(lower) || lower.startsWith('utm_')) {
      url.searchParams.delete(key);
    }
  }
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  url.hostname = url.hostname.toLowerCase();
  url.protocol = url.protocol.toLowerCase();
  return url.toString();
}

export function locationKey(location: string | null | undefined): string | null {
  if (!location) return null;
  const folded = fold(location);
  for (const [pattern, key] of LOCATIONS) {
    if (pattern.test(folded)) return key;
  }
  return null;
}

function explicitEmploymentType(value: string | undefined): EmploymentType | null {
  if (!value) return null;
  const text = fold(value);
  if (/\bthesis\b|\bexjobb\b|\bexamensarbete\b|\bdegree project\b/.test(text)) return 'thesis';
  // "Summer internship" is a summer job first; the summer label is more specific.
  if (/\bsummer\b|\bsommar/.test(text)) return 'summer';
  if (/\binternship\b|\bintern\b|\bpraktik\b/.test(text)) return 'internship';
  if (/\bpart[-_ ]?time\b|\bdeltid\b|\bextrajobb\b|\bamanuens\b|\bstudentmedarbetare\b/.test(text)) {
    return 'part_time';
  }
  if (/\btrainee\b|\bgraduate program\b|\bgraduate\b/.test(text)) return 'trainee';
  if (/\bfull[-_ ]?time\b|\bheltid\b/.test(text)) return 'full_time';
  return null;
}

/** Infer a student type from the title first, then an explicit vendor field. */
export function inferEmploymentType(
  rawType: string | undefined,
  title: string,
  description: string,
): EmploymentType {
  const titleType = explicitEmploymentType(title);
  if (titleType) return titleType;
  const raw = explicitEmploymentType(rawType);
  if (raw) return raw;
  const descriptionType = explicitEmploymentType(description.slice(0, 500));
  return descriptionType ?? 'unknown';
}

export function inferWorkMode(
  rawMode: string | undefined,
  location: string | null,
  description: string,
): WorkMode | null {
  const text = fold(`${rawMode ?? ''} ${location ?? ''}`);
  if (/\bremote\b|\bdistans\b/.test(text)) return 'remote';
  if (/\bhybrid\b/.test(text)) return 'hybrid';
  if (/\bon[- ]?site\b|\bonsite\b|\bp(?:a|å) plats\b/.test(text)) return 'onsite';
  const body = fold(description.slice(0, 800));
  if (/\bremote\b|\bdistansarbete\b/.test(body)) return 'remote';
  if (/\bhybrid\b/.test(body)) return 'hybrid';
  return null;
}

/** Controlled vocabulary; provided tags are normalized, never free-form. */
export function extractKeywords(
  provided: readonly string[] | undefined,
  ...texts: Array<string | undefined>
): string[] {
  const found = new Set<string>();
  for (const tag of provided ?? []) {
    const folded = fold(tag);
    for (const [keyword, pattern] of KEYWORD_PATTERNS) {
      if (folded === keyword || pattern.test(folded)) found.add(keyword);
    }
  }
  const haystack = texts.filter(Boolean).join('\n');
  for (const [keyword, pattern] of KEYWORD_PATTERNS) {
    if (pattern.test(haystack)) found.add(keyword);
  }
  return [...found].slice(0, 20);
}

function zonedDateToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(new Date(guess))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  ) as Record<string, string>;
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  // offset = local wall-clock minus UTC; subtract it to get the real instant.
  return guess - (asUtc - guess);
}

export type DateKind = 'posted' | 'deadline';

/**
 * Parse ISO-8601 dates and date-only values. Relative prose ("Posted 2 Days
 * Ago") is deliberately not parsed. Date-only deadlines end at 23:59:59
 * Europe/Stockholm; date-only posted dates use 12:00 UTC.
 */
export function parseDate(value: unknown, kind: DateKind): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (kind === 'posted') return Date.UTC(year, month - 1, day, 12);
    return zonedDateToUtc(year, month, day, 23, 59, 59, 'Europe/Stockholm');
  }

  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text)) {
    const normalized = text.includes('T') ? text : text.replace(' ', 'T');
    const parsed = Date.parse(normalized);
    return Number.isNaN(parsed) ? null : parsed;
  }

  // A bare year or prose is not trustworthy; leave it empty.
  return null;
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function fingerprint(company: string, title: string, location: string | null): string {
  return sha256([fold(company), fold(title), fold(location ?? '')].join('|'));
}

export function contentHash(job: {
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
  publishedAt: number | null;
  deadlineAt: number | null;
}): string {
  return sha256(
    JSON.stringify([
      job.title,
      job.company,
      job.location,
      job.locationKey,
      job.workMode,
      job.employmentType,
      job.description,
      job.keywords,
      job.url,
      job.applyUrl,
      job.publishedAt,
      job.deadlineAt,
    ]),
  );
}

/** Build the normalized row the core persists, using a relevance verdict. */
export function normalizeJob(
  raw: {
    externalId: string;
    title: string;
    company?: string;
    url: string;
    applyUrl?: string;
    location?: string;
    description?: string;
    publishedAt?: number | string;
    deadlineAt?: number | string;
    employmentType?: string;
    workMode?: WorkMode;
    keywords?: string[];
    raw?: unknown;
  },
  source: { id: string; company: string },
  verdict: RelevanceVerdict,
): NormalizedJob {
  const title = cleanText(raw.title);
  const company = cleanText(raw.company) || source.company;
  const location = raw.location ? collapseWhitespace(raw.location) : null;
  const description = stripHtml(raw.description);
  const url = canonicalizeUrl(raw.url);
  const applyUrl = raw.applyUrl ? canonicalizeUrl(raw.applyUrl) : null;
  const locationKeyValue = verdict.locationKey ?? locationKey(location);
  const normalized: NormalizedJob = {
    sourceId: source.id,
    externalId: raw.externalId,
    fingerprint: fingerprint(company, title, location),
    title,
    company,
    location,
    locationKey: locationKeyValue,
    workMode: verdict.workMode ?? raw.workMode ?? null,
    employmentType: verdict.employmentType,
    description,
    keywords: extractKeywords(raw.keywords, title, description),
    url,
    applyUrl,
    publishedAt: parseDate(raw.publishedAt, 'posted'),
    deadlineAt: parseDate(raw.deadlineAt, 'deadline'),
    contentHash: '',
    isRelevant: verdict.isRelevant,
    relevanceScore: verdict.score,
    relevanceReasons: verdict.reasons,
    raw: raw.raw ?? null,
  };
  normalized.contentHash = contentHash(normalized);
  return normalized;
}

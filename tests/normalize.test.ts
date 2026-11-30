import { describe, expect, it } from 'vitest';
import {
  canonicalizeUrl,
  extractKeywords,
  inferEmploymentType,
  locationKey,
  normalizeJob,
  parseDate,
  stripHtml,
} from '../src/lib/normalize';
import { classify } from '../src/lib/relevance';
import type { RawJob, SourceConfig } from '../src/lib/types';

const source: SourceConfig = {
  id: 'axis',
  company: 'Axis Communications',
  adapter: 'workday',
  listingUrl: 'https://example.com/jobs',
};

function raw(overrides: Partial<RawJob> = {}): RawJob {
  return {
    externalId: 'R-1',
    title: 'Embedded Software Intern',
    url: 'https://example.com/jobs/R-1',
    location: 'Sweden - Lund',
    description: '<p>Work with <b>Rust</b> and C++ on Linux.</p>',
    publishedAt: '2026-01-09',
    deadlineAt: '2026-07-01',
    ...overrides,
  };
}

describe('URL canonicalization', () => {
  it('drops tracking, fragments and a trailing slash while keeping functional params', () => {
    expect(
      canonicalizeUrl('HTTPS://Example.COM/path/?utm_source=news&b=2&a=1#apply'),
    ).toBe('https://example.com/path?a=1&b=2');
  });

  it('rejects non-http URLs', () => {
    expect(() => canonicalizeUrl('javascript:alert(1)')).toThrow(/protocol/);
  });
});

describe('HTML and text normalization', () => {
  it('strips tags, scripts and entities', () => {
    expect(stripHtml('<div>Hello<br>World &amp; <b>Rust</b><script>x()</script></div>')).toBe(
      'Hello\nWorld & Rust',
    );
  });

  it('keeps titles short and clean', () => {
    expect(stripHtml('<h1>  Senior   Engineer </h1>')).toBe('Senior Engineer');
  });
});

describe('date parsing', () => {
  it('uses 12:00 UTC for date-only posted dates', () => {
    expect(parseDate('2026-01-09', 'posted')).toBe(Date.UTC(2026, 0, 9, 12));
  });

  it('uses 23:59:59 Europe/Stockholm for date-only deadlines', () => {
    expect(parseDate('2026-01-09', 'deadline')).toBe(Date.UTC(2026, 0, 9, 22, 59, 59));
    expect(parseDate('2026-07-01', 'deadline')).toBe(Date.UTC(2026, 6, 1, 21, 59, 59));
  });

  it('does not parse relative prose', () => {
    expect(parseDate('Posted 2 Days Ago', 'posted')).toBeNull();
  });

  it('parses ISO timestamps and rejects garbage', () => {
    expect(parseDate('2026-01-09T10:00:00Z', 'posted')).toBe(Date.UTC(2026, 0, 9, 10));
    expect(parseDate('not a date', 'posted')).toBeNull();
  });
});

describe('classification helpers', () => {
  it('maps student job types from English and Swedish', () => {
    expect(inferEmploymentType(undefined, 'Summer internship', '')).toBe('summer');
    expect(inferEmploymentType(undefined, 'Examensarbete inom AI', '')).toBe('thesis');
    expect(inferEmploymentType(undefined, 'Sommarjobb embedded', '')).toBe('summer');
    expect(inferEmploymentType(undefined, 'Deltid som studentmedarbetare', '')).toBe(
      'part_time',
    );
    expect(inferEmploymentType('Full time', 'Software Engineer', '')).toBe('full_time');
    expect(inferEmploymentType(undefined, 'Software Engineer', '')).toBe('unknown');
  });

  it('normalizes locations', () => {
    expect(locationKey('Sweden - Lund')).toBe('lund');
    expect(locationKey('Malmö, Sweden')).toBe('malmo');
    expect(locationKey('Remote (Sweden)')).toBe('remote');
    expect(locationKey('Copenhagen')).toBe('copenhagen');
    expect(locationKey('Berlin')).toBeNull();
  });

  it('extracts a controlled keyword vocabulary', () => {
    const keywords = extractKeywords(
      ['Rust'],
      'Embedded C++ developer',
      'Linux and Python, some ML',
    );
    expect(keywords).toEqual(
      expect.arrayContaining(['rust', 'embedded', 'c++', 'linux', 'python', 'ml']),
    );
    expect(keywords.length).toBeLessThanOrEqual(20);
  });
});

describe('normalizeJob', () => {
  it('produces plain text, a fingerprint and a stable content hash', () => {
    const input = raw();
    const verdict = classify({
      title: input.title,
      description: stripHtml(input.description),
      keywords: extractKeywords(undefined, input.title, input.description),
      locationKey: locationKey(input.location),
      employmentType: inferEmploymentType(undefined, input.title, input.description ?? ''),
      workMode: null,
    });
    const normalized = normalizeJob(input, source, verdict);
    expect(normalized.title).toBe('Embedded Software Intern');
    expect(normalized.description).toContain('Rust and C++');
    expect(normalized.description).not.toContain('<');
    expect(normalized.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(normalized.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(normalized.locationKey).toBe('lund');
    expect(normalized.employmentType).toBe('internship');
    expect(normalized.publishedAt).toBe(Date.UTC(2026, 0, 9, 12));
    expect(normalized.deadlineAt).toBe(Date.UTC(2026, 6, 1, 21, 59, 59));

    const changed = normalizeJob(
      { ...input, description: '<p>A changed description</p>' },
      source,
      verdict,
    );
    expect(changed.contentHash).not.toBe(normalized.contentHash);
  });
});

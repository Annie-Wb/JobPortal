import { describe, expect, it } from 'vitest';
import { classifySourceError } from '../src/lib/source-error';

describe('classifySourceError', () => {
  it('labels common HTTP blocks', () => {
    expect(classifySourceError('source returned HTTP 403')).toMatchObject({
      blockType: 'http_403',
      zeroParse: false,
    });
    expect(classifySourceError('HTTP 429 Too Many Requests')).toMatchObject({
      blockType: 'http_429',
    });
    expect(classifySourceError('HTTP 401')).toMatchObject({ blockType: 'http_401' });
    expect(classifySourceError('HTTP 503')).toMatchObject({ blockType: 'http_5xx' });
  });

  it('distinguishes zero-parse and CDN challenges', () => {
    expect(classifySourceError('listing parsed to zero jobs; not expiring')).toMatchObject({
      blockType: 'zero_parse',
      zeroParse: true,
    });
    expect(classifySourceError('cloudflare challenge-platform')).toMatchObject({
      blockType: 'cloudflare',
    });
    expect(classifySourceError('Akamai Reference #18.abc')).toMatchObject({
      blockType: 'akamai',
    });
  });

  it('labels network and parser errors', () => {
    expect(classifySourceError('fetch failed: ETIMEDOUT')).toMatchObject({
      blockType: 'network',
    });
    expect(classifySourceError('JobTech search has no hits array')).toMatchObject({
      blockType: 'parse',
    });
    expect(classifySourceError(null)).toMatchObject({ blockType: 'unknown' });
  });
});

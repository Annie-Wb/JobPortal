/**
 * Turn a source failure into a small operational label. The label is stored on
 * the source and exposed by /api/health; it must not contain scraped content or
 * secrets. HTTP 403/429 and CDN blocks are the cases we most need to see.
 */
export type SourceBlockType =
  | 'http_401'
  | 'http_403'
  | 'http_429'
  | 'http_5xx'
  | 'cloudflare'
  | 'akamai'
  | 'captcha'
  | 'network'
  | 'zero_parse'
  | 'parse'
  | 'unknown';

export interface SourceFailureInfo {
  blockType: SourceBlockType;
  zeroParse: boolean;
}

export function classifySourceError(message: string | null | undefined): SourceFailureInfo {
  const text = (message ?? '').toLowerCase();
  if (!text) return { blockType: 'unknown', zeroParse: false };
  if (/zero jobs|zero parse|parsed to zero/.test(text)) {
    return { blockType: 'zero_parse', zeroParse: true };
  }

  // CDN/challenge signatures are more actionable than a generic status code.
  if (/cloudflare|cf-ray|challenge-platform/.test(text)) {
    return { blockType: 'cloudflare', zeroParse: false };
  }
  if (/akamai|reference #\d+/.test(text)) return { blockType: 'akamai', zeroParse: false };
  if (/captcha|recaptcha|hcaptcha/.test(text)) {
    return { blockType: 'captcha', zeroParse: false };
  }

  const status = /http\s*(\d{3})/.exec(text)?.[1];
  if (status === '401') return { blockType: 'http_401', zeroParse: false };
  if (status === '403') return { blockType: 'http_403', zeroParse: false };
  if (status === '429') return { blockType: 'http_429', zeroParse: false };
  if (status?.startsWith('5')) return { blockType: 'http_5xx', zeroParse: false };
  if (/timeout|timed out|abort|econn|enotfound|network|fetch failed/.test(text)) {
    return { blockType: 'network', zeroParse: false };
  }
  if (/parse|json|syntax|no hits|no jobs|selector/.test(text)) {
    return { blockType: 'parse', zeroParse: false };
  }
  return { blockType: 'unknown', zeroParse: false };
}

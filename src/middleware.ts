import { defineMiddleware } from 'astro:middleware';
import { getConfig } from './lib/config';

const BASE_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'x-xss-protection': '0',
};

const CSP_EXTRA = "frame-ancestors 'none'";

function requestHost(request: Request): string | null {
  return request.headers.get('host')?.toLowerCase() ?? null;
}


export const onRequest = defineMiddleware(async (context, next) => {
  const config = getConfig();
  const host = requestHost(context.request);
  const allowedHosts = new Set([
    new URL(config.siteUrl).host.toLowerCase(),
    ...config.trustedHosts.map((entry) => entry.toLowerCase()),
  ]);

  if (!host || !allowedHosts.has(host)) {
    return new Response('Misdirected request', { status: 421 });
  }

  const response = await next();
  for (const [name, value] of Object.entries(BASE_HEADERS)) {
    response.headers.set(name, value);
  }

  // Astro emits script/style hashes in its CSP header. Append the directives
  // that <meta> cannot express instead of replacing Astro's policy.
  const csp = response.headers.get('content-security-policy');
  response.headers.set('content-security-policy', csp ? `${csp}; ${CSP_EXTRA}` : CSP_EXTRA);

  const forwardedProto = context.request.headers.get('x-forwarded-proto');
  if (context.url.protocol === 'https:' || forwardedProto === 'https') {
    response.headers.set(
      'strict-transport-security',
      'max-age=31536000; includeSubDomains',
    );
  }
  return response;
});

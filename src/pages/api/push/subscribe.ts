import type { APIRoute } from 'astro';
import { getConfig } from '../../../lib/config';
import { getDatabase } from '../../../lib/db';
import { upsertSubscription, validateSubscription } from '../../../lib/push';
import type { PushSubscriptionInput } from '../../../lib/types';

export const prerender = false;

function sameOrigin(request: Request, siteUrl: string): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(siteUrl).origin;
  } catch {
    return false;
  }
}

export const POST: APIRoute = async ({ request }) => {
  const config = getConfig();
  if (!sameOrigin(request, config.siteUrl)) {
    return new Response(JSON.stringify({ error: 'cross-origin request' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    });
  }

  let input: PushSubscriptionInput;
  try {
    input = (await request.json()) as PushSubscriptionInput;
  } catch {
    return new Response(JSON.stringify({ error: 'invalid JSON' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }
  const valid = validateSubscription(input);
  if (!valid.ok) {
    return new Response(JSON.stringify({ error: valid.error }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  const id = upsertSubscription(getDatabase(), input);
  return new Response(JSON.stringify({ ok: true, id }), {
    status: 201,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
};

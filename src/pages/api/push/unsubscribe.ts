import type { APIRoute } from 'astro';
import { getConfig } from '../../../lib/config';
import { getDatabase } from '../../../lib/db';
import { deleteSubscription, validatePushEndpoint } from '../../../lib/push';
import type { PushUnsubscribeInput } from '../../../lib/types';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const config = getConfig();
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      if (new URL(origin).origin !== new URL(config.siteUrl).origin) {
        return new Response(JSON.stringify({ error: 'cross-origin request' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
    } catch {
      return new Response(JSON.stringify({ error: 'cross-origin request' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    }
  }

  let input: PushUnsubscribeInput;
  try {
    input = (await request.json()) as PushUnsubscribeInput;
  } catch {
    return new Response(JSON.stringify({ error: 'invalid JSON' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (
    !input ||
    typeof input.endpoint !== 'string' ||
    typeof input.auth !== 'string' ||
    !validatePushEndpoint(input.endpoint).ok
  ) {
    return new Response(JSON.stringify({ error: 'invalid request' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  const removed = deleteSubscription(getDatabase(), input.endpoint, input.auth);
  return new Response(null, {
    status: removed ? 204 : 404,
    headers: { 'cache-control': 'no-store' },
  });
};

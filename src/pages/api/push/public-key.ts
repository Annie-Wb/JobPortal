import type { APIRoute } from 'astro';
import { getConfig } from '../../../lib/config';

export const prerender = false;

export const GET: APIRoute = () => {
  const key = getConfig().vapidPublicKey;
  if (!key) {
    return new Response(JSON.stringify({ error: 'push is not configured' }), {
      status: 503,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }
  return new Response(JSON.stringify({ publicKey: key }), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  });
};

import type { APIRoute } from 'astro';
import { getDatabase } from '../../lib/db';
import { getJobsAfter } from '../../lib/jobs';
import { subscribeLive } from '../../lib/live';
import type { JobSummary } from '../../lib/types';

export const prerender = false;

const HEARTBEAT_MS = 25_000;

function encodeEvent(jobs: JobSummary[]): string {
  const last = jobs[jobs.length - 1];
  return `id: ${last?.id ?? 0}\nevent: jobs\ndata: ${JSON.stringify(jobs)}\n\n`;
}

export const GET: APIRoute = ({ request, url }) => {
  const db = getDatabase();
  const afterParam = Number(
    url.searchParams.get('after') ??
      request.headers.get('last-event-id') ??
      0,
  );
  const after = Number.isFinite(afterParam) && afterParam > 0 ? afterParam : 0;
  const maxRow = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM jobs').get() as
    | { id?: number }
    | undefined;
  const maxId = Number(maxRow?.id ?? 0);
  const backlog = after > 0 ? getJobsAfter(db, after, 100) : [];
  let cursor = backlog.length > 0 ? backlog[backlog.length - 1]!.id : Math.max(after, maxId);

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let closed = false;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    unsubscribe = null;
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
    request.signal.removeEventListener('abort', abort);
  };

  const abort = () => {
    cleanup();
    try {
      controllerRef?.close();
    } catch {
      // The stream may already be closed by the client.
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          abort();
        }
      };

      send('retry: 10000\n\n');
      if (backlog.length > 0) {
        cursor = backlog[backlog.length - 1]!.id;
        send(encodeEvent(backlog));
      }

      unsubscribe = subscribeLive((jobs) => {
        const fresh = jobs.filter((job) => job.id > cursor);
        if (fresh.length === 0) return;
        cursor = fresh[fresh.length - 1]!.id;
        send(encodeEvent(fresh));
      });

      heartbeat = setInterval(() => send(': heartbeat\n\n'), HEARTBEAT_MS);
      if (request.signal.aborted) abort();
      else request.signal.addEventListener('abort', abort, { once: true });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
};

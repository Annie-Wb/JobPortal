import { getDatabase } from './db';
import { getJobsAfter } from './jobs';
import type { JobSummary } from './types';

type LiveSubscriber = (jobs: JobSummary[]) => void;

interface LiveState {
  subscribers: Set<LiveSubscriber>;
  timer: ReturnType<typeof setInterval> | null;
  cursor: number;
}

type LiveGlobal = typeof globalThis & {
  __jobportalLive?: LiveState;
};

const POLL_MS = 3_000;
const BATCH = 100;

function initialState(): LiveState {
  const db = getDatabase();
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM jobs').get() as
    | { id?: number }
    | undefined;
  return {
    subscribers: new Set(),
    timer: null,
    cursor: Number(row?.id ?? 0),
  };
}

function currentState(): LiveState {
  const global = globalThis as LiveGlobal;
  global.__jobportalLive ??= initialState();
  return global.__jobportalLive;
}

function poll(state: LiveState): void {
  if (state.subscribers.size === 0) return;
  try {
    const jobs = getJobsAfter(getDatabase(), state.cursor, BATCH);
    if (jobs.length === 0) return;
    state.cursor = jobs[jobs.length - 1]!.id;
    for (const subscriber of state.subscribers) {
      try {
        subscriber(jobs);
      } catch {
        // A disconnected client must not stop the poller for everyone else.
      }
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'live poll failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

function ensureTimer(state: LiveState): void {
  state.timer ??= setInterval(() => poll(state), POLL_MS);
}

function stopIfIdle(state: LiveState): void {
  if (state.subscribers.size > 0 || state.timer === null) return;
  clearInterval(state.timer);
  state.timer = null;
}

/** Subscribe an SSE stream to new relevant jobs. Returns an unsubscribe fn. */
export function subscribeLive(subscriber: LiveSubscriber): () => void {
  const state = currentState();
  state.subscribers.add(subscriber);
  ensureTimer(state);
  return () => {
    state.subscribers.delete(subscriber);
    stopIfIdle(state);
  };
}

/** Test hook: stop the shared poller and drop subscribers. */
export function stopLive(): void {
  const global = globalThis as LiveGlobal;
  if (global.__jobportalLive?.timer) clearInterval(global.__jobportalLive.timer);
  global.__jobportalLive = undefined;
}

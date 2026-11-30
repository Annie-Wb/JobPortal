import type { AdapterLogger } from './types';

const ORDER = { debug: 10, info: 20, warn: 30, error: 40 } as const;

/** One JSON line per event; never log push endpoints or scraped personal data. */
export function createLogger(level: keyof typeof ORDER): AdapterLogger {
  const minimum = ORDER[level];
  const emit = (
    method: keyof typeof ORDER,
    message: string,
    fields?: Record<string, unknown>,
  ) => {
    if (ORDER[method] < minimum) return;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level: method,
      msg: message,
      ...fields,
    });
    if (method === 'error') console.error(line);
    else if (method === 'warn') console.warn(line);
    else console.log(line);
  };
  return {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
  };
}

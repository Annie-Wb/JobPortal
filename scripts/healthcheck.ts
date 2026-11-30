/**
 * Container health probe. The app's Host allowlist requires the public Host,
 * even when the request is made over loopback inside the container.
 */
import { request } from 'node:http';

const siteUrl = process.env.SITE_URL ?? 'http://localhost:4321';
const port = Number(process.env.PORT ?? '4321');
const host = new URL(siteUrl).host;
const asJson = process.argv.includes('--json');

async function main(): Promise<void> {
  try {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/health',
          method: 'GET',
          headers: { host },
          timeout: 8_000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            if (asJson) {
              process.stdout.write(`${Buffer.concat(chunks).toString('utf8')}\n`);
            }
            resolve(res.statusCode ?? 0);
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('health check timed out')));
      req.on('error', reject);
      req.end();
    });
    if (status < 200 || status >= 300) {
      console.error(`health returned HTTP ${status}`);
      process.exit(1);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

void main();
